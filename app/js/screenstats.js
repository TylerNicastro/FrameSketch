// Screentime: who is in each frame, who says what, and the numbers that follow from it.
//
// Each project keeps one record, stored apart from its saves and keyed by frame id, so the
// markings carry over to every save that has the same frames:
//   { version: 1,
//     frames: { <frameId>: { done, cast: { <charId>: 'full' | 'partial' }, text, who: [charId | null, …] } } }
// `text` is the frame's dialogue as it was when the frame was last marked, and `who` names the
// speaker of each of its words. If the captions change afterwards, the speakers are carried over
// word by word where the words still match, and the frame needs checking again.
//
// Nothing here touches the page, so it can be tested on its own.

export const FULL = 'full';
export const PARTIAL = 'partial';

/** The dialogue of a saved frame: the text of each caption on visible caption layers, in layer order. */
export function dialogueLines(doc, frame) {
  const out = [];
  for (const l of doc.layers || []) {
    if (l.type !== 'caption' || l.visible === false) continue;
    for (const c of frame.cels?.[l.id] || []) {
      const t = String(c?.text ?? '').replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
    }
  }
  return out;
}

/** Words of the dialogue, in order: [{ text, line }] (`line` = which caption it is in). */
export function tokenize(lines) {
  const out = [];
  lines.forEach((s, line) => { for (const text of s.split(' ')) if (text) out.push({ text, line }); });
  return out;
}

const WORDY = /[\p{L}\p{N}]/u;
/** A token counts as a word if it has a letter or digit in it ("—" and "..." don't). */
export const isWord = t => WORDY.test(t);
/** Characters spoken: everything but spaces. */
export const charCount = t => t.replace(/\s/g, '').length;
const ENDS = /[.!?…‽]+["'”’»)\]]*$/u;
const CARRIES_ON = /[,;:\-–—]["'”’»)\]]*$/u;
const STARTS_UPPER = /^["'“‘«(\[]*\p{Lu}/u;

/**
 * Carry speakers over from old dialogue to new dialogue: words that are still there (by longest
 * common subsequence) keep their speaker, and a new word takes the speaker of the word before it in
 * the same caption (or the one after it, at the start of a caption).
 */
export function remap(oldText, oldWho, tokens) {
  const a = tokenize(oldText ? oldText.split('\n') : []).map(t => t.text);
  const b = tokens.map(t => t.text);
  const n = a.length, m = b.length;
  const who = new Array(m).fill(undefined);
  if (n && m) {
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[i] === b[j]) { who[j] = oldWho[i] ?? null; i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
    }
  }
  return who.map((w, j) => {
    if (w !== undefined) return w;
    const near = d => { for (let k = j + d; k >= 0 && k < m && tokens[k].line === tokens[j].line; k += d) if (who[k] !== undefined) return who[k]; return undefined; };
    const before = near(-1);
    return before !== undefined ? before : near(1) ?? null;
  });
}

/**
 * Everything about one frame: its dialogue, the speaker of each word, who's in it, and whether it's
 * done. `stale`: the captions changed since it was marked (it's then not done until checked again).
 */
export function frameState(doc, frame, entry) {
  const lines = dialogueLines(doc, frame);
  const tokens = tokenize(lines);
  const key = lines.join('\n');
  const e = entry || {};
  const stale = !!entry && (e.text ?? '') !== key;
  const who = stale ? remap(e.text || '', e.who || [], tokens) : tokens.map((_, i) => e.who?.[i] ?? null);
  return { lines, tokens, key, who, stale, done: !!e.done && !stale, cast: e.cast || {} };
}

const blank = () => ({
  screen: 0, full: 0, partial: 0, framesOn: 0, framesPartial: 0,
  dlgFrames: 0, sentences: 0, words: 0, chars: 0, speak: 0, scenes: 0,
});
const SUMS = Object.keys(blank());

/**
 * The numbers for one save. `partialWeight`: how much of a frame's time counts for a character
 * who is only partly in it (1, 0.5 or 0). `known(id)`: ignore characters that no longer exist
 * (their words count as unassigned).
 *
 * - screen time: the time of the frames a character is in (partial frames weighted)
 * - speaking time: each frame's time split between the speakers in it by how much of its text
 *   (in characters) each one says; speed is words per minute of that
 * - sentences: a character starts a sentence with their first word after the end of their last
 *   one (. ! ? …), and at a new caption that starts with a capital after one that didn't end with
 *   a comma or dash; someone else speaking in between doesn't end it
 */
export function analyze(doc, rec, { partialWeight = 1, known = () => true } = {}) {
  const frames = doc?.frames || [];
  const out = {
    duration: 0, frames: frames.length, done: 0, stale: 0, dlgWords: 0, nobody: 0,
    unassigned: { words: 0, chars: 0, frames: 0 }, chars: {},
  };
  const get = id => (out.chars[id] ||= blank());
  const talk = new Map(); // speaker -> { open, caption, last }
  frames.forEach((f, fi) => {
    const d = Math.max(0, +f.duration || 0);
    out.duration += d;
    const s = frameState(doc, f, rec?.frames?.[f.id]);
    if (s.done) out.done++;
    else if (s.stale) out.stale++;

    let anyone = false;
    for (const [id, how] of Object.entries(s.cast)) {
      if (!known(id)) continue;
      const c = get(id);
      anyone = true;
      c.framesOn++;
      if (how === PARTIAL) { c.partial += d; c.framesPartial++; c.screen += d * partialWeight; } else { c.full += d; c.screen += d; }
    }
    if (!anyone && rec?.frames?.[f.id]) out.nobody += d;

    const share = new Map();
    let total = 0, loose = false;
    s.tokens.forEach((t, i) => {
      const n = charCount(t.text), word = isWord(t.text);
      total += n;
      if (word) out.dlgWords++;
      const id = s.who[i] && known(s.who[i]) ? s.who[i] : null;
      if (!id) {
        if (word) { out.unassigned.words++; loose = true; }
        out.unassigned.chars += n;
        return;
      }
      const c = get(id);
      c.chars += n;
      share.set(id, (share.get(id) || 0) + n);
      const st = talk.get(id) || { open: false, caption: '', last: '' };
      const caption = fi + ':' + t.line;
      if (word) {
        c.words++;
        const newCaption = st.caption && st.caption !== caption;
        if (!st.open || (newCaption && STARTS_UPPER.test(t.text) && !CARRIES_ON.test(st.last))) { c.sentences++; st.open = true; }
      }
      if (ENDS.test(t.text)) st.open = false;
      st.caption = caption;
      st.last = t.text;
      talk.set(id, st);
    });
    if (loose) out.unassigned.frames++;
    for (const [id, n] of share) {
      const c = get(id);
      c.speak += total ? d * n / total : 0;
      if (s.tokens.some((t, i) => s.who[i] === id && isWord(t.text))) c.dlgFrames++;
    }
  });
  for (const c of Object.values(out.chars)) c.scenes = c.screen > 0 || c.full > 0 || c.partial > 0 || c.chars > 0 ? 1 : 0;
  return out;
}

/** Add up several analyses (the projects of a folder). `scenes` counts the projects a character is in. */
export function combine(list) {
  const out = {
    duration: 0, frames: 0, done: 0, stale: 0, dlgWords: 0, nobody: 0,
    unassigned: { words: 0, chars: 0, frames: 0 }, chars: {},
  };
  for (const a of list) {
    for (const k of ['duration', 'frames', 'done', 'stale', 'dlgWords', 'nobody']) out[k] += a[k];
    for (const k of ['words', 'chars', 'frames']) out.unassigned[k] += a.unassigned[k];
    for (const [id, c] of Object.entries(a.chars)) {
      const o = (out.chars[id] ||= blank());
      for (const k of SUMS) o[k] += c[k];
    }
  }
  return out;
}

/** Words per minute while speaking (null when they never speak). */
export const wpm = c => (c.speak > 0 && c.words ? c.words / (c.speak / 60) : null);

/** Is every frame of this analysis marked done (and none changed since)? */
export const isComplete = a => a.frames > 0 ? a.done === a.frames : true;
