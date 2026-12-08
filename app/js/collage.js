// Collages: pick frames from the projects (scenes) in a folder, filtered by scene and by who is in
// them, choose which keep their captions, and get them laid out together as one picture
// (collagelayout.js) to copy, save or share. A folder can have any number of collages, kept and
// editable from the home screen.
//
// Every collage is stored apart from the projects, all in one list:
//   { version: 1,
//     items: { <id>: { folder, name, created, updated,
//                      frames: [{ p, f, cc, big }],      // project id, frame id, captions, bigger
//                      shape, gap, round, bg, size, seed, // how it is laid out and drawn
//                      filter: { hide: [pid], chars: [charId], match, show },
//                      thumb } } }                        // a small picture for the home screen
// Frames are drawn from their project's latest save, so later edits to the drawings show up.
// Who is in a frame comes from Screentime's markings (characters.js, screenstats.js).
import { $, el, clamp, makeCanvas, loadImage, toast, sheet, promptModal, isModalOpen } from './util.js';
import { api } from './api.js';
import * as L from './library.js';
import * as C from './characters.js';
import * as S from './screenstats.js';
import { drawSavedFrame } from './editor.js';
import { layout, SHAPES, BASE } from './collagelayout.js';

const GAPS = [0, 6, 12, 24];
const SIZES = [1200, 2400, 3600, 4800];
const MAX_AREA = 16_000_000; // pixels: about the most a phone browser will put on one canvas
const THUMB_W = 360;
const NARROW = matchMedia('(max-width: 760px)'); // the phone layout in styles.css
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const ID = /^[\w-]{1,40}$/;
const HEX = /^#[0-9a-f]{6}$/i;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
const keyOf = (pid, fid) => pid + ':' + fid;
const strings = a => (Array.isArray(a) ? a.filter(x => typeof x === 'string') : []);

// =====================================================================
// the stored list
// =====================================================================
function clean(c) {
  const f = c.filter || {};
  return {
    folder: c.folder,
    name: String(c.name || 'Collage').slice(0, 120),
    created: +c.created || 0,
    updated: +c.updated || 0,
    frames: (Array.isArray(c.frames) ? c.frames : [])
      .filter(x => x && typeof x.p === 'string' && typeof x.f === 'string')
      .map(x => ({ p: x.p, f: x.f, cc: x.cc !== false, big: !!x.big })),
    shape: c.shape in SHAPES ? c.shape : 'auto',
    gap: GAPS.includes(c.gap) ? c.gap : 12,
    round: c.round !== false,
    bg: HEX.test(c.bg) ? c.bg.toLowerCase() : '#16181d',
    size: SIZES.includes(c.size) ? c.size : 2400,
    seed: Number.isInteger(c.seed) && c.seed >= 0 ? c.seed : 0,
    filter: { hide: strings(f.hide), chars: strings(f.chars), match: f.match === 'all' ? 'all' : 'any', show: f.show === 'sel' ? 'sel' : 'all' },
    thumb: typeof c.thumb === 'string' && c.thumb.startsWith('data:image/') ? c.thumb : '',
  };
}

/** Make a stored list consistent (drops anything broken). */
export function normalize(raw) {
  const items = {};
  for (const [id, c] of Object.entries(raw?.items || {})) {
    if (ID.test(id) && c && typeof c.folder === 'string') items[id] = clean(c);
  }
  return { version: 1, items };
}

/** A folder's collages, most recently changed first: [{ id, ...collage }]. */
export const forFolder = (store, folder) => Object.entries(store.items)
  .filter(([, c]) => c.folder === folder).map(([id, c]) => ({ id, ...c }))
  .sort((a, b) => b.updated - a.updated);

const withItems = (store, items) => ({ ...store, items });

export function create(store, folder, name) {
  const id = newId(), t = Date.now();
  return { store: withItems(store, { ...store.items, [id]: clean({ folder, name, created: t, updated: t }) }), id };
}

export function rename(store, id, name) {
  if (!store.items[id]) return store;
  return withItems(store, { ...store.items, [id]: { ...store.items[id], name: String(name).slice(0, 120), updated: Date.now() } });
}

export function duplicate(store, id) {
  const c = store.items[id];
  if (!c) return { store, id: null };
  const nid = newId(), t = Date.now();
  return { store: withItems(store, { ...store.items, [nid]: { ...structuredClone(c), name: (c.name + ' (copy)').slice(0, 120), created: t, updated: t } }), id: nid };
}

export function remove(store, id) {
  const items = { ...store.items };
  delete items[id];
  return withItems(store, items);
}

/** Delete every collage of a folder (when the folder is deleted). */
export function removeFolder(store, folder) {
  return withItems(store, Object.fromEntries(Object.entries(store.items).filter(([, c]) => c.folder !== folder)));
}

// =====================================================================
// the screen
// =====================================================================
export class Collage {
  constructor({ onBack }) {
    this.onBack = onBack;
    this.cast = C.normalize(null);
    this.images = new Map(); // src → decoding promise (a few, for redraws)
    this.thumbs = new Map(); // frame key (+ captions) → small canvas
    this.scenes = [];
    this.byKey = new Map();
    this.bindUI();
  }

  // ---------------------------------------------------------------- opening
  /** Open collage `id`; `lib` and `projects` are the home screen's. */
  async open(id, lib, projects) {
    await this.flush();
    this.store = normalize(await api.getCollages());
    const c = this.store.items[id];
    if (!c) throw new Error('This collage no longer exists.');
    this.loaded = false;
    this.missing = [];
    this.id = id;
    this.c = structuredClone(c);
    this.folderName = lib.folders[c.folder]?.name || 'Folder';
    this.sel = new Map(this.c.frames.map(x => [keyOf(x.p, x.f), x]));
    this.ccOff = new Set(this.c.frames.filter(x => !x.cc).map(x => keyOf(x.p, x.f)));
    this.anchor = null;
    this.thumbDirty = !this.c.thumb && this.c.frames.length > 0;
    this.scenes = [];
    this.byKey = new Map();
    this.thumbs.clear();
    this.images.clear();
    this.tab = 'pick';

    $('#home').hidden = true;
    $('#collage').hidden = false;
    this.showSaveState('');
    this.renderTitle();
    this.showTab();
    const grid = $('#clGrid');

    try { this.cast = C.normalize(await api.getCharacters()); } catch { /* no filtering by character then */ }
    // the folder's projects, plus any that frames of this collage come from but have since moved out
    const list = L.projectsIn(lib, c.folder, projects);
    for (const x of this.c.frames) {
      if (!list.some(p => p.id === x.p)) { const p = projects.find(q => q.id === x.p); if (p) list.push(p); }
    }
    const seq = this.openSeq = (this.openSeq || 0) + 1;
    for (let k = 0; k < list.length; k++) {
      const p = list[k];
      grid.replaceChildren(el('p', { class: 'muted', textContent: `Reading scene ${k + 1} of ${list.length}…` }));
      if (!p.saves.length) continue;
      try {
        const [save, rec] = await Promise.all([api.getSave(p.id, p.saves[0].id), api.getScreentime(p.id).catch(() => ({}))]);
        if (seq !== this.openSeq) return;
        this.addScene(p, save.doc, rec?.frames || {});
      } catch (e) {
        toast(`Could not read "${p.name}": ${e.message}`, true);
      }
    }
    if (seq !== this.openSeq) return;
    this.missing = this.c.frames.filter(x => !this.byKey.has(keyOf(x.p, x.f)));
    this.loaded = true;
    this.tab = this.items().length ? 'collage' : 'pick';
    this.showTab();
    if (!list.length) grid.replaceChildren(el('p', { class: 'muted', textContent: 'This folder has no projects to take frames from.' }));
  }

  addScene(p, doc, marks) {
    const scene = { p, doc, frames: [], index: this.scenes.length };
    (doc.frames || []).forEach((f, i) => {
      const cast = Object.keys(marks[f.id]?.cast || {}).filter(id => this.cast.chars[id]);
      const F = { key: keyOf(p.id, f.id), scene, f, i, cast, caps: S.dialogueLines(doc, f).length > 0 };
      scene.frames.push(F);
      this.byKey.set(F.key, F);
    });
    this.scenes.push(scene);
  }

  async back() {
    this.openSeq = (this.openSeq || 0) + 1; // stop a load in progress
    if (this.thumbDirty && this.loaded) {
      try { this.setThumb(await this.drawCollage(THUMB_W)); } catch { /* keep the old one */ }
    }
    await this.flush();
    this.observer?.disconnect();
    this.scenes = [];
    this.byKey = new Map();
    this.thumbs.clear();
    this.images.clear();
    $('#collage').hidden = true;
    await this.onBack();
  }

  // ---------------------------------------------------------------- saving
  /** The selected frames that are here, in story order: scene by scene, frame by frame. */
  items() {
    const out = [];
    for (const s of this.scenes) for (const F of s.frames) if (this.sel.has(F.key)) out.push(F);
    return out;
  }

  record() {
    const frames = this.items().map(F => ({ p: F.scene.p.id, f: F.f.id, cc: !this.ccOff.has(F.key), big: !!this.sel.get(F.key).big }));
    // frames whose project couldn't be read this time stay in, in case it's back later
    for (const x of this.missing || []) if (this.sel.has(keyOf(x.p, x.f))) frames.push(this.sel.get(keyOf(x.p, x.f)));
    return { ...this.c, frames, updated: Date.now() };
  }

  /** Something changed: save soon. `look`: it changes how the collage looks (redo the thumbnail). */
  changed(look = true) {
    if (look) this.thumbDirty = true;
    this.pending = true;
    this.showSaveState('unsaved');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 600);
  }

  async flush() {
    clearTimeout(this.saveTimer);
    if (!this.pending || !this.id || !this.loaded) return;
    this.pending = false;
    this.showSaveState('saving');
    try {
      this.c = this.record();
      this.store = { ...this.store, items: { ...this.store.items, [this.id]: this.c } };
      await api.setCollages(this.store);
      if (!this.pending) this.showSaveState('saved');
    } catch (e) {
      this.pending = true;
      this.showSaveState('unsaved');
      toast('Could not save the collage: ' + e.message, true);
    }
  }

  showSaveState(state) {
    const s = $('#clSaveState');
    s.textContent = { saving: 'Saving…', saved: 'Saved', unsaved: 'Unsaved' }[state] || '';
    s.className = 'save-state ' + state;
    clearTimeout(this.saveStateTimer);
    if (state === 'saved') this.saveStateTimer = setTimeout(() => { if (!this.pending) s.textContent = ''; }, 2000);
  }

  setThumb(canvas) {
    const w = Math.min(THUMB_W, canvas.width), h = Math.max(1, Math.round(canvas.height * w / canvas.width));
    const t = makeCanvas(w, h);
    t.getContext('2d').drawImage(canvas, 0, 0, w, h);
    this.c.thumb = this.items().length ? t.toDataURL('image/jpeg', 0.8) : '';
    this.thumbDirty = false;
    this.pending = true;
  }

  async rename() {
    const name = await promptModal('Rename collage', 'Collage name', this.c.name);
    if (!name) return;
    this.c.name = name.slice(0, 120);
    this.renderTitle();
    this.changed(false);
  }

  // ---------------------------------------------------------------- drawing
  image(src) {
    if (!this.images.has(src)) {
      if (this.images.size > 80) this.images.delete(this.images.keys().next().value);
      this.images.set(src, loadImage(src));
    }
    return this.images.get(src);
  }

  /** Draw one frame onto `canvas` (any size with the frame's shape). */
  drawFrame(canvas, F, captions) {
    return drawSavedFrame(canvas, F.scene.doc, F.f, src => this.image(src), { captions });
  }

  layout() {
    const items = this.items();
    const big = items.flatMap((F, i) => (this.sel.get(F.key).big ? [i] : []));
    const aspects = items.map(F => F.scene.doc.width / F.scene.doc.height);
    const key = JSON.stringify([aspects, big, this.c.shape, this.c.gap, this.c.seed]);
    if (this.layoutKey !== key) {
      this.layoutKey = key;
      this.lay = layout(aspects, { shape: this.c.shape, gap: this.c.gap, big, seed: this.c.seed });
    }
    return { items, L: this.lay };
  }

  /** Pixel size of the collage drawn `width` wide (smaller if it would be too big a picture). */
  sizeFor(width) {
    const { L } = this.layout();
    let s = width / L.W;
    if (L.W * s * L.H * s > MAX_AREA) s = Math.sqrt(MAX_AREA / (L.W * L.H));
    return { s, w: Math.max(1, Math.round(L.W * s)), h: Math.max(1, Math.round(L.H * s)) };
  }

  /** The whole collage on a new canvas, `width` pixels wide. */
  async drawCollage(width) {
    const { items, L } = this.layout();
    const { s, w, h } = this.sizeFor(width);
    const cv = makeCanvas(w, h), g = cv.getContext('2d');
    g.fillStyle = this.c.bg;
    g.fillRect(0, 0, w, h);
    const radius = this.c.round && this.c.gap ? Math.min(14, this.c.gap * 0.9) * s : 0;
    for (let k = 0; k < items.length; k++) {
      const F = items[k], r = L.rects[k];
      const tile = makeCanvas(Math.max(1, Math.round(r.w * s)), Math.max(1, Math.round(r.h * s)));
      await this.drawFrame(tile, F, !this.ccOff.has(F.key));
      g.save();
      if (radius && g.roundRect) { g.beginPath(); g.roundRect(r.x * s, r.y * s, r.w * s, r.h * s, radius); g.clip(); }
      g.imageSmoothingQuality = 'high';
      g.drawImage(tile, r.x * s, r.y * s, r.w * s, r.h * s);
      g.restore();
    }
    return cv;
  }

  // ---------------------------------------------------------------- top bar and tabs
  renderTitle() {
    $('#clTitle').textContent = this.c.name;
    $('#clSub').textContent = '· 📁 ' + this.folderName;
  }

  renderCount() {
    const n = this.items().length;
    $('#clCount').textContent = `${plural(n, 'frame')} selected`;
  }

  showTab() {
    const pick = this.tab === 'pick';
    $('#clPickPane').hidden = !pick;
    $('#clPickSide').hidden = !pick;
    $('#clCollagePane').hidden = pick;
    $('#clCollageSide').hidden = pick;
    for (const b of $('#clTabs').children) b.classList.toggle('active', b.dataset.tab === this.tab);
    if (!this.loaded) return;
    this.renderCount();
    if (pick) this.renderPick(); else this.renderCollage();
  }

  go(tab) {
    if (this.tab === tab) return;
    this.tab = tab;
    this.showTab();
  }

  // ---------------------------------------------------------------- picking frames
  /** Characters marked anywhere in these scenes, in the character list's order. */
  charsHere() {
    const counts = new Map();
    for (const s of this.scenes) for (const F of s.frames) for (const id of F.cast) counts.set(id, (counts.get(id) || 0) + 1);
    const order = L.flatten(L.buildTree(this.cast, C.asItems(this.cast), 'order')).filter(r => r.node.kind === 'project').map(r => r.node.id);
    return order.filter(id => counts.has(id)).map(id => ({ id, c: this.cast.chars[id], n: counts.get(id) }));
  }

  /** The frames to show in the grid. */
  shown() {
    const fl = this.c.filter;
    const all = this.scenes.flatMap(s => s.frames);
    if (fl.show === 'sel') return all.filter(F => this.sel.has(F.key));
    const hide = new Set(fl.hide);
    const chars = fl.chars.filter(id => this.cast.chars[id]);
    return all.filter(F => !hide.has(F.scene.p.id)
      && (!chars.length || (fl.match === 'all' ? chars.every(id => F.cast.includes(id)) : chars.some(id => F.cast.includes(id)))));
  }

  renderPick() {
    if (!this.scenes.length) return;
    this.renderFilters();
    this.renderGrid();
  }

  renderFilters() {
    const fl = this.c.filter, hide = new Set(fl.hide);
    const selIn = s => s.frames.filter(F => this.sel.has(F.key)).length;
    $('#clScenes').replaceChildren(...this.scenes.map(s => {
      const n = selIn(s);
      const box = el('input', { type: 'checkbox', checked: !hide.has(s.p.id) });
      box.addEventListener('change', () => this.setFilter(f => {
        f.hide = box.checked ? f.hide.filter(id => id !== s.p.id) : [...f.hide, s.p.id];
        f.show = 'all';
      }));
      return el('li', {}, el('label', { title: s.p.name }, box,
        el('span', { class: 'name', textContent: s.p.name }),
        el('span', { class: 'num', title: 'Selected / frames', textContent: n ? `${n} / ${s.frames.length}` : String(s.frames.length) })));
    }));
    const chars = this.charsHere(), on = new Set(fl.chars);
    $('#clChars').replaceChildren(...chars.map(({ id, c, n }) => {
      const box = el('input', { type: 'checkbox', checked: on.has(id) });
      box.addEventListener('change', () => this.setFilter(f => {
        f.chars = box.checked ? [...f.chars, id] : f.chars.filter(x => x !== id);
        f.show = 'all';
      }));
      return el('li', {}, el('label', { title: c.name }, box, el('span', { class: 'dot', style: `--c:${c.color}` }),
        el('span', { class: 'name', textContent: c.name }), el('span', { class: 'num', title: 'Frames they are in', textContent: String(n) })));
    }));
    $('#clCharsEmpty').hidden = chars.length > 0;
    $('#clMatch').hidden = chars.length < 2;
    for (const b of $('#clMatch').children) b.classList.toggle('active', b.dataset.match === fl.match);
    for (const b of $('#clShow').children) b.classList.toggle('active', b.dataset.show === fl.show);
    $('#clCharsNone').disabled = !fl.chars.length;
  }

  setFilter(fn) {
    fn(this.c.filter);
    this.changed(false);
    this.renderPick();
  }

  thumbSize(doc) {
    let w = 240, h = Math.round(240 * doc.height / doc.width);
    if (h > 170) { h = 170; w = Math.round(170 * doc.width / doc.height); }
    return [Math.max(1, w), Math.max(1, h)];
  }

  renderGrid() {
    const grid = $('#clGrid');
    const keep = $('#clPickPane').scrollTop;
    this.observer?.disconnect();
    const shown = this.shown();
    this.shownList = shown;
    $('#clShown').textContent = plural(shown.length, 'frame') + ' shown';
    let chain = Promise.resolve();
    this.observer = new IntersectionObserver(entries => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        this.observer.unobserve(en.target);
        const F = this.byKey.get(en.target.dataset.key);
        if (F) chain = chain.then(() => this.paintThumb(en.target, F)).catch(() => {});
      }
    }, { rootMargin: '400px' });
    const groups = [];
    let cur = null;
    for (const F of shown) {
      if (F.scene !== cur?.scene) groups.push(cur = { scene: F.scene, frames: [] });
      cur.frames.push(F);
    }
    if (!groups.length) {
      const fl = this.c.filter;
      grid.replaceChildren(el('p', { class: 'muted', textContent: fl.show === 'sel' ? 'No frames selected yet. Switch to Matching frames and click the ones you want.'
        : fl.hide.length >= this.scenes.length ? 'Every scene is unticked. Tick some scenes on the right.' : 'No frames match. Untick some characters, or choose Any of them.' }));
      return;
    }
    grid.replaceChildren(...groups.map(g => el('section', {},
      el('div', { class: 'cl-scene-head' }, el('h3', { textContent: g.scene.p.name }), el('span', { class: 'muted small', textContent: plural(g.frames.length, 'frame') })),
      el('div', { class: 'cl-cards' }, ...g.frames.map(F => this.card(F))))));
    $('#clPickPane').scrollTop = keep;
  }

  card(F) {
    const [w, h] = this.thumbSize(F.scene.doc);
    const cc = F.caps ? el('button', { class: 'cl-cc', textContent: 'CC' }) : '';
    const dots = el('span', { class: 'st-dots' }, ...F.cast.map(id => {
      const c = this.cast.chars[id];
      return el('span', { class: 'st-dot', style: `--c:${c.color}`, title: c.name });
    }));
    const card = el('div', { class: 'cl-card', dataset: { key: F.key } },
      el('canvas', { width: w, height: h }),
      el('span', { class: 'cl-tick' }),
      el('div', { class: 'fmeta' }, el('b', { textContent: '#' + (F.i + 1) }), dots, cc));
    if (cc) cc.addEventListener('click', e => { e.stopPropagation(); this.toggleCc([F], this.ccOff.has(F.key)); });
    card.addEventListener('click', e => this.clickCard(F, e.shiftKey));
    this.updateCard(F, card);
    this.observer.observe(card);
    return card;
  }

  updateCard(F, card = $(`#clGrid .cl-card[data-key="${CSS.escape(F.key)}"]`)) {
    if (!card) return;
    const on = this.sel.has(F.key);
    card.classList.toggle('sel', on);
    card.querySelector('.cl-tick').textContent = on ? '✓' : '';
    card.title = `${F.scene.p.name}, frame ${F.i + 1}. Click to ${on ? 'take it out of' : 'add it to'} the collage.`;
    const cc = card.querySelector('.cl-cc');
    if (cc) {
      const show = !this.ccOff.has(F.key);
      cc.classList.toggle('on', show);
      cc.title = show ? 'Captions shown. Click to hide them in the collage.' : 'Captions hidden. Click to show them in the collage.';
    }
  }

  async paintThumb(card, F) {
    const captions = !this.ccOff.has(F.key);
    const key = F.key + (captions ? '' : '|no-cc');
    const canvas = card.querySelector('canvas');
    let t = this.thumbs.get(key);
    if (!t) {
      t = makeCanvas(canvas.width, canvas.height);
      await this.drawFrame(t, F, captions);
      if (this.thumbs.size > 400) this.thumbs.delete(this.thumbs.keys().next().value);
      this.thumbs.set(key, t);
    }
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.drawImage(t, 0, 0, canvas.width, canvas.height);
  }

  clickCard(F, shift) {
    const list = this.shownList || [];
    let targets = [F];
    if (shift && this.anchor) {
      const a = list.findIndex(x => x.key === this.anchor), b = list.indexOf(F);
      if (a >= 0 && b >= 0) targets = list.slice(Math.min(a, b), Math.max(a, b) + 1);
    }
    this.setSelected(targets, !this.sel.has(F.key));
    this.anchor = F.key;
  }

  setSelected(frames, on) {
    let n = 0;
    for (const F of frames) {
      if (on === this.sel.has(F.key)) continue;
      if (on) this.sel.set(F.key, { p: F.scene.p.id, f: F.f.id, cc: true, big: false }); else this.sel.delete(F.key);
      n++;
      this.updateCard(F);
    }
    if (!n) return;
    this.changed();
    this.renderCount();
    if (this.tab === 'pick') this.renderFilters();
  }

  toggleCc(frames, show) {
    for (const F of frames) {
      if (!F.caps || show === !this.ccOff.has(F.key)) continue;
      if (show) this.ccOff.delete(F.key); else this.ccOff.add(F.key);
      if (this.sel.has(F.key)) this.changed();
      const card = $(`#clGrid .cl-card[data-key="${CSS.escape(F.key)}"]`);
      if (card) { this.updateCard(F, card); this.paintThumb(card, F).catch(() => {}); }
    }
  }

  // ---------------------------------------------------------------- the collage
  renderCollage() {
    const c = this.c;
    $('#clShape').value = c.shape;
    $('#clGap').value = String(c.gap);
    $('#clRound').checked = c.round;
    $('#clRound').disabled = !c.gap;
    $('#clSize').value = String(c.size);
    $('#clBg').value = c.bg;
    for (const b of $('#clSwatches').querySelectorAll('button')) b.classList.toggle('on', b.dataset.bg === c.bg);
    const n = this.items().length;
    $('#clEmpty').hidden = n > 0;
    $('#clPreviewWrap').hidden = !n;
    for (const id of ['clCopy', 'clSaveImg', 'clShare', 'clShuffle']) $('#' + id).disabled = !n;
    this.renderInfo();
    if (n) this.renderPreview();
  }

  renderInfo() {
    const n = this.items().length;
    if (!n) { $('#clInfo').textContent = this.missing?.length ? `${plural(this.missing.length, 'frame')} of this collage ${this.missing.length === 1 ? 'is' : 'are'} no longer in ${this.missing.length === 1 ? 'its project' : 'their projects'}.` : ''; return; }
    const { L } = this.layout(), { w, h } = this.sizeFor(this.c.size);
    const parts = [plural(n, 'frame'), `${w} × ${h} px image`];
    if (L.count > 1) parts.push(`layout ${L.index + 1} of ${L.count}`);
    if (w < this.c.size) parts.push('made smaller so phones can handle it');
    if (this.missing?.length) parts.push(`${plural(this.missing.length, 'frame')} no longer found, left out`);
    $('#clInfo').textContent = parts.join(' · ');
  }

  /** CSS size that fits the stage, and the canvas resolution to draw it at. */
  fitPreview() {
    const { L } = this.layout();
    const stage = $('#clStage');
    const sw = Math.max(200, stage.clientWidth - 4);
    // on a phone the page scrolls, so only the width counts
    const sh = NARROW.matches ? Infinity : stage.clientHeight - 4;
    const cssW = Math.floor(sh > 160 ? Math.min(sw, sh * L.W / L.H) : sw);
    return { cssW, cssH: Math.round(cssW * L.H / L.W), px: clamp(Math.round(cssW * (window.devicePixelRatio || 1)), 400, 2400) };
  }

  /** Size the preview on the page (without redrawing it). */
  sizePreview({ cssW, cssH }) {
    const s = $('#clPreview').style;
    if (s.width !== cssW + 'px') s.width = cssW + 'px';
    if (s.height !== cssH + 'px') s.height = cssH + 'px';
  }

  async renderPreview() {
    const seq = this.previewSeq = (this.previewSeq || 0) + 1;
    const fit = this.fitPreview(), { px } = fit;
    const canvas = $('#clPreview'), wrap = $('#clPreviewWrap');
    this.sizePreview(fit);
    this.renderOverlay();
    wrap.classList.add('busy');
    const drawn = await this.drawCollage(px);
    if (seq !== this.previewSeq || this.tab !== 'collage') return;
    wrap.classList.remove('busy');
    canvas.width = drawn.width;
    canvas.height = drawn.height;
    canvas.getContext('2d').drawImage(drawn, 0, 0);
    this.previewPx = px;
    if (this.thumbDirty) { this.setThumb(drawn); this.changed(false); }
  }

  renderOverlay() {
    const { items, L } = this.layout();
    const pct = v => (v * 100).toFixed(4) + '%';
    $('#clOverlay').replaceChildren(...items.map((F, k) => {
      const r = L.rects[k], x = this.sel.get(F.key);
      const show = !this.ccOff.has(F.key);
      const tools = el('div', { class: 'tools' },
        el('button', { class: 'star' + (x.big ? ' on' : ''), textContent: '★', title: x.big ? 'Back to its normal size' : 'Make it bigger',
          onclick: () => { x.big = !x.big; this.changed(); this.renderCollage(); } }),
        F.caps ? el('button', { class: 'cc' + (show ? ' on' : ''), textContent: 'CC', title: show ? 'Hide its captions' : 'Show its captions',
          onclick: () => { this.toggleCc([F], !show); this.renderCollage(); } }) : '',
        el('button', { class: 'x', textContent: '✕', title: 'Take it out of the collage',
          onclick: () => { this.setSelected([F], false); this.renderCollage(); } }));
      return el('div', { class: 'cl-tile' + (x.big ? ' big' : ''), title: `${F.scene.p.name}, frame ${F.i + 1}`,
        style: `left:${pct(r.x / L.W)};top:${pct(r.y / L.H)};width:${pct(r.w / L.W)};height:${pct(r.h / L.H)}` }, tools);
    }));
  }

  setLook(fn) {
    fn(this.c);
    this.changed();
    this.renderCollage();
  }

  shuffle() {
    const { L } = this.layout();
    if (L.count < 2) { toast('That is the only good layout for these frames. Try another shape, or make a frame bigger with ★.'); return; }
    this.setLook(c => { c.seed = (L.index + 1) % L.count; });
  }

  // ---------------------------------------------------------------- copy, save, share
  fileName() {
    return (this.c.name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() || 'Collage') + '.png';
  }

  async pngBlob() {
    const cv = await this.drawCollage(this.c.size);
    return new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('the image is too big for this browser'))), 'image/png'));
  }

  async copyImage() {
    if (!this.items().length) return;
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') { toast('This browser can\'t copy images. Use Save image instead.', true); return; }
    toast('Making the image…');
    try {
      // hand over the promise straight away: Safari only allows the copy during the click
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': this.pngBlob() })]);
      toast('Copied. Paste it anywhere with Ctrl+V.');
    } catch (e) {
      toast(`Could not copy the image (${e.message}). Use Save image instead.`, true);
    }
  }

  async saveImage() {
    if (!this.items().length) return;
    toast('Making the image…');
    const blob = await this.pngBlob();
    const a = el('a', { href: URL.createObjectURL(blob), download: this.fileName() });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast('Saved ' + this.fileName());
  }

  async share() {
    if (!this.items().length) return;
    toast('Making the image…');
    const file = new File([await this.pngBlob()], this.fileName(), { type: 'image/png' });
    $('#toast').hidden = true;
    try { await navigator.share({ files: [file], title: this.c.name }); } catch (e) { if (e.name !== 'AbortError') toast('Could not share: ' + e.message, true); }
  }

  help() {
    const row = (k, t) => el('tr', {}, el('td', {}, ...k.split(' / ').flatMap((x, i) => [i ? ' / ' : '', el('kbd', { textContent: x })])), el('td', { textContent: t }));
    sheet({
      title: 'Collages',
      body: [
        el('p', { textContent: 'Pick frames from the projects in this folder: tick scenes and characters on the right to narrow them down, click frames to put them in the collage, and press CC to show or hide a frame\'s captions. The Collage tab lays them out together, every frame whole, in story order.' }),
        el('p', { textContent: 'Shuffle tries other good arrangements; ★ on a frame makes it bigger. Copy image puts the picture on the clipboard, ready to paste into a chat or document.' }),
        el('p', { class: 'muted small', textContent: 'Collages are saved with the folder and follow later edits to the drawings (from each project\'s latest save). Characters come from Screentime: mark who is in each frame there.' }),
        el('table', { class: 'shortcuts' }, el('tbody', {},
          row('Shift+click', 'Select or deselect a run of frames'),
          row('Ctrl+A', 'Select every frame shown'),
          row('S', 'Shuffle the layout'),
          row('Ctrl+C', 'Copy the collage as an image'),
          row('Ctrl+S', 'Save the collage as a PNG'))),
      ],
    });
  }

  // ---------------------------------------------------------------- events
  bindUI() {
    const run = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
    $('#clBack').addEventListener('click', run(() => this.back()));
    $('#clRename').addEventListener('click', run(() => this.rename()));
    $('#clHelp').addEventListener('click', () => this.help());
    $('#clTabs').addEventListener('click', e => { const t = e.target.closest('button')?.dataset.tab; if (t) this.go(t); });
    $('#clToCollage').addEventListener('click', () => this.go('collage'));
    $('#clGoPick').addEventListener('click', () => this.go('pick'));
    $('#clShow').addEventListener('click', e => { const v = e.target.closest('button')?.dataset.show; if (v) this.setFilter(f => { f.show = v; }); });
    $('#clMatch').addEventListener('click', e => { const v = e.target.closest('button')?.dataset.match; if (v) this.setFilter(f => { f.match = v; }); });
    $('#clScenesAll').addEventListener('click', () => this.setFilter(f => { f.hide = []; f.show = 'all'; }));
    $('#clScenesNone').addEventListener('click', () => this.setFilter(f => { f.hide = this.scenes.map(s => s.p.id); f.show = 'all'; }));
    $('#clCharsNone').addEventListener('click', () => this.setFilter(f => { f.chars = []; }));
    $('#clSelAll').addEventListener('click', () => this.setSelected(this.shown(), true));
    $('#clSelNone').addEventListener('click', () => this.setSelected(this.shown(), false));
    $('#clCcOn').addEventListener('click', () => this.toggleCc(this.shown(), true));
    $('#clCcOff').addEventListener('click', () => this.toggleCc(this.shown(), false));

    $('#clShuffle').addEventListener('click', () => this.shuffle());
    $('#clShape').addEventListener('change', e => this.setLook(c => { c.shape = e.target.value; c.seed = 0; }));
    $('#clGap').addEventListener('change', e => this.setLook(c => { c.gap = +e.target.value; }));
    $('#clRound').addEventListener('change', e => this.setLook(c => { c.round = e.target.checked; }));
    $('#clSize').addEventListener('change', e => { this.c.size = +e.target.value; this.changed(false); this.renderInfo(); });
    $('#clSwatches').addEventListener('click', e => { const bg = e.target.closest('button')?.dataset.bg; if (bg) this.setLook(c => { c.bg = bg; }); });
    let bgRaf = 0;
    $('#clBg').addEventListener('input', e => {
      const v = e.target.value.toLowerCase();
      cancelAnimationFrame(bgRaf);
      bgRaf = requestAnimationFrame(() => { if (HEX.test(v)) this.setLook(c => { c.bg = v; }); });
    });
    $('#clCopy').addEventListener('click', run(() => this.copyImage()));
    $('#clSaveImg').addEventListener('click', run(() => this.saveImage()));
    $('#clShare').addEventListener('click', run(() => this.share()));
    try {
      $('#clShare').hidden = !(navigator.share && navigator.canShare?.({ files: [new File(['x'], 'x.png', { type: 'image/png' })] }));
    } catch { /* no file sharing */ }

    // redraw the preview at the new size when the window changes
    let resizeTimer = 0;
    new ResizeObserver(() => {
      if ($('#collage').hidden || this.tab !== 'collage' || !this.loaded || !this.items().length) return;
      const fit = this.fitPreview();
      this.sizePreview(fit);
      clearTimeout(resizeTimer);
      if (fit.px > (this.previewPx || 0) * 1.2) resizeTimer = setTimeout(() => this.renderPreview(), 200);
    }).observe($('#clStage'));

    window.addEventListener('keydown', e => {
      if ($('#collage').hidden || isModalOpen()) return;
      if (e.target.matches?.('input[type=text], input[type=number], textarea, select')) return;
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (this.tab === 'pick' && mod && k === 'a') { e.preventDefault(); this.setSelected(this.shown(), true); return; }
      if (this.tab !== 'collage') return;
      if (mod && k === 'c' && !String(window.getSelection?.() || '')) { e.preventDefault(); run(() => this.copyImage())(); } else if (mod && k === 's') { e.preventDefault(); run(() => this.saveImage())(); } else if (!mod && !e.altKey && k === 's') this.shuffle();
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.flush(); });
    window.addEventListener('pagehide', () => this.flush());
  }
}
