// What the app does with box embeddings: similarity, label checks,
// look-alike copies, the look-alikes order and the 2D map.
import type { Constraint, DuplicatesResult, Localization, Suggestion, VectorQuery } from "@/api/types";
import { payloadFilter, VectorError, type VectorStore } from "@/backend/vectorStore";
import { runJob, type VectorJob } from "@/backend/vectorWorker";
import { CLASSIFY_PAYLOAD, classify, relate } from "@/lib/classify";
import { type Arrangement, type Hit, meanVector, outsideBoxes, similarity } from "@/lib/vectorMath";

let worker: Worker | null = null;
let nextId = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

/** Run a job in the worker (or inline where there are no workers, as in tests). */
function inWorker<T>(job: VectorJob): Promise<T> {
  if (typeof Worker === "undefined") return Promise.resolve(runJob(job) as T);
  if (!worker) {
    worker = new Worker(new URL("./vectorWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const entry = waiting.get(event.data.id);
      waiting.delete(event.data.id);
      if (event.data.error !== undefined) entry?.reject(new VectorError(event.data.error));
      else entry?.resolve(event.data.result);
    };
  }
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ id, job });
  });
}

/** Knowledge-base lookups classify needs. */
export interface ConceptTree {
  isConcept: (name: string) => Promise<boolean>;
  descendants: (name: string) => Promise<string[]>;
}

export async function scoreSimilarity(
  store: VectorStore,
  boxes: Localization[],
  anchors: Localization[],
  model: string,
  text?: string | null,
): Promise<Record<string, number>> {
  if (!anchors.length && !text) throw new VectorError("Give example boxes or a description");
  const { vectors } = await store.vectors([...boxes, ...anchors], model);
  const target = text ? await store.textVector(text, model) : anchors.map((a) => a.uuid);
  return similarity(
    boxes.map((b) => b.uuid),
    vectors,
    target,
  );
}

/** What to search for: a description, or the mean of example boxes. */
export async function queryVector(store: VectorStore, query: VectorQuery, examples: Localization[]): Promise<Float32Array> {
  if (query.text) return store.textVector(query.text, query.model);
  const { vectors } = await store.vectors(examples, query.model);
  if (!vectors.size) throw new VectorError("No embedding for the chosen boxes");
  return meanVector([...vectors.values()]);
}

/** Boxes nearest a description or examples, by association uuid, best first. */
export async function searchVector(
  store: VectorStore,
  query: VectorQuery,
  examples: Localization[],
  constraints: Constraint[],
): Promise<Map<string, number>> {
  if (query.uuids?.length && !examples.length) {
    throw new VectorError("Those boxes are no longer loaded; run the query again");
  }
  const vector = await queryVector(store, query, examples);
  let hits = await store.search(query.model, vector, query.limit, payloadFilter(constraints));
  if (query.min_score != null) hits = hits.filter((h) => h.score >= query.min_score!);
  return new Map(hits.map((h) => [h.id.toLowerCase(), h.score]));
}

export async function classifyBoxes(
  store: VectorStore,
  boxes: Localization[],
  model: string,
  k: number,
  threshold: number,
  tree: ConceptTree,
): Promise<Record<string, Suggestion>> {
  const { vectors, stored } = await store.vectors(boxes, model);
  const voting = boxes.filter((b) => vectors.has(b.uuid));
  const results = await store.searchMany(
    model,
    voting.map((b) => (stored.has(b.uuid) ? b.uuid : vectors.get(b.uuid)!)),
    k,
    voting.map((b) => ({
      must_not: [{ has_id: [b.uuid] }, { key: "observation.uuid", match: { value: b.observation_uuid } }],
    })),
    CLASSIFY_PAYLOAD,
  );
  // Only suggest what can be applied as a label: check names up front.
  const names = new Set<string>();
  for (const hits of results) {
    for (const h of hits as Hit[]) {
      const concept = h.payload?.observation as { concept?: string } | undefined;
      if (concept?.concept) names.add(concept.concept);
      for (const v of Object.values((h.payload?.taxonomy as Record<string, unknown>) ?? {})) {
        if (typeof v === "string") names.add(v);
      }
    }
  }
  const known = new Map<string, boolean>();
  await Promise.all([...names].map(async (n) => known.set(n, await tree.isConcept(n).catch(() => false))));
  const out: Record<string, Suggestion> = {};
  const suggestions = voting.map((b, i) =>
    classify(results[i] as Hit[], { current: b.concept, threshold, isConcept: (n) => known.get(n) ?? false }),
  );
  // Place each suggestion against the label in the concept tree, so a genus
  // next to its species isn't flagged as a mistake.
  const wanted = new Set<string>();
  voting.forEach((b, i) => {
    const s = suggestions[i].suggestion?.name;
    if (s) wanted.add(s).add(b.concept);
  });
  const below: Record<string, string[]> = {};
  await Promise.all([...wanted].map(async (n) => (below[n] = await tree.descendants(n).catch(() => []))));
  voting.forEach((b, i) => {
    const s = suggestions[i];
    s.relation = relate(s.suggestion?.name, b.concept, (n) => below[n] ?? []);
    out[b.uuid] = s;
  });
  return out;
}

export async function findDuplicates(
  store: VectorStore,
  boxes: Localization[],
  model: string,
  threshold: number,
  k: number,
  load: (uuids: string[]) => Promise<Localization[]>,
): Promise<DuplicatesResult> {
  const { vectors, stored } = await store.vectors(boxes, model);
  const present = boxes.filter((b) => vectors.has(b.uuid));
  if (!present.length) return { pairs: [], boxes: [] };
  const results = await store.searchMany(
    model,
    present.map((b) => (stored.has(b.uuid) ? b.uuid : vectors.get(b.uuid)!)),
    k,
    present.map((b) => ({ must_not: [{ has_id: [b.uuid] }] })),
    false,
  );
  const pairs = await inWorker<{ a: string; b: string; score: number }[]>({
    op: "duplicates",
    uuids: present.map((b) => b.uuid),
    vectors: [...vectors],
    hits: present.map((b, i) => [b.uuid, results[i] as Hit[]]),
    threshold,
  });
  const given = new Set(boxes.map((b) => b.uuid));
  const others = outsideBoxes(pairs, given);
  const loaded = others.length ? await load(others) : [];
  // Qdrant can lag VARS: drop pairs whose copy is gone.
  const known = new Set([...given, ...loaded.map((b) => b.uuid)]);
  return { pairs: pairs.filter((p) => known.has(p.b)), boxes: loaded };
}

export async function arrangeBoxes(
  store: VectorStore,
  boxes: Localization[],
  model: string,
): Promise<Record<string, Arrangement>> {
  const { vectors } = await store.vectors(boxes, model);
  return inWorker({
    op: "arrange",
    uuids: boxes.map((b) => b.uuid),
    vectors: [...vectors],
    concepts: Object.fromEntries(boxes.map((b) => [b.uuid, b.concept])),
  });
}

export async function mapBoxes(store: VectorStore, boxes: Localization[], model: string): Promise<Record<string, [number, number]>> {
  const { vectors } = await store.vectors(boxes, model);
  return inWorker({ op: "map", uuids: boxes.map((b) => b.uuid), vectors: [...vectors] });
}
