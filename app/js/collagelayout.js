// Collage layouts: frames placed together in nested rows and columns, every frame shown whole at
// its own shape (nothing is cropped), so some come out bigger and some smaller to make it all fit.
//
// A layout is a tree: a leaf is one frame, an 'h' node puts its children side by side (same
// height) and a 'v' node stacks them (same width). For any node, its width at height h is
// A·h + B (B accounts for the gaps), so a whole tree can be sized exactly with gaps included.
// Many trees are tried (balanced rows, balanced columns and random nestings that keep the frames
// in order) and scored on how close the whole is to the wanted shape and how even the sizes are.
// The best few are kept: `seed` picks one of them, so "Shuffle" steps through good layouts.
//
// Nothing here touches the page, so it can be tested on its own.

/** Overall shapes (width / height); auto follows the frames' own shape. */
export const SHAPES = { auto: null, wide: 16 / 9, square: 1, portrait: 4 / 5, tall: 9 / 16 };
/** Layouts are worked out at this width (gaps are in these units too), then scaled. */
export const BASE = 1000;

const POOL_SLACK = 1.0; // layouts scoring within this of the best one are "good"
const POOL_MAX = 8;

function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const leaf = i => ({ i });
const group = (dir, kids) => (kids.length === 1 ? kids[0] : { dir, kids });
const isLeaf = n => n.i !== undefined;
const sig = n => (isLeaf(n) ? String(n.i) : `${n.dir}(${n.kids.map(sig).join(',')})`);

/** Work out A and B (width = A·height + B) for every node. */
function fit(n, asp, g) {
  if (isLeaf(n)) { n.A = asp[n.i]; n.B = 0; return; }
  for (const k of n.kids) fit(k, asp, g);
  const gaps = g * (n.kids.length - 1);
  if (n.dir === 'h') {
    n.A = 0; n.B = gaps;
    for (const k of n.kids) { n.A += k.A; n.B += k.B; }
  } else {
    // stacked at a common width w: each child is (w - B)/A tall
    let S = 0, T = 0;
    for (const k of n.kids) { S += 1 / k.A; T += k.B / k.A; }
    n.A = 1 / S;
    n.B = (T - gaps) / S;
  }
}

function place(n, x, y, w, h, g, out) {
  if (isLeaf(n)) { out[n.i] = { x, y, w, h }; return; }
  for (const k of n.kids) {
    if (n.dir === 'h') { const kw = k.A * h + k.B; place(k, x, y, kw, h, g, out); x += kw + g; } else { const kh = (w - k.B) / k.A; place(k, x, y, w, kh, g, out); y += kh + g; }
  }
}

const depthOf = n => (isLeaf(n) ? 0 : 1 + Math.max(...n.kids.map(depthOf)));

/** Split weights into k consecutive groups with sums as even as possible: [[lo, hi), …]. */
export function partition(w, k) {
  const n = w.length;
  k = Math.max(1, Math.min(k, n));
  const P = [0];
  for (const v of w) P.push(P[P.length - 1] + v);
  const ideal = P[n] / k;
  const cost = (i, j) => (P[j] - P[i] - ideal) ** 2;
  // dp[m][j]: best cost of the first j weights in m groups
  const dp = Array.from({ length: k + 1 }, () => new Float64Array(n + 1).fill(Infinity));
  const from = Array.from({ length: k + 1 }, () => new Int32Array(n + 1));
  dp[0][0] = 0;
  for (let m = 1; m <= k; m++) {
    for (let j = m; j <= n - (k - m); j++) {
      for (let i = m - 1; i < j; i++) {
        const c = dp[m - 1][i] + cost(i, j);
        if (c < dp[m][j]) { dp[m][j] = c; from[m][j] = i; }
      }
    }
  }
  const out = [];
  for (let m = k, j = n; m > 0; m--) { const i = from[m][j]; out.unshift([i, j]); j = i; }
  return out;
}

const range = (lo, hi) => Array.from({ length: hi - lo }, (_, k) => lo + k);

/** A random nesting of frames lo..hi-1 (kept in order), alternating direction at each level. */
function randomTree(rnd, lo, hi, dir) {
  const n = hi - lo;
  if (n === 1) return leaf(lo);
  const kmax = Math.min(n, 4);
  const k = 2 + Math.floor(rnd() ** 1.6 * (kmax - 1)); // mostly 2 or 3 parts
  const cuts = new Set();
  while (cuts.size < k - 1) cuts.add(lo + 1 + Math.floor(rnd() * (n - 1)));
  const edges = [lo, ...[...cuts].sort((a, b) => a - b), hi];
  const next = dir === 'h' ? 'v' : 'h';
  return { dir, kids: edges.slice(1).map((e, j) => randomTree(rnd, edges[j], e, next)) };
}

function score(rects, H, { target, auto, big }) {
  let s = Math.abs(Math.log(BASE / H / target)) * (auto ? 1.2 : 4);
  const areas = rects.map(r => r.w * r.h);
  if (rects.some(r => !(r.w > 2 && r.h > 2))) return Infinity;
  const plain = areas.filter((_, i) => !big.has(i));
  const pool = plain.length ? plain : areas;
  const max = Math.max(...pool), min = Math.min(...pool);
  const spread = Math.log(max / min);
  s += Math.max(0, spread - Math.log(4.5)) * 1.5 + spread * 0.15;
  if (plain.length && plain.length < areas.length) {
    for (const i of big) s += Math.max(0, Math.log(2.5) - Math.log(areas[i] / max)) * 2;
  }
  return s;
}

/**
 * Lay out frames with the given aspect ratios (width / height), in order.
 * `shape`: a key of SHAPES. `gap`: space between frames and around the edge, in BASE units.
 * `big`: indices of frames to make bigger. `seed`: which of the good layouts to use.
 * Returns { W, H, rects: [{ x, y, w, h }], index, count } (index of count good layouts).
 */
export function layout(aspects, { shape = 'auto', gap = 12, big = [], seed = 0 } = {}) {
  const n = aspects.length;
  if (!n) return { W: BASE, H: Math.round(BASE * 9 / 16), rects: [], index: 0, count: 0 };
  const sorted = [...aspects].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const auto = !SHAPES[shape];
  const target = auto ? Math.min(1.9, Math.max(0.8, median)) : SHAPES[shape];
  const opts = { target, auto, big: new Set(big) };
  const g = Math.max(0, +gap || 0);
  const inner = BASE - 2 * g;

  const trees = [];
  // balanced rows (and columns): about sqrt(total aspect / target) of them gives the right shape
  const sumA = aspects.reduce((t, a) => t + a, 0), sumInv = aspects.reduce((t, a) => t + 1 / a, 0);
  const r0 = Math.round(Math.sqrt(sumA / target)), c0 = Math.round(Math.sqrt(sumInv * target));
  for (let r = Math.max(1, r0 - 3); r <= Math.min(n, r0 + 3); r++) {
    trees.push(group('v', partition(aspects, r).map(([lo, hi]) => group('h', range(lo, hi).map(leaf)))));
  }
  for (let c = Math.max(1, c0 - 3); c <= Math.min(n, c0 + 3); c++) {
    trees.push(group('h', partition(aspects.map(a => 1 / a), c).map(([lo, hi]) => group('v', range(lo, hi).map(leaf)))));
  }
  if (n > 2) {
    const rnd = rng32(n * 7919 + 17);
    const count = Math.max(200, Math.min(3000, Math.round(16000 / n)));
    for (let k = 0; k < count; k++) trees.push(randomTree(rnd, 0, n, rnd() < 0.5 ? 'h' : 'v'));
  }

  const best = new Map(); // signature → candidate
  for (const t of trees) {
    const key = sig(t);
    if (best.has(key)) continue;
    fit(t, aspects, g);
    const h = (inner - t.B) / t.A;
    if (!(h > 0)) continue;
    const rects = new Array(n);
    place(t, g, g, inner, h, g, rects);
    const H = h + 2 * g;
    best.set(key, { rects, H, s: score(rects, H, opts) + depthOf(t) * 0.04 });
  }
  const ranked = [...best.values()].filter(c => Number.isFinite(c.s)).sort((a, b) => a.s - b.s);
  if (!ranked.length) { // gaps too wide for this many frames: fall back to no gaps
    return g ? layout(aspects, { shape, gap: 0, big, seed }) : { W: BASE, H: BASE, rects: aspects.map(() => ({ x: 0, y: 0, w: 1, h: 1 })), index: 0, count: 1 };
  }
  const good = ranked.filter(c => c.s <= ranked[0].s + POOL_SLACK).slice(0, POOL_MAX);
  const index = ((seed % good.length) + good.length) % good.length;
  const pick = good[index];
  return { W: BASE, H: pick.H, rects: pick.rects, index, count: good.length };
}
