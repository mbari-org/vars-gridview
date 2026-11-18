// The app's reads, queries and vector features, run in the browser against
// M3; the GridView server is only asked for what it keeps (sign-offs).
import type {
  Box,
  ConceptBalance,
  Constraint,
  DuplicatesResult,
  Localization,
  QueryPage,
  SignOff,
  Suggestion,
  VectorQuery,
} from "@/api/types";
import { trainingBalance } from "@/backend/balance";
import { backend, vectorStore } from "@/backend/connection";
import { dropCovered, type SignedMoments, splitTerms } from "@/backend/coverage";
import * as endpoints from "@/backend/endpoints";
import type { LocalizationRecord } from "@/backend/records";
import { loadBoxes, runQuery, runVectorQuery } from "@/backend/results";
import { BackendError, type Session } from "@/backend/session";
import {
  arrangeBoxes,
  classifyBoxes,
  findDuplicates,
  mapBoxes,
  scoreSimilarity,
  searchVector,
} from "@/backend/vectorOps";
import { newId } from "@/lib/browser";
import type { Arrangement } from "@/lib/vectorMath";

/** Largest page a client may ask for (the server's old cap). */
export const MAX_PAGE_SIZE = 20_000;

/** What the browser asks the GridView server for. */
export interface CoverageServer {
  signedFor(concepts: string[]): Promise<SignedMoments>;
  counts(): Promise<{ concept: string; exhaustive: number; negative: number }[]>;
  sign(moments: string[], boxes: Record<string, string[]>): Promise<SignOff[]>;
  reopen(moments: string[], concepts: string[], boxes: string[]): Promise<void>;
}

const covered = (records: LocalizationRecord[], concepts: string[], signed: SignedMoments) =>
  dropCovered(
    records.map((r) => ({
      record: r,
      uuid: r.association.uuid,
      imaged_moment_uuid: r.association.observation.imagedMomentUuid,
      concept: r.association.concept,
    })),
    concepts,
    signed,
  ).map((x) => x.record);

/** Loaded boxes by uuid; 404 if none are. */
function loaded(uuids: string[]): Localization[] {
  const { found } = backend().registry.records(uuids);
  if (!found.length) throw new BackendError(404, "None of those boxes are loaded; run the query again");
  return found.map((r) => r.toLocalization());
}

export function makeBackendApi(server: CoverageServer) {
  /** The query's VARS constraints, with sign-off filters applied. */
  async function withCoverage(constraints: Constraint[]) {
    const terms = splitTerms(constraints);
    let vars = terms.constraints;
    if (terms.signed.length) {
      const moments = Object.keys(await server.signedFor(terms.signed));
      if (!moments.length) return null;
      vars = [...vars, { column: "imaged_moment_uuid", in: moments.sort() }];
    }
    let keep: ((r: LocalizationRecord[]) => LocalizationRecord[]) | null = null;
    if (terms.unsigned.length) {
      const signed = await server.signedFor(terms.unsigned);
      keep = (records) => covered(records, terms.unsigned, signed);
    }
    return { vars, keep };
  }

  return {
    concepts: () => endpoints.kbConcepts(backend()),
    parts: () => endpoints.kbParts(backend()),
    descendants: (concept: string) => endpoints.kbDescendants(backend(), concept),
    videoSequences: () => endpoints.videoSequences(backend()),
    users: () => endpoints.users(backend()),
    observation: (uuid: string) => endpoints.observationInfo(backend(), uuid),
    identities: (sequence: string) => endpoints.diveIdentities(backend(), sequence),
    frameBoxes: (sourceId: string) => endpoints.sourceBoxes(backend(), sourceId),
    framesBoxes: (sourceIds: string[]) => endpoints.boxesOnFrames(backend(), sourceIds),

    async query(
      constraints: Constraint[],
      limit: number,
      offset: number,
      previousTotal?: number,
      vector?: VectorQuery | null,
      signal?: AbortSignal,
    ): Promise<QueryPage> {
      if (limit > MAX_PAGE_SIZE) {
        throw new BackendError(422, `Page size is limited to ${MAX_PAGE_SIZE.toLocaleString()}`);
      }
      const session = backend();
      const split = await withCoverage(constraints);
      if (!split) return { total: 0, offset: 0, limit, localizations: [], skipped: 0, skipped_boxes: [] };
      const { vars, keep } = split;
      if (vector) {
        const examples = vector.uuids?.length
          ? session.registry.records(vector.uuids).found.map((r) => r.toLocalization())
          : [];
        const scores = await searchVector(vectorStore(), vector, examples, vars);
        return runVectorQuery(session, vars, { scores, limit: vector.limit }, { keep, signal });
      }
      return runQuery(session, vars, limit, offset, { previousTotal, keep, signal });
    },

    async balance(constraints: Constraint[]): Promise<ConceptBalance[]> {
      const split = await withCoverage(constraints);
      if (!split) return [];
      const [counts, signed] = await Promise.all([trainingBalance(backend().m3.annosaurus, split.vars), server.counts()]);
      const byConcept = new Map(signed.map((s) => [s.concept, s]));
      const out: ConceptBalance[] = counts.map((b) => ({
        ...b,
        exhaustive: byConcept.get(b.concept)?.exhaustive ?? 0,
        negative: byConcept.get(b.concept)?.negative ?? 0,
      }));
      if (constraints.length) return out;
      // Across all of VARS, classes checked for but not yet in training count too.
      const seen = new Set(counts.map((b) => b.concept));
      for (const s of signed) {
        if (!seen.has(s.concept)) out.push({ ...s, training: 0, verified: 0 });
      }
      return out;
    },

    /** Every object of each concept on the frame is boxed (or none is
     * there), with the frame's boxes as VARS has them now. */
    async signOff(sourceId: string, concepts: string[]): Promise<SignOff[]> {
      const session = backend();
      const known = new Set(await endpoints.kbConcepts(session));
      const unknown = concepts.filter((c) => !known.has(c));
      if (unknown.length) throw new BackendError(422, `Not in the knowledge base: ${unknown.join(", ")}`);
      const boxes = await endpoints.sourceBoxes(session, sourceId);
      const moments = frameMoments(sourceId, boxes);
      const byConcept = Object.fromEntries(
        [...new Set(concepts)].map((c) => [c, boxes.filter((b) => b.concept === c).map((b) => b.uuid)]),
      );
      return server.sign(moments, byConcept);
    },

    async reopen(sourceId: string, concepts: string[]): Promise<void> {
      const known = backend().registry.onSource(sourceId);
      if (!known.length) throw new BackendError(404, "Unknown frame; run the query again");
      await server.reopen(
        frameMoments(sourceId),
        concepts,
        known.map((r) => r.association.uuid),
      );
    },

    vectorStatus: () => vectorStore().status(),
    similarity: (uuids: string[], anchors: string[], model: string, text?: string) =>
      scoreSimilarity(vectorStore(), loaded(uuids), anchors.length ? loaded(anchors) : [], model, text),
    classify: (uuids: string[], model: string, k: number, threshold: number): Promise<Record<string, Suggestion>> =>
      classifyBoxes(vectorStore(), loaded(uuids), model, k, threshold, conceptTree(backend())),
    /** What the neighbors say boxes not yet in VARS are (a box being drawn,
     * object proposals): crops of a loaded frame, in order. */
    async suggestFor(sourceId: string, boxes: Box[], model: string, k: number, threshold: number): Promise<(Suggestion | null)[]> {
      const session = backend();
      const template = session.registry.onSource(sourceId)[0];
      if (!template) throw new BackendError(404, "Unknown frame; run the query again");
      const base = template.toLocalization();
      // Fresh ids: no stored vector matches, and no neighbor is excluded.
      const drafts = boxes.map((box) => ({ ...base, uuid: newId(), observation_uuid: newId(), concept: "", part: "self", box }));
      const out = await classifyBoxes(vectorStore(), drafts, model, k, threshold, conceptTree(session));
      return drafts.map((d) => out[d.uuid] ?? null);
    },
    arrange: (uuids: string[], model: string): Promise<Record<string, Arrangement>> =>
      arrangeBoxes(vectorStore(), loaded(uuids), model),
    embeddingMap: (uuids: string[], model: string) => mapBoxes(vectorStore(), loaded(uuids), model),
    nearDuplicates: (uuids: string[], model: string, threshold: number): Promise<DuplicatesResult> =>
      findDuplicates(vectorStore(), loaded(uuids), model, threshold, 10, (others) => loadBoxes(backend(), others)),
  };
}

/** The knowledge base as classification needs it. */
function conceptTree(session: Session) {
  return {
    isConcept: async (name: string) => !!(await session.kb.getConceptName(name)),
    descendants: (name: string) => session.kb.getDescendants(name),
  };
}

/** Moments a frame spans: its boxes' and any loaded boxes on it. */
function frameMoments(sourceId: string, boxes: Localization[] = []): string[] {
  const moments = new Set(boxes.map((b) => b.imaged_moment_uuid));
  for (const r of backend().registry.onSource(sourceId)) moments.add(r.association.observation.imagedMomentUuid);
  return [...moments].sort();
}
