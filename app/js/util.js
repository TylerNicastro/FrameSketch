export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const uid = () =>
  Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) e.append(c);
  return e;
}

/**
 * Pair a range slider with a number box so a value can be typed. The box accepts anything in its
 * own min / max, which may go past the slider's ends (the slider then just sits at its end).
 * `set(v)` is called with the new value from either control; `onCommit()` when an edit ends.
 * Returns `show(v)` to display a value in both without calling `set`.
 */
export function linkSlider(range, num, set, onCommit) {
  const lo = () => (num.min === '' ? -Infinity : +num.min);
  const hi = () => (num.max === '' ? Infinity : +num.max);
  let cur = +range.value;
  const show = v => {
    cur = v;
    range.value = v;
    if (document.activeElement !== num) num.value = v;
  };
  range.addEventListener('input', () => { cur = +range.value; num.value = cur; set(cur); });
  num.addEventListener('input', () => {
    if (num.value === '' || !Number.isFinite(+num.value)) return; // half-typed; wait
    cur = clamp(+num.value, lo(), hi());
    range.value = cur;
    set(cur);
  });
  num.addEventListener('change', () => { num.value = cur; onCommit?.(); });
  num.addEventListener('blur', () => (num.value = cur));
  num.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); num.blur(); } });
  if (onCommit) range.addEventListener('change', () => onCommit());
  show(cur);
  return show;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function timeAgo(ms) {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleString();
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function hexToRgba(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) : 255;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}

export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

export function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

// ---------------- toast ----------------
let toastTimer;
export function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 4500 : 2200);
}

// ---------------- modal ----------------
/**
 * Show a modal. `fields` is a list of {name, label, type, value, min, max, options}.
 * Resolves with an object of field values, true (no fields), or null if cancelled.
 */
export function modal({ title, message = '', fields = [], okText = 'OK', danger = false }) {
  const back = $('#modal');
  const form = $('#modalForm');
  const body = $('#modalBody');
  $('#modalTitle').textContent = title;
  body.innerHTML = '';
  if (message) body.append(el('p', { textContent: message }));
  const grid = fields.length > 2 && fields.every(f => f.half) ? el('div', { class: 'grid2' }) : body;
  if (grid !== body) body.append(grid);
  for (const f of fields) {
    let input;
    if (f.type === 'select') {
      input = el('select', { name: f.name }, f.options.map(o => el('option', { value: o.value, textContent: o.label, selected: o.value === f.value })));
    } else {
      input = el('input', { name: f.name, type: f.type || 'text', value: f.value ?? '' });
      if (f.min != null) input.min = f.min;
      if (f.max != null) input.max = f.max;
      if (f.step != null) input.step = f.step;
      if (f.required) input.required = true;
    }
    grid.append(el('label', {}, f.label, input));
  }
  const ok = $('#modalOk');
  ok.textContent = okText;
  ok.className = danger ? 'danger primary' : 'primary';
  back.hidden = false;
  const first = body.querySelector('input, select');
  setTimeout(() => (first ? (first.focus(), first.select?.()) : ok.focus()), 0);

  return new Promise(resolve => {
    const done = val => {
      back.hidden = true;
      form.onsubmit = null;
      $('#modalCancel').onclick = null;
      back.onkeydown = null;
      resolve(val);
    };
    form.onsubmit = e => {
      e.preventDefault();
      if (!fields.length) return done(true);
      const out = {};
      for (const f of fields) {
        const v = form.elements[f.name].value;
        out[f.name] = f.type === 'number' ? Number(v) : v;
      }
      done(out);
    };
    $('#modalCancel').onclick = () => done(null);
    back.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
  });
}

/**
 * A dialog with any content and a row of buttons. Resolves with the clicked button's `value`
 * (null when cancelled). A button with `keepOpen` calls its `onClick` without closing. `sticky`: a click
 * beside the dialog doesn't close it. `onOpen(close)` gets a function that closes it from outside.
 */
export function sheet({ title, body = [], buttons = [], sticky = false, onOpen = null }) {
  return new Promise(resolve => {
    const back = el('div', { class: 'modal-back sheet-back' });
    const close = v => { back.remove(); document.removeEventListener('keydown', esc, true); resolve(v); };
    const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    const row = el('div', { class: 'btn-row end' },
      el('button', { type: 'button', textContent: 'Cancel', onclick: () => close(null) }),
      ...buttons.map(b => el('button', {
        type: 'button', class: b.primary ? 'primary' : b.danger ? 'danger' : '', textContent: b.label, title: b.title || '',
        onclick: async () => { if (b.onClick) { const r = await b.onClick(); if (b.keepOpen || r === false) return; } close(b.value ?? b.label); },
      })));
    back.append(el('div', { class: 'modal' }, el('h3', { textContent: title }), ...body, row));
    back.addEventListener('click', e => { if (e.target === back && !sticky) close(null); });
    document.addEventListener('keydown', esc, true);
    document.body.append(back);
    onOpen?.(close);
    setTimeout(() => (back.querySelector('textarea, input') || row.lastChild).focus(), 0);
  });
}

export const confirmModal = (title, message, okText = 'Delete') =>
  modal({ title, message, okText, danger: true });

export async function promptModal(title, label, value = '') {
  const r = await modal({ title, fields: [{ name: 'v', label, value, required: true }] });
  return r ? r.v.trim() || null : null;
}

export const isModalOpen = () => !$('#modal').hidden || !!document.querySelector('.sheet-back');
