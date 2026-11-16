// Math on box embeddings, ported from the Python server (server/vectors.py).
// Vectors are L2-normalized Float32Arrays keyed by localization UUID, as
// Qdrant and the embedding server return them once normalized here.

import { UMAP } from "umap-js";
import type { DuplicatePair } from "@/api/types";

export type Vectors = ReadonlyMap<string, Float32Array>;

/** One point found by a Qdrant search. */
export interface Hit {
  id: string;
  score: number;
  payload: Record<string, unknown>;
}

export interface Arrangement {
  outlier: number | null;
  order: number;
  cluster: number;
}

/** Row-major n x d matrix. */
export interface Matrix {
  data: Float32Array;
  n: number;
  d: number;
}

// Average linkage needs n^2 memory; beyond this, build the tree over a
// sample and place the rest by nearest sample.
export const MAX_TREE = 4000;
export const CLUSTER_DISTANCE = 0.35;
// umap-learn computes exact neighbors below this many points.
const EXACT_NEIGHBORS = 4096;

/** `payload["a"]["b"]` for "a.b"; undefined when any part is missing. */
export function getPath(payload: unknown, dotted: string): unknown {
  let value = payload;
  for (const part of dotted.split(".")) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

export function normalize(vector: ArrayLike<number>): Float32Array {
  const out = Float32Array.from(vector);
  let sq = 0;
  for (let i = 0; i < out.length; i++) sq += out[i] * out[i];
  const norm = Math.max(Math.sqrt(sq), 1e-12);
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

/** Normalized mean of example vectors: what to search for. */
export function meanVector(vectors: readonly Float32Array[]): Float32Array {
  if (!vectors.length) throw new Error("No embedding for the chosen boxes");
  const sum = new Float64Array(vectors[0].length);
  for (const v of vectors) for (let i = 0; i < sum.length; i++) sum[i] += v[i];
  for (let i = 0; i < sum.length; i++) sum[i] /= vectors.length;
  return normalize(sum);
}

export function stack(rows: readonly Float32Array[]): Matrix {
  const n = rows.length;
  const d = n ? rows[0].length : 0;
  const data = new Float32Array(n * d);
  rows.forEach((r, i) => {
    if (r.length !== d) throw new Error("Vectors differ in length");
    data.set(r, i * d);
  });
  return { data, n, d };
}

export function dot(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, d: number): number {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let k = 0;
  for (; k + 3 < d; k += 4) {
    s0 += a[ao + k] * b[bo + k];
    s1 += a[ao + k + 1] * b[bo + k + 1];
    s2 += a[ao + k + 2] * b[bo + k + 2];
    s3 += a[ao + k + 3] * b[bo + k + 3];
  }
  for (; k < d; k++) s0 += a[ao + k] * b[bo + k];
  return s0 + s1 + s2 + s3;
}

function rowNorms(m: Matrix): Float64Array {
  const norms = new Float64Array(m.n);
  for (let i = 0; i < m.n; i++) norms[i] = Math.sqrt(dot(m.data, i * m.d, m.data, i * m.d, m.d));
  return norms;
}

/** Index of pair (i, j), i < j, in a condensed distance matrix. */
export function condensedIndex(n: number, i: number, j: number): number {
  return n * i - (i * (i + 1)) / 2 + (j - i - 1);
}

/** Pairwise cosine distances, condensed like scipy's pdist (n(n-1)/2). */
export function cosineDistances(m: Matrix, rows?: ArrayLike<number>): Float64Array {
  const idx = rows ?? Int32Array.from({ length: m.n }, (_, i) => i);
  const n = idx.length;
  const all = rowNorms(m);
  const out = new Float64Array((n * (n - 1)) / 2);
  let p = 0;
  for (let i = 0; i < n; i++) {
    const ri = idx[i] * m.d;
    const ni = all[idx[i]];
    for (let j = i + 1; j < n; j++) {
      const sim = dot(m.data, ri, m.data, idx[j] * m.d, m.d) / (ni * all[idx[j]]);
      out[p++] = 1 - Math.min(1, Math.max(-1, sim));
    }
  }
  return out;
}

/** Each row's similarity to its closest anchor (dot products). */
function maxDots(m: Matrix, anchors: Matrix, row: number): { best: number; at: number } {
  let best = -Infinity;
  let at = 0;
  for (let a = 0; a < anchors.n; a++) {
    const s = dot(m.data, row * m.d, anchors.data, a * anchors.d, m.d);
    if (s > best) {
      best = s;
      at = a;
    }
  }
  return { best, at };
}

// Hierarchical clustering, as scipy.cluster.hierarchy does it.

/**
 * Average-linkage tree over a condensed distance matrix: scipy's nn_chain,
 * then sorted by distance and relabeled. Returns Z as (n-1) rows of
 * [left, right, distance, size].
 */
export function linkageAverage(dists: Float64Array, n: number): Float64Array {
  const D = dists.slice();
  const size = new Int32Array(n).fill(1);
  const chain = new Int32Array(n);
  const merges = new Float64Array((n - 1) * 4);
  let chainLength = 0;
  let y = 0;
  for (let k = 0; k < n - 1; k++) {
    if (chainLength === 0) {
      chainLength = 1;
      for (let i = 0; i < n; i++) {
        if (size[i] > 0) {
          chain[0] = i;
          break;
        }
      }
    }
    let x = 0;
    let currentMin = Infinity;
    // Follow nearest neighbors until two are mutual.
    for (;;) {
      x = chain[chainLength - 1];
      // Prefer the previous chain element on ties, to avoid cycles.
      if (chainLength > 1) {
        y = chain[chainLength - 2];
        currentMin = D[x < y ? condensedIndex(n, x, y) : condensedIndex(n, y, x)];
      } else {
        currentMin = Infinity;
      }
      for (let i = 0; i < n; i++) {
        if (size[i] === 0 || i === x) continue;
        const dist = D[x < i ? condensedIndex(n, x, i) : condensedIndex(n, i, x)];
        if (dist < currentMin) {
          currentMin = dist;
          y = i;
        }
      }
      if (chainLength > 1 && y === chain[chainLength - 2]) break;
      chain[chainLength++] = y;
    }
    chainLength -= 2;
    if (x > y) [x, y] = [y, x];
    const nx = size[x];
    const ny = size[y];
    merges.set([x, y, currentMin, nx + ny], k * 4);
    size[x] = 0;
    size[y] = nx + ny;
    for (let i = 0; i < n; i++) {
      const ni = size[i];
      if (ni === 0 || i === y) continue;
      const ix = i < x ? condensedIndex(n, i, x) : condensedIndex(n, x, i);
      const iy = i < y ? condensedIndex(n, i, y) : condensedIndex(n, y, i);
      D[iy] = (nx * D[ix] + ny * D[iy]) / (nx + ny);
    }
  }
  // Stable sort by distance, then label clusters as scipy does.
  const order = Array.from({ length: n - 1 }, (_, i) => i).sort(
    (a, b) => merges[a * 4 + 2] - merges[b * 4 + 2],
  );
  const Z = new Float64Array((n - 1) * 4);
  const parent = new Int32Array(2 * n - 1).map((_, i) => i);
  const count = new Int32Array(2 * n - 1).fill(1);
  const find = (v: number): number => {
    let root = v;
    while (parent[root] !== root) root = parent[root];
    while (parent[v] !== root) {
      const next = parent[v];
      parent[v] = root;
      v = next;
    }
    return root;
  };
  order.forEach((src, i) => {
    const xr = find(merges[src * 4]);
    const yr = find(merges[src * 4 + 1]);
    const label = n + i;
    parent[xr] = label;
    parent[yr] = label;
    count[label] = count[xr] + count[yr];
    Z.set([Math.min(xr, yr), Math.max(xr, yr), merges[src * 4 + 2], count[label]], i * 4);
  });
  return Z;
}

/** Leaves under *node* (a tree node id, n and up, or a leaf) in tree order. */
function subtreeLeaves(Z: Float64Array, n: number, node: number, emit: (leaf: number) => void): void {
  const stack = [node];
  while (stack.length) {
    const v = stack.pop()!;
    if (v < n) emit(v);
    else stack.push(Z[(v - n) * 4 + 1], Z[(v - n) * 4]);
  }
}

/** Leaf ids in tree order, left to right (scipy leaves_list). */
export function leavesList(Z: Float64Array, n: number): Int32Array {
  const out = new Int32Array(n);
  if (n === 1) return out;
  let i = 0;
  subtreeLeaves(Z, n, 2 * n - 2, (l) => (out[i++] = l));
  return out;
}

/**
 * Flat clusters, 1-based, whose members are no farther apart
 * than *t* by cophenetic distance (scipy fcluster, criterion "distance").
 */
export function fclusterDistance(Z: Float64Array, n: number, t: number): Int32Array {
  const T = new Int32Array(n);
  if (n === 1) return T.fill(1);
  // Largest merge distance within each node's subtree.
  const maxDist = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    let m = Z[i * 4 + 2];
    for (const c of [Z[i * 4], Z[i * 4 + 1]]) if (c >= n) m = Math.max(m, maxDist[c - n]);
    maxDist[i] = m;
  }
  // scipy's cluster_monocrit walk: internal children first (left, then
  // right), then leaf children, so numbering is not plain left-to-right.
  const stack = new Int32Array(n);
  const visited = new Uint8Array(2 * n - 1);
  let k = 0;
  stack[0] = 2 * n - 2;
  let clusters = 0;
  let leader = -1;
  while (k >= 0) {
    const root = stack[k] - n;
    const lc = Z[root * 4];
    const rc = Z[root * 4 + 1];
    if (leader === -1 && maxDist[root] <= t) {
      leader = root;
      clusters++;
    }
    if (lc >= n && !visited[lc]) {
      visited[lc] = 1;
      stack[++k] = lc;
      continue;
    }
    if (rc >= n && !visited[rc]) {
      visited[rc] = 1;
      stack[++k] = rc;
      continue;
    }
    for (const leaf of [lc, rc]) {
      if (leaf >= n) continue;
      if (leader === -1) clusters++;
      T[leaf] = clusters;
    }
    if (leader === root) leader = -1;
    k--;
  }
  return T;
}

/** Seeded PRNG in [0, 1) (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** *size* distinct indices from [0, n), seeded (partial Fisher-Yates). */
function sampleIndices(n: number, size: number, seed: number): Int32Array {
  const random = seededRandom(seed);
  const pool = Int32Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < size; i++) {
    const j = i + Math.floor(random() * (n - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, size);
}

export interface OrderOptions {
  /** Largest tree to build; beyond it, a sample is used. */
  maxTree?: number;
  /** Rows to build the tree over when sampling (default: seeded random). */
  sample?: ArrayLike<number>;
  seed?: number;
}

/** Each row's position in a look-alikes-together order, and its cluster id. */
export function similarityOrder(m: Matrix, options: OrderOptions = {}): { order: Int32Array; cluster: Int32Array } {
  const { n } = m;
  const maxTree = options.maxTree ?? MAX_TREE;
  if (n < 3) return { order: Int32Array.from({ length: n }, (_, i) => i), cluster: new Int32Array(n) };
  const sample =
    n > maxTree
      ? Int32Array.from(options.sample ?? sampleIndices(n, maxTree, options.seed ?? 0))
      : Int32Array.from({ length: n }, (_, i) => i);
  const s = sample.length;
  const Z = linkageAverage(cosineDistances(m, sample), s);
  const leaves = leavesList(Z, s);
  const rankOfSample = new Int32Array(s);
  leaves.forEach((leaf, rank) => (rankOfSample[leaf] = rank));
  const groups = fclusterDistance(Z, s, CLUSTER_DISTANCE);
  if (s === n) return { order: rankOfSample, cluster: groups };
  // Everything else goes beside its nearest sampled box.
  const sampled = stack(Array.from(sample, (r) => m.data.subarray(r * m.d, (r + 1) * m.d)));
  const inSample = new Uint8Array(n);
  for (const r of sample) inSample[r] = 1;
  const nearest = new Int32Array(n);
  const keys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    nearest[i] = maxDots(m, sampled, i).at;
    keys[i] = rankOfSample[nearest[i]] + (inSample[i] ? 0 : 0.5);
  }
  const byKey = Array.from({ length: n }, (_, i) => i).sort((a, b) => keys[a] - keys[b]);
  const order = new Int32Array(n);
  byKey.forEach((row, pos) => (order[row] = pos));
  return { order, cluster: Int32Array.from(nearest, (j) => groups[j]) };
}

// Uses, shaped as the web app's API results.

function present(uuids: readonly string[], vectors: Vectors): string[] {
  return uuids.filter((u) => vectors.has(u));
}

function matrixOf(uuids: readonly string[], vectors: Vectors): Matrix {
  return stack(uuids.map((u) => vectors.get(u)!));
}

/**
 * Each box's cosine similarity to the closest anchor box, or to a text
 * vector when *anchors* is one. Boxes without a vector are left out.
 */
export function similarity(
  uuids: readonly string[],
  vectors: Vectors,
  anchors: readonly string[] | Float32Array,
): Record<string, number> {
  const anchorRows =
    anchors instanceof Float32Array ? [anchors] : anchors.flatMap((a) => vectors.get(a) ?? []);
  if (!anchorRows.length) throw new Error("No embedding for the chosen boxes");
  const anchorMatrix = stack(anchorRows);
  const out: Record<string, number> = {};
  for (const u of uuids) {
    const v = vectors.get(u);
    if (v) out[u] = maxDots({ data: v, n: 1, d: v.length }, anchorMatrix, 0).best;
  }
  return out;
}

/**
 * For each box: how atypical it is for its label (cosine distance from the
 * label's mean; null when alone), its place in a look-alikes-together
 * order, and its cluster.
 */
export function arrange(
  uuids: readonly string[],
  vectors: Vectors,
  conceptOf: (uuid: string) => string,
  options: OrderOptions = {},
): Record<string, Arrangement> {
  const ids = present(uuids, vectors);
  if (!ids.length) return {};
  const m = matrixOf(ids, vectors);
  const byLabel = new Map<string, number[]>();
  ids.forEach((u, i) => {
    const c = conceptOf(u);
    byLabel.set(c, [...(byLabel.get(c) ?? []), i]);
  });
  const outlier = new Array<number | null>(ids.length).fill(null);
  for (const members of byLabel.values()) {
    if (members.length < 2) continue;
    const center = meanVector(members.map((i) => m.data.subarray(i * m.d, (i + 1) * m.d)));
    for (const i of members) outlier[i] = 1 - dot(m.data, i * m.d, center, 0, m.d);
  }
  const { order, cluster } = similarityOrder(m, options);
  const out: Record<string, Arrangement> = {};
  ids.forEach((u, i) => (out[u] = { outlier: outlier[i], order: order[i], cluster: cluster[i] }));
  return out;
}

/** Cosine distance, for umap-js's own neighbor search. */
function cosineDistance(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const norms = Math.sqrt(dot(x, 0, x, 0, x.length) * dot(y, 0, y, 0, y.length));
  return norms === 0 ? 0 : Math.max(0, 1 - dot(x, 0, y, 0, x.length) / norms);
}

/** Exact k nearest neighbors by cosine distance, self included (as umap-learn). */
function exactNeighbors(m: Matrix, k: number): { indices: number[][]; distances: number[][] } {
  const norms = rowNorms(m);
  const indices: number[][] = [];
  const distances: number[][] = [];
  const row = new Float64Array(m.n);
  for (let i = 0; i < m.n; i++) {
    for (let j = 0; j < m.n; j++) {
      const sim = dot(m.data, i * m.d, m.data, j * m.d, m.d) / Math.max(norms[i] * norms[j], 1e-30);
      row[j] = i === j ? 0 : Math.max(0, 1 - sim);
    }
    // Partial selection of the k smallest, ties by index.
    const best: number[] = [];
    for (let j = 0; j < m.n; j++) {
      if (best.length === k && row[j] >= row[best[k - 1]]) continue;
      let p = best.length === k ? k - 1 : best.length;
      while (p > 0 && row[best[p - 1]] > row[j]) p--;
      best.splice(p, 0, j);
      if (best.length > k) best.pop();
    }
    indices.push(best);
    distances.push(best.map((j) => row[j]));
  }
  return { indices, distances };
}

export interface LayoutOptions {
  seed?: number;
}

/** 2D UMAP layout (cosine), n x 2 row-major. Deterministic for a seed. */
export function layout(m: Matrix, options: LayoutOptions = {}): Float64Array {
  const neighbors = Math.max(2, Math.min(15, m.n - 1));
  const umap = new UMAP({
    nComponents: 2,
    nNeighbors: neighbors,
    minDist: 0.1,
    spread: 1,
    nEpochs: m.n <= 10000 ? 500 : 200,
    distanceFn: cosineDistance,
    random: seededRandom(options.seed ?? 0),
  });
  const rows = Array.from({ length: m.n }, (_, i) => m.data.subarray(i * m.d, (i + 1) * m.d));
  let input: number[][];
  if (m.n < EXACT_NEIGHBORS) {
    const { indices, distances } = exactNeighbors(m, neighbors);
    umap.setPrecomputedKNN(indices, distances);
    // Only the row count is read when neighbors are given.
    input = rows as unknown as number[][];
  } else {
    input = rows.map((r) => Array.from(r));
  }
  const embedding = umap.fit(input);
  const out = new Float64Array(m.n * 2);
  embedding.forEach(([x, y], i) => out.set([x, y], i * 2));
  return out;
}

/** 2D layout of boxes by embedding, scaled into [0, 1]. */
export function embeddingMap(
  uuids: readonly string[],
  vectors: Vectors,
  options: LayoutOptions = {},
): Record<string, [number, number]> {
  const ids = present(uuids, vectors);
  const out: Record<string, [number, number]> = {};
  if (ids.length < 3) {
    for (const u of ids) out[u] = [0, 0];
    return out;
  }
  const coords = layout(matrixOf(ids, vectors), options);
  const lo = [Infinity, Infinity];
  const hi = [-Infinity, -Infinity];
  for (let i = 0; i < ids.length; i++) {
    for (const a of [0, 1]) {
      lo[a] = Math.min(lo[a], coords[i * 2 + a]);
      hi[a] = Math.max(hi[a], coords[i * 2 + a]);
    }
  }
  const span = [Math.max(hi[0] - lo[0], 1e-9), Math.max(hi[1] - lo[1], 1e-9)];
  ids.forEach((u, i) => {
    out[u] = [(coords[i * 2] - lo[0]) / span[0], (coords[i * 2 + 1] - lo[1]) / span[1]];
  });
  return out;
}

/**
 * Pairs of nearly identical boxes, each pair once at its best score: each
 * box against its Qdrant neighbors (*hits*, by box UUID, self excluded) and
 * against the other boxes given. Pair *b* may be a box not loaded.
 */
export function nearDuplicates(
  uuids: readonly string[],
  vectors: Vectors,
  hits: ReadonlyMap<string, readonly Hit[]>,
  threshold = 0.95,
): DuplicatePair[] {
  const ids = present(uuids, vectors);
  const pairs = new Map<string, DuplicatePair>();
  const keep = (a: string, b: string, score: number) => {
    if (a === b || score < threshold) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const known = pairs.get(key);
    if (!known || known.score < score) pairs.set(key, { a, b, score });
  };
  for (const u of ids) for (const h of hits.get(u) ?? []) keep(u, h.id, h.score);
  // The given boxes against each other, for ones Qdrant lacks.
  const m = matrixOf(ids, vectors);
  for (let i = 0; i < m.n; i++) {
    for (let j = i + 1; j < m.n; j++) {
      const s = dot(m.data, i * m.d, m.data, j * m.d, m.d);
      if (s >= threshold) keep(ids[i], ids[j], s);
    }
  }
  return [...pairs.values()];
}

/** Boxes paired by *nearDuplicates* that were not given, to load (sorted). */
export function outsideBoxes(pairs: readonly DuplicatePair[], given: Iterable<string>): string[] {
  const known = new Set(given);
  return [...new Set(pairs.map((p) => p.b).filter((b) => !known.has(b)))].sort();
}
