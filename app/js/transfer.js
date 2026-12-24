// Moving projects between devices.
// A project (every save, drawings and audio included) is packed into one gzip-compressed JSON
// file, "<name>.fsk". It can be shared (phone share sheet: AirDrop, Messages, Drive, Discord…),
// downloaded, or turned into text ("FSK1:" + base64) to paste anywhere. Import accepts all of
// these, plus the older uncompressed .framesketch.json backups.
// A whole folder travels as one .fsk file too: its folder tree on the first line, then one project
// per line (each like a project file), all compressed together.
// The project's Screentime markings travel with it, along with the characters they name.
import * as C from './characters.js';
import { parseRef, pref, addFolder, move } from './library.js';

export const FORMAT = 'framesketch-project';
export const FOLDER_FORMAT = 'framesketch-folder';
const TEXT_PREFIX = 'FSK1:';

const canGzip = () => typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

async function gzip(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}
async function gunzip(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

export function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Collect a project with all its saves (oldest first) from the storage api. */
export async function collectProject(api, p, onProgress) {
  const saves = [];
  const list = [...p.saves].sort((a, b) => (a.updated || 0) - (b.updated || 0));
  for (let i = 0; i < list.length; i++) {
    onProgress?.(i, list.length);
    const s = list[i];
    const full = await api.getSave(p.id, s.id);
    saves.push({ name: s.name, created: s.created, updated: s.updated, doc: full.doc });
  }
  const out = { format: FORMAT, version: 1, exported: Date.now(), name: p.name, width: p.width, height: p.height, background: p.background, saves };
  const st = await api.getScreentime(p.id).catch(() => null);
  if (st?.frames && Object.keys(st.frames).length) {
    out.screentime = st;
    // the characters it names, so the other device can add the ones it doesn't have
    const cast = C.normalize(await api.getCharacters().catch(() => ({})));
    const used = new Set();
    for (const e of Object.values(st.frames)) {
      Object.keys(e?.cast || {}).forEach(id => used.add(id));
      (e?.who || []).forEach(id => id && used.add(id));
    }
    out.characters = Object.fromEntries([...used].filter(id => cast.chars[id]).map(id => [id, { name: cast.chars[id].name, color: cast.chars[id].color }]));
  }
  return out;
}

/** Pack to bytes (gzip when the browser can, plain JSON otherwise). */
export async function pack(data) {
  const json = new TextEncoder().encode(JSON.stringify(data));
  return canGzip() ? gzip(json) : json;
}

/**
 * Pack a folder with all its subfolders and projects (custom order kept) into a Blob.
 * `lib` is the home screen's library and `projects` its project summaries.
 */
export async function packFolder(api, lib, folderId, projects, onProgress) {
  const byId = new Map(projects.map(p => [p.id, p]));
  const list = [];
  const treeOf = id => ({
    name: lib.folders[id].name,
    items: (lib.order[id] || []).map(r => {
      const x = parseRef(r);
      if (x.kind === 'folder') return treeOf(x.id);
      return byId.get(x.id)?.saves.length ? list.push(byId.get(x.id)) - 1 : null; // the project's line
    }).filter(x => x !== null),
  });
  const tree = treeOf(folderId);
  const parts = [JSON.stringify({ format: FOLDER_FORMAT, version: 1, exported: Date.now(), count: list.length, tree })];
  for (let i = 0; i < list.length; i++) {
    onProgress?.(i, list.length);
    // a Blob per project, so the browser can keep big ones out of memory
    parts.push('\n', new Blob([JSON.stringify(await collectProject(api, list[i]))]));
  }
  const all = new Blob(parts);
  return canGzip() ? new Response(all.stream().pipeThrough(new CompressionStream('gzip'))).blob() : all;
}

/** The lines of a folder file, or null if the bytes are something else. */
function readFolder(bytes) {
  const nl = bytes.indexOf(10);
  if (nl < 0 || nl > 4e6) return null;
  const dec = new TextDecoder();
  let head;
  try { head = JSON.parse(dec.decode(bytes.subarray(0, nl))); } catch { return null; }
  if (head?.format !== FOLDER_FORMAT || !head.tree) return null;
  const lines = [];
  for (let from = nl + 1; from < bytes.length;) {
    let to = bytes.indexOf(10, from);
    if (to < 0) to = bytes.length;
    lines.push(bytes.subarray(from, to));
    from = to + 1;
  }
  if (lines.length !== head.count) throw new Error('The folder file is damaged or incomplete.');
  return { ...head, project: i => checkProject(JSON.parse(dec.decode(lines[i]))) };
}

function checkProject(data) {
  if (data?.format !== FORMAT || !Array.isArray(data.saves) || !data.saves.length) throw new Error('That is not a FrameSketch project.');
  return data;
}

/**
 * Store an unpacked folder: its folders go into `parent` of the library `lib`, its projects are
 * created. Returns { lib, id, count, error }: on an error, what was imported so far is kept.
 */
export async function importFolder(api, data, lib, parent, onProgress) {
  let count = 0, error = null, top = null;
  const add = async (node, into, index) => {
    const r = addFolder(lib, node.name || 'Imported folder', into, index);
    lib = r.lib;
    top ??= r.id;
    for (const item of node.items || []) {
      if (typeof item === 'number') {
        onProgress?.(count, data.count);
        const p = await importProject(api, data.project(item));
        lib = move(lib, pref(p.id), r.id) || lib;
        count++;
      } else await add(item, r.id, Infinity);
    }
  };
  try { await add(data.tree, parent, 0); } catch (e) { error = e; }
  return { lib, id: top, count, error };
}

export const toText = bytes => TEXT_PREFIX + bytesToBase64(bytes);

/**
 * Read a project (or a folder: see its `format`) from a File/Blob, bytes or pasted text.
 * Throws a friendly error if it is neither.
 */
export async function unpack(input) {
  let bytes;
  if (typeof input === 'string') {
    const t = input.trim();
    if (t.startsWith('{')) bytes = new TextEncoder().encode(t);
    else {
      const b64 = (t.startsWith(TEXT_PREFIX) ? t.slice(TEXT_PREFIX.length) : t).replace(/\s+/g, '');
      try { bytes = base64ToBytes(b64); } catch { throw new Error('That text is not a FrameSketch project.'); }
    }
  } else if (input instanceof Uint8Array) bytes = input;
  else bytes = new Uint8Array(await input.arrayBuffer());
  // a .txt holding the text form
  if (typeof input !== 'string' && String.fromCharCode(...bytes.subarray(0, 5)) === TEXT_PREFIX) {
    return unpack(new TextDecoder().decode(bytes));
  }

  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (!canGzip()) throw new Error('This browser cannot read compressed projects. Try an up-to-date browser.');
    try { bytes = await gunzip(bytes); } catch { throw new Error('The project file is damaged or incomplete.'); }
  }
  const folder = readFolder(bytes);
  if (folder) return folder;
  let data;
  try { data = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('That is not a FrameSketch project (or it was cut off while copying).'); }
  return checkProject(data);
}

/** Store an unpacked project as a new project. Returns the project summary. */
export async function importProject(api, data) {
  const saves = [...data.saves].sort((a, b) => (a.updated || 0) - (b.updated || 0)); // newest ends up on top
  const p = await api.createProject(data.name || 'Imported project', saves[0].doc);
  await api.renameSave(p.id, p.saves[0].id, saves[0].name || 'Save 1');
  for (const s of saves.slice(1)) await api.createSave(p.id, s.name || 'Save', s.doc);
  if (data.screentime && typeof data.screentime === 'object') {
    await api.setScreentime(p.id, data.screentime);
    const merged = C.merge(C.normalize(await api.getCharacters().catch(() => ({}))), data.characters);
    if (merged) await api.setCharacters(merged);
  }
  return api.getProject(p.id);
}

export const fileName = name => `${(name || 'project').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80)}.fsk`;
