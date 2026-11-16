// @vitest-environment node
// Parity with the Python server; fixtures come from its code run on the
// same inputs (see fixtures/vectorMath.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  arrange,
  CLUSTER_DISTANCE,
  cosineDistances,
  embeddingMap,
  fclusterDistance,
  layout,
  leavesList,
  linkageAverage,
  meanVector,
  nearDuplicates,
  normalize,
  outsideBoxes,
  seededRandom,
  similarity,
  similarityOrder,
  stack,
  type Hit,
} from "@/lib/vectorMath";

const fx = JSON.parse(readFileSync(new URL("./fixtures/vectorMath.json", import.meta.url), "utf8"));

const rows = (m: number[][]) => m.map((r) => Float32Array.from(r));
const uuid = (i: number) => `00000000-0000-0000-0000-${(i + 1).toString(16).padStart(12, "0")}`;
const vectorMap = (m: number[][]) => new Map(rows(m).map((r, i) => [uuid(i), r]));

describe("normalize", () => {
  it("scales to unit length and leaves zeros alone", () => {
    const v = normalize([3, 4]);
    expect(Array.from(v)).toEqual([Math.fround(0.6), Math.fround(0.8)]);
    expect(Array.from(normalize([0, 0]))).toEqual([0, 0]);
  });

  it("means example vectors like the query by examples", () => {
    const v = rows(fx.tree.vectors);
    const mean = meanVector([v[2], v[40], v[9]]);
    mean.forEach((x, i) => expect(x).toBeCloseTo(fx.mean.result[i], 6));
  });
});

describe("hierarchical clustering", () => {
  const m = stack(rows(fx.tree.vectors));
  const n = m.n;
  const Z = linkageAverage(cosineDistances(m), n);

  it("builds scipy's average-linkage tree", () => {
    const expected: number[][] = fx.tree.Z;
    expected.forEach((row, i) => {
      expect(Z[i * 4]).toBe(row[0]);
      expect(Z[i * 4 + 1]).toBe(row[1]);
      expect(Z[i * 4 + 2]).toBeCloseTo(row[2], 10);
      expect(Z[i * 4 + 3]).toBe(row[3]);
    });
  });

  it("lists leaves and flat clusters as scipy does", () => {
    expect(Array.from(leavesList(Z, n))).toEqual(fx.tree.leaves);
    expect(Array.from(fclusterDistance(Z, n, CLUSTER_DISTANCE))).toEqual(fx.tree.fcluster);
  });

  it.each(["tree", "tree2"])("orders and clusters like the server (%s)", (key) => {
    const { order, cluster } = similarityOrder(stack(rows(fx[key].vectors)));
    expect(Array.from(order)).toEqual(fx[key].order);
    expect(Array.from(cluster)).toEqual(fx[key].cluster);
  });

  it("places the rest beside their nearest sample when sampling", () => {
    const { vectors, maxTree, sample } = fx.sampled;
    const { order, cluster } = similarityOrder(stack(rows(vectors)), { maxTree, sample });
    expect(Array.from(order)).toEqual(fx.sampled.order);
    expect(Array.from(cluster)).toEqual(fx.sampled.cluster);
  });

  it("samples deterministically by default", () => {
    const m3 = stack(rows(fx.sampled.vectors));
    const a = similarityOrder(m3, { maxTree: 40 });
    const b = similarityOrder(m3, { maxTree: 40 });
    expect(Array.from(a.order)).toEqual(Array.from(b.order));
    expect(new Set(a.order).size).toBe(m3.n);
  });

  it("handles tiny inputs", () => {
    const tiny = stack(rows(fx.tree.vectors.slice(0, 2)));
    expect(similarityOrder(tiny)).toEqual({ order: Int32Array.from([0, 1]), cluster: new Int32Array(2) });
    const three = similarityOrder(stack(rows(fx.tree.vectors.slice(0, 3))));
    expect(Array.from(three.order).sort()).toEqual([0, 1, 2]);
  });
});

describe("arrange", () => {
  it("matches the server's outliers, order and clusters", () => {
    const { uuids, concepts, missing, result } = fx.arrange;
    const vectors = vectorMap(fx.tree.vectors);
    for (const u of missing) vectors.delete(u);
    const conceptOf = new Map<string, string>(uuids.map((u: string, i: number) => [u, concepts[i]]));
    const out = arrange(uuids, vectors, (u) => conceptOf.get(u)!);
    expect(Object.keys(out).sort()).toEqual(Object.keys(result).sort());
    for (const [u, r] of Object.entries(result) as [string, { outlier: number | null; order: number; cluster: number }][]) {
      expect(out[u].order).toBe(r.order);
      expect(out[u].cluster).toBe(r.cluster);
      if (r.outlier === null) expect(out[u].outlier).toBeNull();
      else expect(out[u].outlier).toBeCloseTo(r.outlier, 6);
    }
  });

  it("is empty without vectors", () => {
    expect(arrange(["a"], new Map(), () => "x")).toEqual({});
  });
});

describe("similarity", () => {
  const vectors = vectorMap(fx.tree.vectors);
  vectors.delete(fx.arrange.missing[0]);

  it("scores against the closest anchor box", () => {
    const out = similarity(fx.similarity.uuids, vectors, fx.similarity.anchors);
    expect(Object.keys(out).sort()).toEqual(Object.keys(fx.similarity.result).sort());
    for (const [u, s] of Object.entries(fx.similarity.result)) expect(out[u]).toBeCloseTo(s as number, 6);
  });

  it("scores against a text vector", () => {
    const out = similarity(fx.similarity.uuids, vectors, Float32Array.from(fx.similarity_text.text));
    for (const [u, s] of Object.entries(fx.similarity_text.result)) expect(out[u]).toBeCloseTo(s as number, 6);
  });

  it("needs an anchor with a vector", () => {
    expect(() => similarity(fx.similarity.uuids, vectors, ["nope"])).toThrow();
  });
});

describe("nearDuplicates", () => {
  const { uuids, threshold, result } = fx.duplicates;
  const vectors = new Map<string, Float32Array>(
    Object.entries(fx.duplicates.vectors as Record<string, number[]>).map(([u, v]) => [u, Float32Array.from(v)]),
  );
  const hits = new Map<string, Hit[]>(Object.entries(fx.duplicates.hits));

  it("finds the server's pairs, in its order", () => {
    const pairs = nearDuplicates(uuids, vectors, hits, threshold);
    expect(pairs.map((p) => [p.a, p.b])).toEqual(result.map((p: { a: string; b: string }) => [p.a, p.b]));
    pairs.forEach((p, i) => expect(p.score).toBeCloseTo(result[i].score, 6));
  });

  it("lists copies outside the given boxes", () => {
    const pairs = nearDuplicates(uuids, vectors, hits, threshold);
    expect(outsideBoxes(pairs, uuids)).toEqual([uuid(500)]);
  });
});

describe("layout", () => {
  // Three tight, far-apart groups.
  function groups(perGroup: number, d: number, seed: number) {
    const random = seededRandom(seed);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    const centers = [0, 1, 2].map(() => Array.from({ length: d }, gauss));
    const out: Float32Array[] = [];
    const label: number[] = [];
    centers.forEach((c, g) => {
      for (let i = 0; i < perGroup; i++) {
        out.push(normalize(c.map((x) => x + 0.05 * gauss())));
        label.push(g);
      }
    });
    return { vectors: new Map(out.map((v, i) => [uuid(i), v])), label };
  }

  it("keeps separated groups apart, in [0, 1], deterministically", () => {
    const { vectors, label } = groups(20, 32, 7);
    const ids = [...vectors.keys()];
    const a = embeddingMap(ids, vectors, { seed: 1 });
    const b = embeddingMap(ids, vectors, { seed: 1 });
    expect(a).toEqual(b);
    const xy = ids.map((u) => a[u]);
    for (const [x, y] of xy) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }
    // Each point's nearest neighbor in the map shares its group.
    xy.forEach(([x, y], i) => {
      let best = -1;
      let bestD = Infinity;
      xy.forEach(([x2, y2], j) => {
        const dd = (x - x2) ** 2 + (y - y2) ** 2;
        if (j !== i && dd < bestD) [best, bestD] = [j, dd];
      });
      expect(label[best]).toBe(label[i]);
    });
  });

  it("puts fewer than three boxes at the origin", () => {
    const { vectors } = groups(1, 8, 3);
    const ids = [...vectors.keys()].slice(0, 2);
    expect(embeddingMap(ids, vectors)).toEqual({ [ids[0]]: [0, 0], [ids[1]]: [0, 0] });
  });

  it("lays out three points", () => {
    const { vectors } = groups(1, 8, 3);
    const out = layout(stack([...vectors.values()]), { seed: 2 });
    expect(out.every(Number.isFinite)).toBe(true);
  });
});
