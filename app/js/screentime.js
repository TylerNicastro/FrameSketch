// Screentime: look through a save's frames (nothing can be edited here), mark which characters are
// in each one (fully or partly) and who says which words of its captions, and get the stats:
// screen time, dialogue frames, sentences, words, characters spoken and speaking speed, plus a pie
// of who is on screen. A folder's view adds up all its projects once every one of them is done.
//
// The character list is shared by every project (characters.js); each project keeps its own
// markings, keyed by frame id (screenstats.js describes the format and does the counting).
import { $, el, clamp, makeCanvas, loadImage, toast, modal, sheet, confirmModal, promptModal, isModalOpen } from './util.js';
import { api } from './api.js';
import * as L from './library.js';
import * as C from './characters.js';
import * as S from './screenstats.js';
import { drawSavedFrame } from './editor.js';

const PREFS_KEY = 'framesketch.screentime';
const OTHER_COLOR = '#6b7180';
const PIE_SLICES = 7; // past this many characters, the rest are one "Other" slice
const UNDO_LIMIT = 100;

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** 4.5 s, 1:05, 1:02:03 */
const fmtTime = s => {
  if (s < 60) return `${Math.round(s * 10) / 10} s`;
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
const fmtPct = v => (!Number.isFinite(v) ? '—' : v >= 10 || v === 0 ? `${Math.round(v)}%` : `${Math.round(v * 10) / 10}%`);
const fmtNum = n => Math.round(n).toLocaleString();
/** Dark or light text, whichever reads on this fill. */
const inkOn = hex => {
  const n = parseInt(hex.slice(1), 16), lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const Y = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return Y > 0.33 ? '#0b0b0b' : '#ffffff';
};

export class Screentime {
  constructor({ onBack }) {
    this.onBack = onBack;
    let p = {};
    try { p = JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { /* storage blocked */ }
    this.prefs = {
      partial: [1, 0.5, 0].includes(p.partial) ? p.partial : 1,
      pie: p.pie === 'words' ? 'words' : 'screen',
      sort: typeof p.sort === 'string' ? p.sort : 'screen',
      desc: p.desc !== false,
    };
    this.collapsed = new Set(Array.isArray(p.collapsed) ? p.collapsed : []);
    this.cast = C.normalize(null);
    this.images = new Map(); // a few decoded drawings for the big view
    this.undoStack = [];
    this.redoStack = [];
    this.bindUI();
  }

  savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...this.prefs, collapsed: [...this.collapsed] })); } catch { /* storage blocked */ }
  }

  get frames() { return this.doc?.frames || []; }
  get frame() { return this.frames[this.cur]; }
  opts() { return { partialWeight: this.prefs.partial, known: id => !!this.cast.chars[id] }; }

  // =====================================================================
  // opening and closing
  // =====================================================================
  async loadCast() {
    try { this.cast = C.normalize(await api.getCharacters()); } catch (e) { toast('Could not read the character list: ' + e.message, true); }
  }

  show() {
    $('#home').hidden = true;
    $('#screentime').hidden = false;
  }

  /** Open a project (its latest save). `from`: the folder view to go back to. */
  async openProject(p, { from = null } = {}) {
    if (!p.saves?.length) { toast('This project has no saves yet.', true); return; }
    await this.flush();
    this.mode = 'project';
    this.from = from;
    this.project = p;
    this.tab = 'frames';
    this.undoStack = [];
    this.redoStack = [];
    toast('Opening…');
    const [, rec] = await Promise.all([this.loadCast(), api.getScreentime(p.id).catch(() => ({}))]);
    this.rec = { version: 1, frames: rec?.frames && typeof rec.frames === 'object' ? rec.frames : {} };
    await this.loadSave(p.saves[0]);
    $('#toast').hidden = true;
    this.show();
  }

  async loadSave(meta) {
    const save = await api.getSave(this.project.id, meta.id);
    this.saveMeta = meta;
    this.doc = save.doc;
    this.states = [];
    this.images.clear();
    const todo = this.frames.findIndex((_, i) => !this.st(i).done);
    this.cur = todo < 0 ? 0 : todo;
    this.renderAll();
  }

  async back() {
    await this.flush();
    this.observer?.disconnect();
    this.doc = null;
    this.states = [];
    this.images.clear();
    const from = this.mode === 'project' ? this.from : null;
    if (from) { await this.openFolder(from.id, from.lib, from.projects); return; }
    $('#screentime').hidden = true;
    this.mode = null;
    await this.onBack();
  }

  // =====================================================================
  // saving the markings
  // =====================================================================
  changed() {
    this.pending = true;
    this.showSaveState('unsaved');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 600);
  }

  async flush() {
    clearTimeout(this.saveTimer);
    if (!this.pending || !this.project) return;
    this.pending = false;
    this.showSaveState('saving');
    try {
      await api.setScreentime(this.project.id, this.rec);
      if (!this.pending) this.showSaveState('saved');
    } catch (e) {
      this.pending = true;
      this.showSaveState('unsaved');
      toast('Could not save the screentime markings: ' + e.message, true);
    }
  }

  showSaveState(state) {
    const s = $('#stSaveState');
    s.textContent = { saving: 'Saving…', saved: 'Saved', unsaved: 'Unsaved' }[state] || '';
    s.className = 'save-state ' + state;
    clearTimeout(this.saveStateTimer);
    if (state === 'saved') this.saveStateTimer = setTimeout(() => { if (!this.pending) s.textContent = ''; }, 2000);
  }

  async saveCast(cast) {
    if (!cast) return;
    this.cast = cast;
    this.renderChars();
    if (this.mode === 'project') { this.renderGridBadges(); this.renderDetail(); if (this.tab === 'stats') this.renderStats(); }
    try { await api.setCharacters(cast); } catch (e) { toast('Could not save the character list: ' + e.message, true); }
  }

  // =====================================================================
  // frame state and edits
  // =====================================================================
  /** The frame's dialogue, speakers, cast and done-ness (cached until it's edited). */
  st(i) {
    return (this.states[i] ||= S.frameState(this.doc, this.frames[i], this.rec.frames[this.frames[i].id]));
  }

  /** Change the current frame's markings: `fn(entry, state)` edits a copy, which is then stored. */
  edit(fn, i = this.cur) {
    const f = this.frames[i], s = this.st(i);
    const e = { done: s.done, cast: { ...s.cast }, text: s.key, who: [...s.who] };
    if (fn(e, s) === false) return;
    if (!e.who.some(Boolean)) e.who = [];
    this.pushUndo(f.id);
    this.rec.frames[f.id] = e;
    this.states[i] = null;
    this.changed();
    this.updateCard(i);
    if (i === this.cur) { this.renderDetail(); this.renderChars(); }
    this.renderProgress();
  }

  pushUndo(fid) {
    const before = this.rec.frames[fid];
    this.undoStack.push({ fid, entry: before ? structuredClone(before) : null });
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(redo = false) {
    const from = redo ? this.redoStack : this.undoStack, to = redo ? this.undoStack : this.redoStack;
    const step = from.pop();
    if (!step) return;
    to.push({ fid: step.fid, entry: this.rec.frames[step.fid] ? structuredClone(this.rec.frames[step.fid]) : null });
    if (step.entry) this.rec.frames[step.fid] = step.entry; else delete this.rec.frames[step.fid];
    const i = this.frames.findIndex(f => f.id === step.fid);
    if (i >= 0) { this.states[i] = null; this.updateCard(i); if (i !== this.cur) this.go(i); }
    this.changed();
    this.renderDetail();
    this.renderChars();
    this.renderProgress();
  }

  /** In the frame / partly in it / not in it. `how`: 'full' toggles in or out, 'partial' toggles partly. */
  toggleCast(id, how) {
    this.edit(e => {
      const cur = e.cast[id];
      if (how === S.FULL) { if (cur) delete e.cast[id]; else e.cast[id] = S.FULL; } else e.cast[id] = cur === S.PARTIAL ? S.FULL : S.PARTIAL;
    });
  }

  /** Make `id` the speaker to paint words with, and give them the frame's unassigned words (all words with `all`). */
  speak(id, all = false) {
    this.brush = id;
    const s = this.st(this.cur);
    if (s.tokens.length && s.who.some(w => all ? w !== id : !w)) this.edit(e => { e.who = s.tokens.map((_, i) => (all ? id : e.who[i] || id)); });
    else { this.renderDetail(); this.renderChars(); }
  }

  setDone(v) { this.edit(e => { if (e.done === v) return false; e.done = v; }); }

  doneNext() {
    if (!this.st(this.cur).done) this.setDone(true);
    if (this.cur < this.frames.length - 1) this.go(this.cur + 1);
    else if (this.frames.every((_, i) => this.st(i).done)) toast('Every frame is done. See the Stats tab.');
  }

  nextTodo() {
    const n = this.frames.length;
    for (let k = 1; k <= n; k++) {
      const i = (this.cur + k) % n;
      if (!this.st(i).done) return this.go(i);
    }
    toast('Every frame is done.');
  }

  copyPrev() {
    if (this.cur === 0) { toast('This is the first frame.'); return; }
    const prev = this.st(this.cur - 1).cast;
    this.edit(e => { e.cast = { ...prev }; });
  }

  go(i) {
    i = clamp(i, 0, this.frames.length - 1);
    if (i === this.cur && this.drawnCur === i) return;
    const old = this.cur;
    this.cur = i;
    $(`#stGrid .st-card[data-i="${old}"]`)?.classList.remove('active');
    const card = $(`#stGrid .st-card[data-i="${i}"]`);
    card?.classList.add('active');
    card?.scrollIntoView({ block: 'nearest' });
    this.renderDetail();
    this.renderChars();
  }

  // =====================================================================
  // rendering: project
  // =====================================================================
  renderAll() {
    $('#stTitle').textContent = this.project.name;
    $('#stSub').textContent = '';
    const pick = $('#stSave');
    pick.replaceChildren(...this.project.saves.map((s, i) => el('option', { value: s.id, textContent: s.name + (i === 0 ? ' (latest)' : ''), selected: s.id === this.saveMeta.id })));
    $('#stSaveWrap').hidden = this.project.saves.length < 2;
    $('#stTabs').hidden = false;
    $('#stBack').innerHTML = this.from ? '&larr; Folder' : '&larr; Projects';
    this.showTab();
    this.renderGrid();
    this.renderDetail();
    this.renderChars();
    this.renderProgress();
  }

  showTab() {
    const frames = this.mode === 'project' && this.tab === 'frames';
    $('#stFramesPane').hidden = !frames;
    $('#stStatsPane').hidden = frames;
    $('#stSide').hidden = !frames;
    for (const b of $('#stTabs').children) b.classList.toggle('active', b.dataset.tab === this.tab);
    if (this.mode === 'project' && this.tab === 'stats') this.renderStats();
  }

  renderProgress() {
    if (this.mode !== 'project') return;
    const done = this.frames.filter((_, i) => this.st(i).done).length;
    $('#stProgress').textContent = `${done} / ${plural(this.frames.length, 'frame')} done`;
    $('#stProgress').classList.toggle('all-done', done === this.frames.length);
  }

  thumbSize() {
    const { width: W, height: H } = this.doc;
    let w = 200, h = Math.round(200 * H / W);
    if (h > 140) { h = 140; w = Math.round(140 * W / H); }
    return [Math.max(1, w), Math.max(1, h)];
  }

  renderGrid() {
    const grid = $('#stGrid');
    grid.innerHTML = '';
    this.observer?.disconnect();
    const doc = this.doc;
    let chain = Promise.resolve();
    // draw thumbnails as they scroll into view, one at a time (decoding every drawing at once is slow)
    this.observer = new IntersectionObserver(entries => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        this.observer.unobserve(en.target);
        const i = +en.target.dataset.i, c = en.target.querySelector('canvas');
        chain = chain.then(() => (this.doc === doc ? drawSavedFrame(c, doc, doc.frames[i]) : null)).catch(() => {});
      }
    }, { rootMargin: '300px' });
    const [w, h] = this.thumbSize();
    this.frames.forEach((f, i) => {
      const card = el('div', { class: 'st-card' + (i === this.cur ? ' active' : ''), dataset: { i } },
        el('canvas', { width: w, height: h }),
        el('div', { class: 'fmeta' }, el('b', { textContent: '#' + (i + 1) }), el('span', { textContent: (+f.duration || 0).toFixed(2) + 's' })),
        el('div', { class: 'badges' }),
        el('div', { class: 'st-dots' }));
      card.addEventListener('click', () => this.go(i));
      grid.append(card);
      this.observer.observe(card);
      this.updateCard(i, card);
    });
  }

  renderGridBadges() { this.frames.forEach((_, i) => this.updateCard(i)); }

  /** The badges and cast dots on a frame's card. */
  updateCard(i, card = $(`#stGrid .st-card[data-i="${i}"]`)) {
    if (!card) return;
    const s = this.st(i);
    const loose = s.tokens.some((t, j) => !s.who[j] && S.isWord(t.text));
    card.classList.toggle('done', s.done);
    card.querySelector('.badges').replaceChildren(
      s.tokens.length ? el('span', { class: 'badge' + (loose ? ' warn' : ''), title: loose ? 'Some of the dialogue has no speaker yet' : 'Every word has a speaker', textContent: loose ? 'CC ?' : 'CC' }) : '',
      s.stale ? el('span', { class: 'badge warn', title: 'The captions changed since this frame was marked', textContent: '⚠ changed' })
        : s.done ? el('span', { class: 'badge ok', title: 'Done', textContent: '✓' }) : '');
    card.querySelector('.st-dots').replaceChildren(...Object.entries(s.cast).filter(([id]) => this.cast.chars[id]).map(([id, how]) => {
      const c = this.cast.chars[id];
      return el('span', { class: 'st-dot' + (how === S.PARTIAL ? ' partial' : ''), style: `--c:${c.color}`, title: c.name + (how === S.PARTIAL ? ' (partly)' : '') });
    }));
  }

  async drawView() {
    const f = this.frame, doc = this.doc;
    if (!f) return;
    const view = $('#stView');
    const w = Math.min(doc.width, 1280), h = Math.max(1, Math.round(w * doc.height / doc.width));
    const seq = this.viewSeq = (this.viewSeq || 0) + 1;
    const image = src => {
      if (!this.images.has(src)) {
        if (this.images.size > 24) this.images.delete(this.images.keys().next().value);
        this.images.set(src, loadImage(src));
      }
      return this.images.get(src);
    };
    const tmp = makeCanvas(w, h);
    await drawSavedFrame(tmp, doc, f, image);
    if (seq !== this.viewSeq || doc !== this.doc) return; // a newer frame is on its way
    if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
    view.getContext('2d').clearRect(0, 0, w, h);
    view.getContext('2d').drawImage(tmp, 0, 0);
    // the next frame's drawings too, so stepping through is quick
    const next = this.frames[this.cur + 1];
    if (next) for (const l of doc.layers) if (l.type === 'raster' && next.cels?.[l.id]) image(next.cels[l.id]).catch(() => {});
  }

  renderDetail() {
    if (this.mode !== 'project' || !this.frame) return;
    this.drawnCur = this.cur;
    this.drawView();
    const s = this.st(this.cur), f = this.frame;
    $('#stFrameNo').textContent = `Frame ${this.cur + 1} of ${this.frames.length} · ${(+f.duration || 0).toFixed(2)} s`;
    $('#stPrev').disabled = this.cur === 0;
    $('#stNext').disabled = this.cur === this.frames.length - 1;
    const done = $('#stDone');
    done.textContent = s.done ? '✓ Done' : 'Mark done';
    done.classList.toggle('on', s.done);
    done.title = s.done ? 'Done. Click to mark it not done.' : 'Mark this frame done';
    $('#stCopyPrev').disabled = this.cur === 0;
    $('#stStale').hidden = !s.stale;

    const brush = this.brush && this.cast.chars[this.brush];
    $('#stDlgHint').textContent = !s.tokens.length ? ''
      : brush ? `Painting with ${brush.name}: click or drag across words. Click a word of theirs or right-click to clear it.`
        : 'Press 💬 next to a character to give them the words, or to pick who to paint with.';
    const words = $('#stWords');
    words.classList.toggle('empty', !s.tokens.length);
    if (!s.tokens.length) {
      words.replaceChildren(el('span', { class: 'muted', textContent: 'No captions on this frame.' }));
    } else {
      const lines = s.lines.map(() => el('div', { class: 'st-line' }));
      s.tokens.forEach((t, i) => {
        const sp = el('span', { class: 'st-word', textContent: t.text, dataset: { i } });
        this.styleWord(sp, s.who[i]);
        lines[t.line].append(sp, ' ');
      });
      words.replaceChildren(...lines);
    }

    const counts = new Map();
    s.tokens.forEach((t, i) => { const id = s.who[i] && this.cast.chars[s.who[i]] ? s.who[i] : null; if (S.isWord(t.text)) counts.set(id, (counts.get(id) || 0) + 1); });
    const chips = [...counts].map(([id, n]) => {
      const c = id && this.cast.chars[id];
      return el('span', { class: 'st-chip' + (c ? '' : ' none'), style: c ? `--c:${c.color}` : '' },
        el('span', { class: 'st-swatch' }), `${c ? c.name : 'No speaker'} · ${plural(n, 'word')}`);
    });
    if (s.who.some(Boolean)) chips.push(el('button', { class: 'small', textContent: 'Clear speakers', onclick: () => this.edit(e => { e.who = []; }) }));
    $('#stSpeakers').replaceChildren(...chips);
  }

  styleWord(sp, id) {
    const c = id && this.cast.chars[id];
    sp.classList.toggle('has', !!c);
    sp.style.setProperty('--c', c ? c.color : 'transparent');
    sp.title = c ? c.name : 'No speaker yet';
  }

  // ---------------- characters ----------------
  /** The folder new characters and folders go in: the selected folder, or the selected character's. */
  currentFolder() {
    if (!this.selRef) return L.ROOT;
    const { kind, id } = L.parseRef(this.selRef);
    if (kind === 'folder' && this.cast.folders[id]) return id;
    return L.parentOf(this.cast, this.selRef) || L.ROOT;
  }

  renderChars() {
    const list = $('#stChars');
    const keep = list.scrollTop;
    list.innerHTML = '';
    if (this.selRef && !L.parentOf(this.cast, this.selRef)) this.selRef = null;
    const filter = $('#stFilter').value.trim().toLowerCase();
    const tree = L.buildTree(this.cast, C.asItems(this.cast), 'order');
    let rows = L.flatten(tree, filter ? new Set() : this.collapsed);
    if (filter) rows = rows.filter(r => r.node.kind === 'project' && r.node.name.toLowerCase().includes(filter)).map(r => ({ ...r, depth: 0 }));
    const s = this.mode === 'project' && this.frame ? this.st(this.cur) : null;
    const spoken = new Map();
    s?.tokens.forEach((t, i) => { if (s.who[i] && S.isWord(t.text)) spoken.set(s.who[i], (spoken.get(s.who[i]) || 0) + 1); });
    this.hotkeys = [];
    for (const { node, depth } of rows) {
      const folder = node.kind === 'folder';
      const li = el('li', { class: `${folder ? 'folder' : 'char'}${node.ref === this.selRef ? ' active' : ''}`, style: `--depth:${depth}` });
      li.dataset.ref = node.ref;
      li.append(el('span', { class: 'drag', title: 'Drag to move', textContent: '⠿' }));
      if (folder) {
        const open = !this.collapsed.has(node.id);
        li.append(
          el('button', { class: 'caret', title: open ? 'Collapse' : 'Expand', textContent: open ? '▾' : '▸', onclick: e => { e.stopPropagation(); this.toggleFolder(node.id); } }),
          el('span', { class: 'name', textContent: '📁 ' + node.name }),
          el('span', { class: 'muted small', textContent: node.count || '' }));
        li.addEventListener('dblclick', () => this.toggleFolder(node.id));
      } else {
        const c = this.cast.chars[node.id], how = s?.cast[node.id];
        const key = this.hotkeys.length < 9 ? this.hotkeys.push(node.id) : 0;
        li.style.setProperty('--c', c.color);
        li.classList.toggle('in', !!how);
        li.append(
          el('input', { type: 'checkbox', checked: !!how, title: `In this frame${key ? ` (${key})` : ''}`, disabled: !s, onclick: e => { e.stopPropagation(); this.toggleCast(node.id, S.FULL); } }),
          el('span', { class: 'dot' }),
          el('span', { class: 'name', textContent: c.name }),
          key ? el('span', { class: 'st-key', title: `${key}: in the frame · Shift+${key}: partly · Alt+${key}: speaker`, textContent: key }) : '',
          el('button', { class: 'half' + (how === S.PARTIAL ? ' on' : ''), textContent: '½', disabled: !s, title: `Only partly in this frame${key ? ` (Shift+${key})` : ''}`, onclick: e => { e.stopPropagation(); this.toggleCast(node.id, S.PARTIAL); } }),
          el('button', { class: 'speak' + (this.brush === node.id ? ' on' : ''), disabled: !s, textContent: '💬' + (spoken.get(node.id) ? ' ' + spoken.get(node.id) : ''),
            title: `Speaker${key ? ` (Alt+${key})` : ''}: gives them this frame's words that have no speaker yet, then click or drag across words to give them more. Shift+click gives them every word.`,
            onclick: e => { e.stopPropagation(); this.speak(node.id, e.shiftKey); } }));
        li.addEventListener('dblclick', e => { if (!e.target.closest('button, input')) this.renameSelected(); });
      }
      li.addEventListener('click', () => this.selectRow(node.ref));
      li.querySelector('.drag').addEventListener('pointerdown', e => this.startDrag(e, node));
      list.append(li);
    }
    list.scrollTop = keep;
    const empty = $('#stCharsEmpty');
    empty.hidden = rows.length > 0;
    empty.textContent = filter ? 'No character has that name.' : 'No characters yet. Add the first with + Character. They are shared by every project.';
    const sel = this.selRef && L.parseRef(this.selRef);
    for (const id of ['stRename', 'stMove', 'stDelete']) $('#' + id).disabled = !sel;
    $('#stColor').disabled = sel?.kind !== 'project';
  }

  selectRow(ref) {
    this.selRef = ref;
    for (const li of $('#stChars').children) li.classList.toggle('active', li.dataset.ref === ref);
    const sel = L.parseRef(ref);
    for (const id of ['stRename', 'stMove', 'stDelete']) $('#' + id).disabled = false;
    $('#stColor').disabled = sel.kind !== 'project';
  }

  toggleFolder(id) {
    if (this.collapsed.has(id)) this.collapsed.delete(id); else this.collapsed.add(id);
    this.savePrefs();
    this.renderChars();
  }

  async addChar() {
    const name = await promptModal('New character', 'Name', '');
    if (!name) return;
    const folder = this.currentFolder();
    const { cast, id } = C.add(this.cast, name, folder);
    this.collapsed.delete(folder);
    this.selRef = L.pref(id);
    await this.saveCast(cast);
    $(`#stChars li[data-ref="${this.selRef}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  async addFolder() {
    const name = await promptModal('New folder', 'Folder name', 'New folder');
    if (!name) return;
    const parent = this.currentFolder();
    const { cast, id } = C.addFolder(this.cast, name, parent);
    this.collapsed.delete(parent);
    this.selRef = L.fref(id);
    await this.saveCast(cast);
  }

  async renameSelected() {
    if (!this.selRef) return;
    const { kind, id } = L.parseRef(this.selRef);
    if (kind === 'folder') {
      const name = await promptModal('Rename folder', 'Folder name', this.cast.folders[id].name);
      if (name) await this.saveCast(C.renameFolder(this.cast, id, name));
    } else {
      const name = await promptModal('Rename character', 'Name', this.cast.chars[id].name);
      if (name) await this.saveCast(C.update(this.cast, id, { name: name.slice(0, 80) }));
    }
  }

  async colorSelected() {
    const sel = this.selRef && L.parseRef(this.selRef);
    if (sel?.kind !== 'project') return;
    const c = this.cast.chars[sel.id];
    const r = await modal({ title: `Color for ${c.name}`, okText: 'Set color', fields: [{ name: 'color', label: 'Color', type: 'color', value: c.color }] });
    if (r && /^#[0-9a-f]{6}$/i.test(r.color)) await this.saveCast(C.update(this.cast, sel.id, { color: r.color.toLowerCase() }));
  }

  async moveSelected() {
    if (!this.selRef) return;
    const { kind, id } = L.parseRef(this.selRef);
    const options = [{ value: L.ROOT, label: 'Top level' }];
    const walk = (cid, depth) => {
      for (const r of this.cast.order[cid] || []) {
        const x = L.parseRef(r);
        if (x.kind !== 'folder' || (kind === 'folder' && x.id === id)) continue;
        options.push({ value: x.id, label: `${' '.repeat(depth)}📁 ${this.cast.folders[x.id].name}` });
        walk(x.id, depth + 1);
      }
    };
    walk(L.ROOT, 1);
    const name = kind === 'folder' ? this.cast.folders[id].name : this.cast.chars[id].name;
    const r = await modal({ title: `Move "${name}"`, okText: 'Move', fields: [{ name: 'to', label: 'Move to', type: 'select', value: L.parentOf(this.cast, this.selRef) || L.ROOT, options }] });
    if (!r) return;
    this.collapsed.delete(r.to);
    await this.saveCast(C.move(this.cast, this.selRef, r.to));
  }

  async deleteSelected() {
    if (!this.selRef) return;
    const { kind, id } = L.parseRef(this.selRef);
    if (kind === 'folder') {
      const n = this.cast.order[id]?.length || 0;
      const parent = L.parentOf(this.cast, this.selRef);
      const where = parent && parent !== L.ROOT ? `"${this.cast.folders[parent].name}"` : 'the top level';
      if (n && !await confirmModal('Delete folder', `Delete the folder "${this.cast.folders[id].name}"? No characters are deleted: its ${plural(n, 'item')} move to ${where}.`, 'Delete folder')) return;
      this.selRef = null;
      await this.saveCast(C.deleteFolder(this.cast, id));
      return;
    }
    const c = this.cast.chars[id];
    if (!await confirmModal('Delete character', `Delete "${c.name}"? Characters are shared by every project, so they leave the stats of all of them: the frames they were in no longer count them, and their lines have no speaker. This can't be undone.`, 'Delete character')) return;
    this.selRef = null;
    if (this.brush === id) this.brush = null;
    await this.saveCast(C.remove(this.cast, id));
  }

  /** Drag a character or folder by its handle: above / below another row, or into a folder. */
  startDrag(e, node) {
    if (e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    const list = $('#stChars');
    const src = e.target.closest('li');
    let drop = null, raf = 0, lastY = e.clientY, started = false;
    const x0 = e.clientX, y0 = e.clientY;
    try { e.target.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    const clear = () => list.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach(n => n.classList.remove('drop-before', 'drop-after', 'drop-into'));
    const where = (x, y) => {
      const li = document.elementFromPoint(x, y)?.closest?.('#stChars li[data-ref]');
      if (!li) {
        const r = list.getBoundingClientRect();
        const bottom = list.lastElementChild?.getBoundingClientRect().bottom ?? r.top;
        return y > bottom && y < r.bottom + 40 && x > r.left && x < r.right ? { end: true } : null;
      }
      const ref = li.dataset.ref, t = L.parseRef(ref);
      if (ref === node.ref) return null;
      if (node.kind === 'folder' && L.isWithin(this.cast, t.kind === 'folder' ? t.id : L.parentOf(this.cast, ref), node.id)) return null;
      const r = li.getBoundingClientRect(), f = (y - r.top) / r.height;
      const pos = t.kind === 'folder' ? (f < 0.25 ? 'before' : f > 0.75 ? 'after' : 'into') : (f < 0.5 ? 'before' : 'after');
      return { li, ref, pos };
    };
    const autoScroll = () => {
      const r = list.getBoundingClientRect();
      if (lastY < r.top + 30) list.scrollTop -= 10; else if (lastY > r.bottom - 30) list.scrollTop += 10;
      raf = requestAnimationFrame(autoScroll);
    };
    const onMove = ev => {
      lastY = ev.clientY;
      if (!started) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
        started = true;
        src.classList.add('dragging');
        document.body.classList.add('dragging-rows');
        raf = requestAnimationFrame(autoScroll);
      }
      clear();
      drop = where(ev.clientX, ev.clientY);
      if (drop?.li) drop.li.classList.add('drop-' + drop.pos);
      else if (drop?.end) list.lastElementChild?.classList.add('drop-after');
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      cancelAnimationFrame(raf);
      clear();
      src.classList.remove('dragging');
      document.body.classList.remove('dragging-rows');
      if (!started || !drop) return;
      if (drop.end) { this.saveCast(C.move(this.cast, node.ref, L.ROOT)); return; }
      if (drop.pos === 'into') {
        const fid = L.parseRef(drop.ref).id;
        this.collapsed.delete(fid);
        this.saveCast(C.move(this.cast, node.ref, fid));
        return;
      }
      const cid = L.parentOf(this.cast, drop.ref);
      this.saveCast(C.move(this.cast, node.ref, cid, this.cast.order[cid].indexOf(drop.ref) + (drop.pos === 'after' ? 1 : 0)));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // ---------------- word painting ----------------
  paintStart(e) {
    const sp = e.target.closest('.st-word');
    if (!sp || e.button === 1) return;
    e.preventDefault();
    const s = this.st(this.cur);
    const i = +sp.dataset.i;
    let value;
    if (e.button === 2) value = null;
    else if (!this.brush || !this.cast.chars[this.brush]) { toast('Pick a speaker first: press 💬 next to a character.', true); return; } else value = s.who[i] === this.brush ? null : this.brush;
    const who = [...s.who];
    const words = $('#stWords');
    const paint = j => {
      if (who[j] === value) return;
      who[j] = value;
      this.styleWord(words.querySelector(`.st-word[data-i="${j}"]`), value);
    };
    paint(i);
    const move = ev => {
      const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('#stWords .st-word');
      if (t) paint(+t.dataset.i);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (who.some((w, j) => w !== s.who[j])) this.edit(en => { en.who = who; });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  // =====================================================================
  // stats
  // =====================================================================
  renderStats() {
    const a = S.analyze(this.doc, this.rec, this.opts());
    const left = a.frames - a.done;
    const note = left
      ? el('p', { class: 'st-note' }, `⚠ ${plural(left, 'frame')} of ${a.frames} ${left === 1 ? "isn't" : "aren't"} done yet${a.stale ? ` (${a.stale} changed since they were marked)` : ''}. The numbers cover what has been marked so far.`)
      : null;
    $('#stStatsPane').replaceChildren(this.statsView(a, { note }));
  }

  /** Tiles, the pie and the table for an analysis (one save, or a folder's projects added up). */
  statsView(a, { folder = false, projects = 0, note = null } = {}) {
    const rows = Object.entries(a.chars).filter(([id]) => this.cast.chars[id])
      .map(([id, c]) => ({ id, name: this.cast.chars[id].name, color: this.cast.chars[id].color, c }))
      .filter(r => r.c.screen > 0 || r.c.full > 0 || r.c.partial > 0 || r.c.chars > 0);
    const tile = (label, value, title = '') => el('div', { class: 'st-tile', title }, el('b', { textContent: value }), el('span', { class: 'muted', textContent: label }));
    const tiles = el('div', { class: 'st-tiles' },
      folder ? tile('Projects', String(projects)) : '',
      tile('Runtime', fmtTime(a.duration), 'Total length of the frames'),
      tile('Frames', String(a.frames)),
      tile('Characters seen', String(rows.filter(r => r.c.framesOn).length)),
      tile('Words of dialogue', fmtNum(a.dlgWords)),
      tile('Nobody on screen', fmtTime(a.nobody), 'Time in marked frames that have no characters in them'),
      a.unassigned.words ? tile('Words with no speaker', fmtNum(a.unassigned.words), `In ${plural(a.unassigned.frames, 'frame')}`) : '');

    const partial = el('select', { title: 'How much of a frame\'s time counts as screen time for someone only partly in it' },
      [[1, 'its full time'], [0.5, 'half its time'], [0, 'no time']].map(([v, t]) => el('option', { value: v, textContent: t, selected: v === this.prefs.partial })));
    partial.addEventListener('change', () => { this.prefs.partial = +partial.value; this.savePrefs(); this.rerenderStats(); });
    const controls = el('div', { class: 'st-controls' }, el('label', { class: 'check' }, 'A frame someone is only partly in counts for', partial));

    if (!rows.length) {
      return el('div', { class: 'st-stats-inner' }, tiles, note || '', controls,
        el('p', { class: 'muted', textContent: folder ? 'No characters have been marked in these projects.' : 'No characters marked yet. In the Frames tab, tick who is in each frame and give the dialogue its speakers.' }));
    }
    return el('div', { class: 'st-stats-inner' }, tiles, note || '', controls,
      el('div', { class: 'st-stats-row' }, this.pieCard(rows, a), this.tableCard(rows, a, folder)));
  }

  rerenderStats() {
    if (this.mode === 'folder') this.renderFolder(); else this.renderStats();
  }

  pieCard(rows, a) {
    const metric = this.prefs.pie;
    const val = r => (metric === 'words' ? r.c.words : r.c.screen);
    const items = rows.filter(r => val(r) > 0).sort((x, y) => val(y) - val(x));
    const shown = items.length > PIE_SLICES + 1 ? items.slice(0, PIE_SLICES) : items;
    const rest = items.slice(shown.length);
    const slices = shown.map(r => ({ name: r.name, color: r.color, v: val(r) }));
    if (rest.length) slices.push({ name: `Other (${rest.length})`, color: OTHER_COLOR, v: rest.reduce((t, r) => t + val(r), 0), other: rest.map(r => r.name).join(', ') });
    const total = slices.reduce((t, x) => t + x.v, 0);
    const fmt = v => (metric === 'words' ? plural(Math.round(v), 'word') : fmtTime(v));

    const seg = el('div', { class: 'seg' }, ...[['screen', 'Screen time'], ['words', 'Words']].map(([k, t]) =>
      el('button', { class: k === metric ? 'active' : '', textContent: t, onclick: () => { this.prefs.pie = k; this.savePrefs(); this.rerenderStats(); } })));
    const card = el('div', { class: 'panel st-pie-card' },
      el('div', { class: 'panel-head' }, el('h3', { textContent: metric === 'words' ? 'Share of the words' : 'Share of screen time' }), seg));
    if (!total) { card.append(el('p', { class: 'muted', textContent: metric === 'words' ? 'Nobody has any words yet.' : 'Nobody is on screen yet.' })); return card; }

    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 220 220');
    svg.setAttribute('class', 'st-pie');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', (metric === 'words' ? 'Share of the words: ' : 'Share of screen time: ') + slices.map(x => `${x.name} ${fmtPct(x.v / total * 100)}`).join(', '));
    const tip = el('div', { class: 'st-tip', hidden: true });
    const legend = el('ul', { class: 'st-legend-list' });
    const R = 100, cx = 110, cy = 110;
    let ang = -Math.PI / 2;
    const marks = [];
    slices.forEach((x, k) => {
      const frac = x.v / total, a0 = ang, a1 = ang + frac * Math.PI * 2;
      ang = a1;
      let shape;
      if (frac >= 0.9999) {
        shape = document.createElementNS(NS, 'circle');
        shape.setAttribute('cx', cx); shape.setAttribute('cy', cy); shape.setAttribute('r', R);
      } else {
        shape = document.createElementNS(NS, 'path');
        const p = t => `${cx + R * Math.cos(t)} ${cy + R * Math.sin(t)}`;
        shape.setAttribute('d', `M${cx} ${cy}L${p(a0)}A${R} ${R} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}Z`);
      }
      shape.setAttribute('fill', x.color);
      shape.setAttribute('class', 'st-slice');
      svg.append(shape);
      if (frac >= 0.08) {
        const mid = (a0 + a1) / 2, t = document.createElementNS(NS, 'text');
        const rr = frac >= 0.9999 ? 0 : R * 0.62;
        t.setAttribute('x', cx + rr * Math.cos(mid));
        t.setAttribute('y', cy + rr * Math.sin(mid));
        t.setAttribute('fill', inkOn(x.color));
        t.setAttribute('class', 'st-pie-label');
        t.textContent = fmtPct(frac * 100);
        svg.append(t);
      }
      const row = el('li', {},
        el('span', { class: 'st-swatch', style: `--c:${x.color}` }),
        el('span', { class: 'name', textContent: x.name, title: x.other || '' }),
        el('span', { class: 'num', textContent: fmt(x.v) }),
        el('b', { class: 'num', textContent: fmtPct(frac * 100) }));
      legend.append(row);
      marks.push({ shape, row, x, frac });
      const enter = () => {
        marks.forEach(m => { m.shape.classList.toggle('dim', m.shape !== shape); m.row.classList.toggle('hot', m.row === row); });
        tip.replaceChildren(el('b', { textContent: x.name }), el('div', { textContent: `${fmt(x.v)} · ${fmtPct(frac * 100)}` }), x.other ? el('div', { class: 'muted small', textContent: x.other }) : '');
        tip.hidden = false;
      };
      const leave = () => { marks.forEach(m => { m.shape.classList.remove('dim'); m.row.classList.remove('hot'); }); tip.hidden = true; };
      for (const n of [shape, row]) { n.addEventListener('pointerenter', enter); n.addEventListener('pointerleave', leave); }
      shape.addEventListener('pointermove', ev => {
        const r = card.getBoundingClientRect();
        tip.style.left = ev.clientX - r.left + 12 + 'px';
        tip.style.top = ev.clientY - r.top + 12 + 'px';
      });
      row.addEventListener('pointerenter', () => { tip.style.left = '50%'; tip.style.top = '12px'; });
    });
    card.append(el('div', { class: 'st-pie-wrap' }, svg), legend, tip);
    if (metric === 'screen') card.append(el('p', { class: 'muted small', textContent: 'Each character\'s share of all the screen time. Several characters can be on screen at once, so these add up to more than the runtime.' }));
    return card;
  }

  tableCard(rows, a, folder) {
    const time = v => fmtTime(v);
    const COLS = [
      { k: 'name', label: 'Character', v: r => r.name, f: r => el('span', { class: 'st-name' }, el('span', { class: 'st-swatch', style: `--c:${r.color}` }), r.name) },
      folder && { k: 'scenes', label: 'Projects', title: 'How many of the projects they are in or speak in', v: r => r.c.scenes },
      { k: 'screen', label: 'Screen time', title: 'Time of the frames they are in (frames they are partly in count as set above)', v: r => r.c.screen, f: r => time(r.c.screen) },
      { k: 'pct', label: '% of runtime', v: r => (a.duration ? r.c.screen / a.duration : 0), f: r => fmtPct(a.duration ? r.c.screen / a.duration * 100 : 0) },
      { k: 'partial', label: 'Partly in', title: 'Time of the frames they are only partly in', v: r => r.c.partial, f: r => (r.c.partial ? time(r.c.partial) : '—') },
      { k: 'framesOn', label: 'Frames', title: 'Frames they are in (fully or partly)', v: r => r.c.framesOn },
      { k: 'dlgFrames', label: 'Dialogue frames', title: 'Frames in which they say something', v: r => r.c.dlgFrames },
      { k: 'sentences', label: 'Sentences', title: 'A sentence ends with . ! ? or …; a new caption starting with a capital letter after one that didn\'t end in a comma or dash also starts one', v: r => r.c.sentences },
      { k: 'words', label: 'Words', v: r => r.c.words },
      { k: 'chars', label: 'Characters', title: 'Letters, digits and punctuation they say (not spaces)', v: r => r.c.chars },
      { k: 'speak', label: 'Speaking time', title: 'Each frame\'s time, split between the speakers in it by how much of its text each one says', v: r => r.c.speak, f: r => (r.c.speak ? time(r.c.speak) : '—') },
      { k: 'wpm', label: 'Speed', title: 'Words per minute of speaking time', v: r => S.wpm(r.c) ?? -1, f: r => { const w = S.wpm(r.c); return w == null ? '—' : `${Math.round(w)} wpm`; } },
    ].filter(Boolean);
    if (!COLS.some(c => c.k === this.prefs.sort)) this.prefs.sort = 'screen';
    const col = COLS.find(c => c.k === this.prefs.sort), dir = this.prefs.desc ? -1 : 1;
    const sorted = [...rows].sort((x, y) => {
      const vx = col.v(x), vy = col.v(y);
      return (typeof vx === 'string' ? vx.localeCompare(vy, undefined, { numeric: true, sensitivity: 'base' }) : vx - vy) * dir || x.name.localeCompare(y.name);
    });
    const head = el('tr', {}, ...COLS.map(c => el('th', {
      class: c.k === this.prefs.sort ? (this.prefs.desc ? 'sorted desc' : 'sorted asc') : '', title: (c.title ? c.title + '. ' : '') + 'Click to sort', textContent: c.label,
      onclick: () => {
        if (this.prefs.sort === c.k) this.prefs.desc = !this.prefs.desc; else { this.prefs.sort = c.k; this.prefs.desc = c.k !== 'name'; }
        this.savePrefs();
        this.rerenderStats();
      },
    })));
    const body = sorted.map(r => el('tr', {}, ...COLS.map(c => el('td', {}, c.f ? c.f(r) : fmtNum(c.v(r))))));
    if (a.unassigned.words || a.unassigned.chars) {
      const blank = new Set(['scenes', 'screen', 'pct', 'partial', 'framesOn', 'sentences', 'speak', 'wpm']);
      body.push(el('tr', { class: 'st-unassigned' }, ...COLS.map(c => el('td', {},
        c.k === 'name' ? 'No speaker' : c.k === 'words' ? fmtNum(a.unassigned.words) : c.k === 'chars' ? fmtNum(a.unassigned.chars) : c.k === 'dlgFrames' ? fmtNum(a.unassigned.frames) : blank.has(c.k) ? '—' : ''))));
    }
    return el('div', { class: 'panel st-table-card' },
      el('h3', { textContent: 'Characters' }),
      el('div', { class: 'st-table-scroll' }, el('table', { class: 'st-table' }, el('thead', {}, head), el('tbody', {}, ...body))));
  }

  // =====================================================================
  // folder
  // =====================================================================
  /** Projects in a folder and its folders, in the folder's order. */
  static projectsIn(lib, folderId, projects) {
    const byId = new Map(projects.map(p => [p.id, p]));
    const out = [];
    const walk = cid => {
      for (const r of lib.order[cid] || []) {
        const { kind, id } = L.parseRef(r);
        if (kind === 'folder') walk(id); else if (byId.has(id)) out.push(byId.get(id));
      }
    };
    walk(folderId);
    return out;
  }

  async openFolder(folderId, lib, projects) {
    await this.flush();
    this.mode = 'folder';
    this.folder = { id: folderId, lib, projects, name: lib.folders[folderId]?.name || 'Folder' };
    this.project = null;
    this.doc = null;
    this.observer?.disconnect();
    $('#stTitle').textContent = '📁 ' + this.folder.name;
    $('#stSaveWrap').hidden = true;
    $('#stTabs').hidden = true;
    $('#stBack').innerHTML = '&larr; Projects';
    $('#stSaveState').textContent = '';
    $('#stFramesPane').hidden = true;
    $('#stSide').hidden = true;
    const pane = $('#stStatsPane');
    pane.hidden = false;
    this.show();
    const list = Screentime.projectsIn(lib, folderId, projects);
    $('#stSub').textContent = `· ${plural(list.length, 'project')}`;
    $('#stProgress').textContent = '';
    await this.loadCast();
    const seq = this.folderSeq = (this.folderSeq || 0) + 1;
    this.folderData = [];
    for (let k = 0; k < list.length; k++) {
      pane.replaceChildren(el('p', { class: 'muted', textContent: `Reading project ${k + 1} of ${list.length}…` }));
      const p = list[k];
      try {
        const [rec, save] = await Promise.all([
          api.getScreentime(p.id).catch(() => ({})),
          p.saves.length ? api.getSave(p.id, p.saves[0].id) : null,
        ]);
        if (seq !== this.folderSeq) return;
        this.folderData.push({ p, rec: { frames: rec?.frames || {} }, doc: save ? liteDoc(save.doc) : { width: 1, height: 1, layers: [], frames: [] } });
      } catch (e) {
        toast(`Could not read "${p.name}": ${e.message}`, true);
      }
    }
    if (seq !== this.folderSeq) return;
    this.renderFolder();
  }

  renderFolder() {
    const data = this.folderData.map(d => ({ ...d, a: S.analyze(d.doc, d.rec, this.opts()) }));
    const doneCount = data.filter(d => S.isComplete(d.a)).length;
    const all = data.length > 0 && doneCount === data.length;
    $('#stProgress').textContent = data.length ? `${doneCount} / ${plural(data.length, 'project')} done` : '';
    $('#stProgress').classList.toggle('all-done', all);
    const table = el('table', { class: 'st-table st-projects' },
      el('thead', {}, el('tr', {}, el('th', { textContent: 'Project' }), el('th', { textContent: 'Frames done' }), el('th', { textContent: 'Runtime' }), el('th', { textContent: '' }))),
      el('tbody', {}, ...data.map(d => {
        const ok = S.isComplete(d.a);
        return el('tr', { class: ok ? 'ok' : '' },
          el('td', {}, el('span', { class: 'st-name' }, el('span', { class: 'st-state', textContent: ok ? '✓' : '•', title: ok ? 'Done' : 'Not done yet' }), d.p.name)),
          el('td', { textContent: `${d.a.done} / ${d.a.frames}` + (d.a.stale ? ` (${d.a.stale} changed)` : '') }),
          el('td', { textContent: fmtTime(d.a.duration) }),
          el('td', {}, d.p.saves.length ? el('button', { class: ok ? '' : 'primary', textContent: ok ? 'Open' : 'Continue', onclick: () => this.openProject(d.p, { from: this.folder }).catch(e => toast(e.message, true)) }) : el('span', { class: 'muted', textContent: 'No saves' })));
      })));
    const parts = [el('div', { class: 'panel' }, el('h3', { textContent: 'Projects' }), el('div', { class: 'st-table-scroll' }, table))];
    if (!data.length) parts.push(el('p', { class: 'muted', textContent: 'This folder has no projects.' }));
    else if (all) parts.unshift(this.statsView(S.combine(data.map(d => d.a)), { folder: true, projects: data.length }));
    else {
      const left = data.length - doneCount;
      parts.unshift(el('p', { class: 'st-note' }, `The folder's stats appear once every project in it is done: ${plural(left, 'project')} still ${left === 1 ? 'has' : 'have'} frames to mark. Press Continue to work on one.`));
    }
    $('#stStatsPane').replaceChildren(el('div', { class: 'st-stats-inner' }, ...parts));
  }

  // =====================================================================
  // help
  // =====================================================================
  help() {
    const row = (k, t) => el('tr', {}, el('td', {}, ...k.split(' / ').flatMap((x, i) => [i ? ' / ' : '', el('kbd', { textContent: x })])), el('td', { textContent: t }));
    sheet({
      title: 'Screentime',
      body: [
        el('p', { textContent: 'Go through the frames: tick the characters in each one (½ when only part of them is in it), give the caption words their speakers with 💬, then press Done & next. The Stats tab adds it all up; a folder\'s Screentime button adds up its projects once they are all done.' }),
        el('p', { class: 'muted small', textContent: 'Characters are shared by every project. The markings belong to the project, so every save with the same frames shares them. If a caption changes later, its speakers carry over where the words match and the frame asks to be checked again.' }),
        el('table', { class: 'shortcuts' }, el('tbody', {},
          row('← / →', 'Previous / next frame'),
          row('Enter', 'Mark done and go to the next frame'),
          row('N', 'Next frame that isn\'t done'),
          row('P', 'Same characters as the previous frame'),
          row('1 – 9', 'Character in / out of the frame (the numbers in the list)'),
          row('Shift+1 – 9', 'Character partly in the frame'),
          row('Alt+1 – 9', 'Character is the speaker (gets the unassigned words)'),
          row('Right-click', 'Clear a word\'s speaker'),
          row('Ctrl+Z / Ctrl+Y', 'Undo / redo'),
          row('F2', 'Rename the selected character or folder'))),
      ],
    });
  }

  // =====================================================================
  // events
  // =====================================================================
  bindUI() {
    const run = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
    $('#stBack').addEventListener('click', run(() => this.back()));
    $('#stHelp').addEventListener('click', () => this.help());
    $('#stSave').addEventListener('change', run(async e => {
      const s = this.project.saves.find(x => x.id === e.target.value);
      if (s) await this.loadSave(s);
    }));
    $('#stTabs').addEventListener('click', e => {
      const t = e.target.closest('button')?.dataset.tab;
      if (!t || this.mode !== 'project') return;
      this.tab = t;
      this.showTab();
      if (t === 'frames') this.renderChars();
    });
    $('#stPrev').addEventListener('click', () => this.go(this.cur - 1));
    $('#stNext').addEventListener('click', () => this.go(this.cur + 1));
    $('#stDone').addEventListener('click', () => this.setDone(!this.st(this.cur).done));
    $('#stDoneNext').addEventListener('click', () => this.doneNext());
    $('#stCopyPrev').addEventListener('click', () => this.copyPrev());
    $('#stNextTodo').addEventListener('click', () => this.nextTodo());
    $('#stAddChar').addEventListener('click', run(() => this.addChar()));
    $('#stAddFolder').addEventListener('click', run(() => this.addFolder()));
    $('#stRename').addEventListener('click', run(() => this.renameSelected()));
    $('#stColor').addEventListener('click', run(() => this.colorSelected()));
    $('#stMove').addEventListener('click', run(() => this.moveSelected()));
    $('#stDelete').addEventListener('click', run(() => this.deleteSelected()));
    $('#stFilter').addEventListener('input', () => this.renderChars());
    $('#stFilter').addEventListener('keydown', e => { if (e.key === 'Escape') { e.target.value = ''; this.renderChars(); e.target.blur(); } });
    const words = $('#stWords');
    words.addEventListener('pointerdown', e => this.paintStart(e));
    words.addEventListener('contextmenu', e => { if (e.target.closest('.st-word')) e.preventDefault(); });
    // a clicked button keeps focus; let Enter keep meaning "done & next" afterwards
    $('#screentime').addEventListener('pointerup', e => { if (e.pointerType !== 'keyboard' && e.target.closest('button')) setTimeout(() => document.activeElement?.closest?.('#screentime button')?.blur(), 0); });

    window.addEventListener('keydown', e => {
      if ($('#screentime').hidden || isModalOpen()) return;
      if (e.target.matches?.('input[type=text], input[type=number], textarea, select')) return;
      if (e.key === 'F2') { e.preventDefault(); run(() => this.renameSelected())(); return; }
      if (this.mode !== 'project' || this.tab !== 'frames' || !this.frame) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); this.undo(e.shiftKey); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.undo(true); return; }
      if (mod) return;
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      if (digit) {
        const id = this.hotkeys?.[+digit[1] - 1];
        if (!id) return;
        e.preventDefault();
        if (e.altKey) this.speak(id); else this.toggleCast(id, e.shiftKey ? S.PARTIAL : S.FULL);
        return;
      }
      if (e.altKey) return;
      const k = e.key;
      if (k === 'ArrowLeft' || k === ',') { e.preventDefault(); this.go(this.cur - 1); } else if (k === 'ArrowRight' || k === '.') { e.preventDefault(); this.go(this.cur + 1); } else if (k === 'Home') { e.preventDefault(); this.go(0); } else if (k === 'End') { e.preventDefault(); this.go(this.frames.length - 1); } else if (k === 'Enter') {
        if (e.target.closest?.('button')) return;
        e.preventDefault();
        this.doneNext();
      } else if (k.toLowerCase() === 'n') this.nextTodo();
      else if (k.toLowerCase() === 'p') this.copyPrev();
    });
    // save on the way out of the app (phones close background tabs)
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.flush(); });
    window.addEventListener('pagehide', () => this.flush());
  }
}

/** Just what the stats need from a save: frame times and caption layers (not the drawings). */
function liteDoc(doc) {
  const layers = (doc.layers || []).filter(l => l.type === 'caption');
  return {
    width: doc.width, height: doc.height, layers,
    frames: (doc.frames || []).map(f => ({ id: f.id, duration: f.duration, cels: Object.fromEntries(layers.map(l => [l.id, f.cels?.[l.id] || []])) })),
  };
}
