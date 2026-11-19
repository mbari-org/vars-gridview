// The app's reads, queries and vector features, run in the browser against
// M3.
import type {
  Box,
  ConceptBalance,
  Constraint,
  DuplicatesResult,
  Localization,
  QueryPage,
  Suggestion,
  VectorQuery,
} from "@/api/types";
import { trainingBalance } from "@/backend/balance";
import { backend, vectorStore } from "@/backend/connection";
import * as endpoints from "@/backend/endpoints";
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

/** Loaded boxes by uuid; 404 if none are. */
function loaded(uuids: string[]): Localization[] {
  const { found } = backend().registry.records(uuids);
  if (!found.length) throw new BackendError(404, "None of those boxes are loaded; run the query again");
  return found.map((r) => r.toLocalization());
}

export function makeBackendApi() {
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
      if (vector) {
        const examples = vector.uuids?.length
          ? session.registry.records(vector.uuids).found.map((r) => r.toLocalization())
          : [];
        const scores = await searchVector(vectorStore(), vector, examples, constraints);
        return runVectorQuery(session, constraints, { scores, limit: vector.limit }, { signal });
      }
      return runQuery(session, constraints, limit, offset, { previousTotal, signal });
    },

    balance: (constraints: Constraint[]): Promise<ConceptBalance[]> => trainingBalance(backend().m3.annosaurus, constraints),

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

