// The character list used by Screentime. One list for every project, stored apart from them:
//   { version: 1,
//     chars:   { <charId>: { name, color, created } },
//     folders: { <folderId>: { name, created } },
//     order:   { root: [ref, …], <folderId>: [ref, …] } }
// Folders and order work exactly like the home screen's (library.js), with 'p:<charId>' refs
// standing for characters. Every function returns a new list and leaves the old one alone.
import * as L from './library.js';

/** Default colors, in order (the validated categorical set, dark-surface steps). */
export const COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[\w-]{1,40}$/;

/** As projects, for the library functions (name, created time). */
export const asItems = cast => Object.entries(cast.chars).map(([id, c]) => ({ id, name: c.name, updated: c.created || 0, saves: [] }));
const withChars = (lib, chars) => (lib ? { ...lib, chars } : null);

/** Make a stored list consistent (drops anything broken, places unplaced characters). */
export function normalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const chars = {};
  for (const [id, c] of Object.entries(src.chars || {})) {
    if (!ID.test(id) || !c || typeof c.name !== 'string') continue;
    chars[id] = { name: c.name.slice(0, 80), color: HEX.test(c.color) ? c.color : COLORS[0], created: +c.created || 0 };
  }
  const { lib } = L.normalize(src, asItems({ chars }));
  return withChars(lib, chars);
}

export function add(cast, name, folder = L.ROOT) {
  const id = newId();
  const chars = { ...cast.chars, [id]: { name: String(name).slice(0, 80), color: COLORS[Object.keys(cast.chars).length % COLORS.length], created: Date.now() } };
  return { cast: withChars(L.move(cast, L.pref(id), cast.folders[folder] ? folder : L.ROOT), chars), id };
}

export function update(cast, id, props) {
  if (!cast.chars[id]) return cast;
  return { ...cast, chars: { ...cast.chars, [id]: { ...cast.chars[id], ...props } } };
}

export function remove(cast, id) {
  const chars = { ...cast.chars };
  delete chars[id];
  const ref = L.pref(id);
  return { ...cast, chars, order: Object.fromEntries(Object.entries(cast.order).map(([k, v]) => [k, v.filter(r => r !== ref)])) };
}

export const move = (cast, ref, target, index) => withChars(L.move(cast, ref, target, index), cast.chars);

export function addFolder(cast, name, parent = L.ROOT) {
  const { lib, id } = L.addFolder(cast, name, parent, Infinity);
  return { cast: withChars(lib, cast.chars), id };
}
export const renameFolder = (cast, id, name) => withChars(L.renameFolder(cast, id, name), cast.chars);
export const deleteFolder = (cast, id) => withChars(L.deleteFolder(cast, id), cast.chars);

/** Every character id inside a folder (and its folders). */
export function idsIn(cast, folder) {
  const out = [];
  for (const r of cast.order[folder] || []) {
    const { kind, id } = L.parseRef(r);
    if (kind === 'folder') out.push(...idsIn(cast, id)); else out.push(id);
  }
  return out;
}

/**
 * Add characters from an imported project ({ id: { name, color } }) that this list doesn't have
 * yet, keeping their ids so the project's markings still point at them. Returns null if none are new.
 */
export function merge(cast, incoming) {
  let out = cast, added = 0;
  for (const [id, c] of Object.entries(incoming || {})) {
    if (out.chars[id] || !ID.test(id) || typeof c?.name !== 'string') continue;
    const chars = { ...out.chars, [id]: { name: c.name.slice(0, 80), color: HEX.test(c.color) ? c.color : COLORS[0], created: Date.now() } };
    out = withChars(L.move(out, L.pref(id), L.ROOT), chars);
    added++;
  }
  return added ? out : null;
}
