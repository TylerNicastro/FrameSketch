// Folder mode of the editor: every project (scene) in a folder, one after the other in the folder's
// custom order. Playback runs from each scene into the next, and whichever scene is showing is a
// normal editor scene, with all the drawing, caption, frame and audio tools.
//
// Only the scenes around the current one are kept decoded (drawings take a lot of memory), plus any
// with unsaved changes. Each project's latest save is the one that is opened, played and saved.
import { $, el, sheet, toast, isModalOpen, clamp } from './util.js';
import { api } from './api.js';
import * as A from './audio.js';
import { parseScene, sceneView } from './editor.js';
import { recordVideo } from './video.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
export const fmtTime = s => {
  const t = Math.floor(s + 1e-6), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/** The playable scenes of a list of projects (those with a save): [{ project, meta, sc }]. */
export const scenesOf = projects => projects.filter(p => p.saves.length).map(p => ({ project: p, meta: p.saves[0], sc: null, loading: null }));

const lengthOf = s => (s.sc ? s.sc.frames.reduce((t, f) => t + f.duration, 0) : s.meta.duration || 0);
const totalOf = scenes => scenes.reduce((t, s) => t + lengthOf(s), 0);

async function fetchScene(s) {
  const save = await api.getSave(s.project.id, s.meta.id);
  return Object.assign(await parseScene(save.doc), { project: s.project, saveMeta: s.meta });
}

export class FolderSession {
  constructor(ed, name, projects) {
    this.ed = ed;
    this.name = name;
    this.scenes = scenesOf(projects);
    this.at = 0;
    this.token = 0; // a newer switch (or closing) cancels one that is still loading
  }

  get open() { return this.ed.folder === this; }
  get looping() { return $('#chkLoop').checked; }
  has(i) { return i >= 0 && i < this.scenes.length; }

  /** The scene that plays after the current one (-1 = the folder ends here). */
  nextIndex() {
    if (this.has(this.at + 1)) return this.at + 1;
    return this.looping ? 0 : -1;
  }

  // ---------------------------------------------------------------- loading
  load(i) {
    const s = this.scenes[i];
    if (s.sc) return Promise.resolve(s.sc);
    s.loading ||= fetchScene(s)
      .then(sc => (s.sc ||= sc))
      .catch(e => { throw new Error(`Could not open "${s.project.name}": ${e.message}`); })
      .finally(() => { s.loading = null; });
    return s.loading;
  }

  /** Get the next scene ready, so playback runs straight into it, and drop the far-away ones. */
  async preload() {
    this.evict();
    const n = this.nextIndex();
    if (n < 0 || n === this.at) return;
    try {
      const sc = await this.load(n);
      const ed = this.ed;
      if (this.open && ed.playing && ed.playRate !== 1 && this.nextIndex() === n) sceneView(sc).stretchedBuffer(ed.playRate);
    } catch { /* reported when the scene is actually needed */ }
    if (this.open) this.evict();
  }

  evict() {
    const next = this.nextIndex();
    this.scenes.forEach((s, i) => {
      const sc = s.sc;
      if (!sc || Math.abs(i - this.at) <= 1 || i === next || i === this.target) return;
      if (sc.dirty || sc.saving || sc === this.ed.sc || sc === this.ed.recScene) return;
      s.meta = sc.saveMeta;
      s.sc = null;
    });
  }

  // ---------------------------------------------------------------- moving between scenes
  /** Show scene `i` at frame `frame` (Infinity = its last). Resolves to false if it didn't happen. */
  async go(i, frame = 0) {
    const ed = this.ed;
    if (!this.has(i)) return false;
    if (ed.mic.recording) { toast('Stop the recording before switching scenes.', true); return false; }
    const token = ++this.token;
    const current = () => this.open && token === this.token;
    this.target = i;
    this.renderBar();
    let sc;
    try {
      sc = await this.load(i);
    } catch (e) {
      if (current()) { this.target = null; this.renderBar(); toast(e.message, true); }
      return false;
    }
    // don't pull the scene out from under a stroke, a drag or an open dialog
    while (current() && (ed.action || ed.stroke || ed.gesture || isModalOpen())) await sleep(40);
    if (!current()) return false;
    this.target = null;
    if (ed.mic.recording) { this.renderBar(); return false; }
    const playing = ed.playing;
    if (playing) ed.stop();
    this.enter(i, sc, frame);
    ed.renderAll();
    ed.goto(ed.cur);
    if (playing) ed.play();
    return true;
  }

  goTo(sc, frame) { return this.go(this.scenes.findIndex(s => s.sc === sc), frame); }

  enter(i, sc, frame = 0) {
    this.at = i;
    this.scenes[i].sc = sc;
    sc.cur = clamp(frame, 0, sc.frames.length - 1);
    this.ed.switchScene(sc);
    this.renderBar(true);
    this.preload();
  }

  /**
   * Playback reached the end of a scene: carry on into the next one, whose first frame starts at
   * audio-clock time `at`. Returns false when there is nothing after it.
   */
  playNext(at) {
    const i = this.nextIndex(), ed = this.ed;
    if (i < 0) return false;
    if (A.audioCtx().currentTime - at > 1) at = null; // the tab was in the background: carry on from here
    this.token++; // playback moved on: forget a switch that was still loading
    this.target = null;
    const sc = this.scenes[i].sc;
    if (sc) { this.playInto(i, sc, at); return true; }
    const play = ed.playToken;
    toast('Loading the next scene…');
    this.load(i).then(sc2 => {
      if (!this.open || !ed.playing || ed.playToken !== play) return;
      $('#toast').hidden = true;
      this.playInto(i, sc2, null);
    }, e => {
      if (!this.open || ed.playToken !== play) return;
      ed.stop();
      toast(e.message, true);
    });
    return true;
  }

  playInto(i, sc, at) {
    const ed = this.ed;
    this.enter(i, sc);
    ed.startPass(0, at);
    ed.render();
    ed.runPlayback();
    // the panels and thumbnails are slower to build: let the new frame reach the screen first
    setTimeout(() => {
      if (!this.open || ed.sc !== sc) return;
      ed.renderAll();
      ed.markActiveCard();
    }, 0);
  }

  // ---------------------------------------------------------------- the scene bar
  renderBar(reveal = false) {
    const list = $('#sceneList');
    if (list.children.length !== this.scenes.length || this.barOf !== list.firstChild) {
      list.replaceChildren(...this.scenes.map((s, i) => el('button', {
        class: 'scene-chip', onclick: e => { e.currentTarget.blur(); this.go(i); },
      }, el('b', { textContent: i + 1 }), el('span', { class: 'sc-name', textContent: s.project.name }), el('span', { class: 'sc-len' }))));
      this.barOf = list.firstChild;
    }
    this.scenes.forEach((s, i) => {
      const chip = list.children[i];
      chip.classList.toggle('active', i === this.at);
      chip.classList.toggle('loading', i === this.target && i !== this.at);
      chip.classList.toggle('unsaved', !!s.sc?.dirty);
      chip.title = `${s.project.name} (scene ${i + 1})${s.sc?.dirty ? ' · unsaved changes' : ''}`;
      chip.lastChild.textContent = lengthOf(s).toFixed(1) + 's';
    });
    if (reveal) list.children[this.at]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('#sceneFolder').textContent = '📁 ' + this.name;
    $('#btnScenePrev').disabled = !this.has(this.at - 1);
    $('#btnSceneNext').disabled = !this.has(this.at + 1);
    this.showTime();
  }

  /** Where we are in the whole folder; `t` = seconds into the current scene. */
  showTime(t = this.ed.timing().starts.get(this.ed.frame?.id) || 0) {
    const text = `${fmtTime(totalOf(this.scenes.slice(0, this.at)) + t)} / ${fmtTime(totalOf(this.scenes))}`;
    const info = $('#sceneInfo');
    if (info.textContent !== text) info.textContent = text;
  }

  async playAll() {
    if (this.ed.playing) this.ed.stop();
    if (this.at === 0) this.ed.goto(0);
    else if (!await this.go(0)) return;
    if (!this.ed.playing) this.ed.play();
  }
}

// =====================================================================
// exporting the whole folder as one video
// =====================================================================
/**
 * Ask how to export the folder. Resolves to { scene: true } (only offered with `withScene`),
 * { targetBytes } or { bitrate } for the whole folder, or null when cancelled.
 */
export async function askFolderVideo(name, scenes, { withScene = false } = {}) {
  const total = totalOf(scenes);
  const smallest = Math.max(9, total * 428000 / 8e6); // the encoder's lowest bitrate, in MB
  const quality = el('select', {},
    el('option', { value: 'best', textContent: 'Best quality' }),
    el('option', { value: 'small', textContent: smallest < 10 ? 'Small: under 10 MB, for Discord' : `Small: about ${Math.round(smallest)} MB or less` }));
  if (total <= 60) quality.value = 'small'; // short enough to look good and still fit
  const n = scenes.length;
  const r = await sheet({
    title: 'Export video',
    body: [
      el('p', { textContent: `The whole folder "${name}" is ${n} scene${n === 1 ? '' : 's'}, ${fmtTime(total)} long, joined into one video in their custom order.` }),
      el('label', { class: 'cl-field' }, 'Quality of the whole-folder video', quality),
    ],
    buttons: [
      ...(withScene ? [{ label: 'This scene only', value: 'scene' }] : []),
      { label: 'Export whole folder', value: 'all', primary: true },
    ],
  });
  if (r === 'scene') return { scene: true };
  if (r !== 'all') return null;
  return quality.value === 'small' ? { targetBytes: 9e6 } : { bitrate: 4e6 };
}

/** Encode `scenes` into one video, showing progress. Scenes open in the editor are used as they are there. */
export async function encodeFolder(scenes, opts) {
  const signal = { cancelled: false };
  const text = el('p', { textContent: 'Starting…' });
  const bar = el('progress', { max: 1, value: 0, style: 'width:100%' });
  let closeSheet, finished = false;
  sheet({ title: 'Exporting the folder', body: [text, bar], sticky: true, onOpen: c => { closeSheet = c; } })
    .then(() => { if (!finished) signal.cancelled = true; });
  let verb = 'Encoding';
  try {
    const res = await recordVideo(scenes.map(s => ({
      name: s.project.name,
      width: s.sc?.W || s.project.width || 1280,
      height: s.sc?.H || s.project.height || 720,
      frames: s.sc?.frames.length || s.meta.frames || 1,
      duration: lengthOf(s),
      load: async () => sceneView(s.sc || await fetchScene(s)),
    })), {
      ...opts, signal,
      onFallback: () => { verb = 'Recording in real time (keep this tab open)'; },
      onProgress: (t, total, i) => {
        text.textContent = `${verb}: scene ${i + 1} of ${scenes.length}, ${fmtTime(t)} / ${fmtTime(total)}`;
        bar.value = total ? t / total : 0;
      },
    });
    if (!res) toast('Video export cancelled');
    return res;
  } finally {
    finished = true;
    closeSheet();
  }
}
