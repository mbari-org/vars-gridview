// Bulk edits of boxes (port of services/annotation_operations.py).
//
// Each edit first reloads the box from Annosaurus, since a push writes the
// whole box record: editing a stale copy would undo someone else's change.
// A failed push rolls the box back to what the server still has.
//
// Every change records each box's before and after state (and, for deletes,
// enough to recreate them), so it can be undone and redone. Undo and redo
// only touch boxes nobody has changed since.
//
// Observations are worked on in parallel; boxes of one observation share
// its concept, so they are handled in order by one worker.

import type { Box } from "@/api/types";
import { newId } from "@/lib/browser";
import {
  AnnotationService,
  BOX_LINK_NAME,
  type LinkSpec,
  type RawAssociation,
  type RawMoment,
  type RawObservation,
} from "./annotations";
import { BOX_KEYS, BoundingBoxAssociation, BoxDataError, jsonEqual, Observation, type BoxData } from "./association";
import type { KnowledgeBaseService } from "./knowledgeBase";
import { M3Error } from "./m3";
import { pyJsonDumps } from "./pyjson";
import { settleLimit } from "./pool";
import { parseIso } from "./time";
import { parseUuid } from "./values";

export const DELETED_ELSEWHERE = "Deleted by someone else";
export const CHANGED_ELSEWHERE = "Changed by someone else since";

/** A concept the knowledge base does not know. */
export class UnknownConceptError extends Error {}

/** A box is not in the state an edit expects (changed or deleted elsewhere). */
export class ConflictError extends Error {}

/** Annosaurus did not do or return what was asked (a 502 at the API). */
export class UpstreamError extends Error {}

/** Everything an edit can change on one box. */
export interface BoxState {
  concept: string;
  observer: string;
  toConcept: string;
  data: BoxData;
}

export function boxState(assoc: BoundingBoxAssociation): BoxState {
  return { concept: assoc.concept, observer: assoc.observation.observer, toConcept: assoc.part, data: assoc.data };
}

/** Equal apart from the observer, which every concept edit rewrites. */
export function sameContent(a: BoxState, b: BoxState): boolean {
  return a.concept === b.concept && a.toConcept === b.toConcept && jsonEqual(a.data, b.data);
}

/** One box's state before and after an edit. */
export interface EditStep {
  association: BoundingBoxAssociation;
  before: BoxState;
  after: BoxState;
}

/** An observation deleted whole, with what is needed to recreate it. */
export interface DeletedObservation {
  observation: RawObservation;
  imagedMoment: RawMoment;
}

/** What a delete removed. */
export interface Deletion {
  /** Boxes deleted, in request order. */
  associations: BoundingBoxAssociation[];
  /** Server record of each box deleted on its own, by UUID. */
  links: Map<string, LinkSpec>;
  /** Observations deleted whole, by UUID. */
  observations: Map<string, DeletedObservation>;
}

export const newDeletion = (): Deletion => ({ associations: [], links: new Map(), observations: new Map() });

/** Outcome of a bulk operation. */
export interface BulkResult {
  /** Boxes whose change reached the server. */
  succeeded: BoundingBoxAssociation[];
  /** Error message per box UUID that failed. */
  failures: Map<string, string>;
  /** Before and after state of each box that actually changed. */
  steps: EditStep[];
  /** For deletes, what was removed. */
  deletion: Deletion | null;
  /** For undone deletes, the recreated box per old UUID. */
  restored: Map<string, BoundingBoxAssociation>;
}

export const emptyResult = (fields: Partial<BulkResult> = {}): BulkResult => ({
  succeeded: [],
  failures: new Map(),
  steps: [],
  deletion: null,
  restored: new Map(),
  ...fields,
});

/** Change a box locally; may return an observer to record, or throw ConflictError to skip it. */
export type Mutation = (assoc: BoundingBoxAssociation) => string | null | void;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const statusOf = (error: unknown): number | null => (error instanceof M3Error ? error.status : null);

/** New observation with one box: where it goes and what it is. */
export interface CreateSpec {
  imagedMomentUuid: string;
  videoReferenceUuid?: string | null;
  recordedTimestamp?: string | null;
  elapsedTimeMillis?: number | null;
  /** Must already be canonical; see canonicalConcept(). */
  concept: string;
  part?: string | null;
  box: Box;
  /** More keys for the box JSON (image_reference_uuid for still images,
   * a proposal's generator and confidence). */
  extra?: Record<string, unknown> | null;
  group?: string | null;
  /** Verified by the current user (the default), or left for review. */
  verified?: boolean;
}

const pickBox = (box: Box): Record<string, unknown> =>
  Object.fromEntries(BOX_KEYS.filter((k) => k in box).map((k) => [k, box[k]]));

/** Label, verify, flag, resize and delete boxes in bulk. */
export class AnnotationOperations {
  constructor(
    readonly annotations: AnnotationService,
    private readonly kb: Pick<KnowledgeBaseService, "getConceptName">,
    private readonly maxWorkers = 8,
  ) {}

  /** Username recorded as observer and verifier. */
  get observer(): string {
    return this.annotations.observer;
  }

  /**
   * The knowledge base's name for *concept* (resolves aliases).
   *
   * @throws UnknownConceptError if the knowledge base does not know it.
   */
  async canonicalConcept(concept: string): Promise<string> {
    const name = await this.kb.getConceptName(concept);
    if (!name) throw new UnknownConceptError(`'${concept}' is not in the knowledge base`);
    return name;
  }

  // Mutations

  /** Set concept and/or part (null leaves it) and verify each box; *concept* must be canonical. */
  label(associations: BoundingBoxAssociation[], concept: string | null, part: string | null): Promise<BulkResult> {
    return this.mutateAndPush(associations, (a) => a.setVerifiedConcept(concept, part, this.observer));
  }

  setVerified(associations: BoundingBoxAssociation[], verified: boolean): Promise<BulkResult> {
    return this.mutateAndPush(associations, (a) => (verified ? a.verify(this.observer) : a.unverify()));
  }

  setTraining(associations: BoundingBoxAssociation[], training: boolean): Promise<BulkResult> {
    return this.mutateAndPush(associations, (a) => (training ? a.markForTraining() : a.unmarkForTraining()));
  }

  verifyAndTrain(associations: BoundingBoxAssociation[]): Promise<BulkResult> {
    return this.mutateAndPush(associations, (a) => {
      a.verify(this.observer);
      a.markForTraining();
    });
  }

  /**
   * Move or resize one box.
   *
   * @throws BoxDataError (before any request) if *box* is not a valid box.
   */
  async updateBox(association: BoundingBoxAssociation, box: Box): Promise<BulkResult> {
    const data = pickBox(box);
    BoundingBoxAssociation.validateData(data);
    return this.mutateAndPush([association], (a) => a.updateData(data));
  }

  /** Put boxes back to their before state (undo). */
  revert(steps: EditStep[]): Promise<BulkResult> {
    return this.restoreStates(steps.map((s) => [s.association, s.after, s.before]));
  }

  /** Put boxes back to their after state (redo). */
  reapply(steps: EditStep[]): Promise<BulkResult> {
    return this.restoreStates(steps.map((s) => [s.association, s.before, s.after]));
  }

  /**
   * Save *data* as a box's JSON if nobody changed it since it was read; for
   * boxes too broken to load as associations.
   *
   * @throws BoxDataError if *data* is not a valid box.
   * @throws ConflictError if the box is gone or its JSON changed.
   * @throws M3Error on any Annosaurus error.
   */
  async replaceBoxData(observationUuid: string, associationUuid: string, expectedLinkValue: string, data: Record<string, unknown>): Promise<void> {
    BoundingBoxAssociation.validateData(data);
    const observation = await this.annotations.getObservation(observationUuid);
    const current = boxesOf(observation).get(associationUuid.toLowerCase());
    if (!current) throw new ConflictError(DELETED_ELSEWHERE);
    if ((current.link_value || "") !== expectedLinkValue) throw new ConflictError(CHANGED_ELSEWHERE);
    await this.annotations.updateBoxData(associationUuid, data);
  }

  /**
   * Add a new observation with one box to an existing imaged moment.
   *
   * @throws BoxDataError if the box is not valid.
   * @throws M3Error on any Annosaurus error.
   * @throws UpstreamError if Annosaurus did not return the new box.
   */
  async create(spec: CreateSpec): Promise<BoundingBoxAssociation> {
    const { created } = await this.createMany([spec]);
    if (!created[0]) throw new UpstreamError("Annosaurus did not return the new box");
    return created[0];
  }

  /**
   * Add new observations, one box each, in one request. Boxes are verified
   * by the current user unless a spec says otherwise.
   *
   * @returns The new boxes in spec order, null where Annosaurus did not
   *   return one.
   * @throws BoxDataError if any box is not valid (nothing is sent).
   * @throws M3Error on any Annosaurus error.
   */
  async createMany(specs: CreateSpec[]): Promise<{ created: (BoundingBoxAssociation | null)[] }> {
    // Annosaurus's bulk create keeps a moment's new observations in a set
    // keyed by concept, observer and observation timestamp, so look-alikes
    // in one request would collapse into one: give each its own millisecond.
    const start = Date.now();
    const prepared = specs.map((spec, i) => {
      const now = new Date(start + i).toISOString();
      const data: Record<string, unknown> = { ...pickBox(spec.box), ...(spec.extra ?? {}) };
      if (spec.verified !== false) data.verifier = this.observer;
      BoundingBoxAssociation.validateData(data);
      const payload: Record<string, unknown> = {
        imaged_moment_uuid: spec.imagedMomentUuid,
        concept: spec.concept,
        observer: this.observer,
        observation_timestamp: now,
        associations: [
          { link_name: BOX_LINK_NAME, to_concept: spec.part || "self", link_value: pyJsonDumps(data), mime_type: "application/json" },
        ],
      };
      const optional: Record<string, unknown> = {
        video_reference_uuid: spec.videoReferenceUuid ? String(spec.videoReferenceUuid) : null,
        recorded_timestamp: spec.recordedTimestamp ?? null,
        elapsed_time_millis: spec.elapsedTimeMillis ?? null,
        group: spec.group ?? null,
      };
      for (const [k, v] of Object.entries(optional)) if (v != null) payload[k] = v;
      return { spec, data, payload, now };
    });
    if (!prepared.length) return { created: [] };
    const returned = (await this.annotations.createAnnotations(prepared.map((p) => p.payload))) ?? [];
    // Annosaurus ignores UUIDs sent on create; find each new one by content,
    // and match each returned observation once.
    const pool = [...returned];
    const created = prepared.map(({ spec, data, now }) => {
      const remote = findCreated(pool, { concept: spec.concept, observer: this.observer, timestamp: now, boxes: [data] });
      const match = remote ? matchBox(remote, null, data) : null;
      if (!remote || !match) return null;
      const at = remote.uuid ? pool.findIndex((o) => o.observation_uuid === remote.uuid) : -1;
      if (at >= 0) pool.splice(at, 1);
      const observation = new Observation({
        uuid: remote.uuid ? String(remote.uuid) : newId(),
        concept: spec.concept,
        observer: this.observer,
        group: spec.group || "",
        imagedMomentUuid: spec.imagedMomentUuid,
        observationTimestamp: now,
      });
      return new BoundingBoxAssociation(String(match.uuid), JSON.parse(match.link_value || "{}"), observation, match.to_concept || "self");
    });
    return { created };
  }

  // Deletes

  /**
   * Observations that would be left with no boxes after deleting these.
   *
   * @throws UpstreamError if any observation could not be inspected.
   */
  async planDelete(associations: BoundingBoxAssociation[]): Promise<Set<string>> {
    const loaded = await this.loadObservations(associations);
    const failures = [...loaded]
      .filter(([, o]) => !o.ok && statusOf(o.error) !== 404)
      .map(([uuid, o]) => `${uuid}: ${errorText((o as { error: unknown }).error)}`);
    if (failures.length) throw new UpstreamError(`Could not inspect observations before deleting:\n${failures.join("\n")}`);
    return dangling(associations, loaded);
  }

  /**
   * Delete boxes, in two requests at most. With *deleteDanglingObservations*,
   * observations left without boxes are deleted whole. The result's
   * deletion holds what undelete() needs.
   */
  async delete(associations: BoundingBoxAssociation[], deleteDanglingObservations = false): Promise<BulkResult> {
    const deletion = newDeletion();
    const result = emptyResult({ deletion });
    const loaded = await this.loadObservations(associations);
    for (const [k, v] of sync(associations, loaded)) result.failures.set(k, v);
    let live = associations.filter((a) => !result.failures.has(a.uuid));
    const whole = deleteDanglingObservations ? dangling(live, loaded) : new Set<string>();

    // Recreating a whole observation needs its imaged moment's details.
    const moments = await this.parallel(
      (uuid: string) => {
        const observation = valueOf(loaded.get(uuid));
        const moment = observation?.imaged_moment_uuid || live.find((a) => a.observation.uuid === uuid)!.observation.imagedMomentUuid;
        return this.annotations.getImagedMoment(moment);
      },
      [...whole].sort(),
    );
    for (const [uuid, moment] of moments) {
      if (!moment.ok) {
        whole.delete(uuid);
        for (const assoc of live) {
          if (assoc.observation.uuid === uuid) result.failures.set(assoc.uuid, `Could not prepare undo: ${errorText(moment.error)}`);
        }
      } else {
        deletion.observations.set(uuid, { observation: valueOf(loaded.get(uuid))!, imagedMoment: moment.value });
      }
    }
    live = live.filter((a) => !result.failures.has(a.uuid));

    const alone = live.filter((a) => !whole.has(a.observation.uuid));
    const all = live.filter((a) => whole.has(a.observation.uuid));
    const batches: [BoundingBoxAssociation[], () => Promise<void>][] = [
      [alone, () => this.annotations.deleteAssociations(alone.map((a) => a.uuid))],
      [all, () => this.annotations.deleteObservations([...new Set(all.map((a) => a.observation.uuid))])],
    ];
    for (const [batch, call] of batches) {
      if (!batch.length) continue;
      try {
        await call();
      } catch (error) {
        for (const assoc of batch) {
          result.failures.set(assoc.uuid, errorText(error));
          deletion.observations.delete(assoc.observation.uuid);
        }
        continue;
      }
      for (const assoc of batch) {
        assoc.deleted = true;
        result.succeeded.push(assoc);
        deletion.associations.push(assoc);
        if (!whole.has(assoc.observation.uuid)) {
          deletion.links.set(assoc.uuid, remoteLink(valueOf(loaded.get(assoc.observation.uuid))!, assoc.uuid));
        }
      }
    }
    return result;
  }

  /**
   * Recreate what delete() removed. Annosaurus gives everything new UUIDs;
   * restored maps each old box UUID to the box now on the server.
   */
  async undelete(deletion: Deletion): Promise<BulkResult> {
    const result = emptyResult();
    const boxes = new Map(deletion.associations.map((a) => [a.uuid, a]));

    const recreateBox = async (uuid: string): Promise<BoundingBoxAssociation> => {
      const old = boxes.get(uuid)!;
      const link = deletion.links.get(uuid)!;
      const created = await this.annotations.createAssociation(old.observation.uuid, link);
      const data = JSON.parse(created.link_value || link.link_value || "{}");
      return new BoundingBoxAssociation(String(created.uuid), data, old.observation, created.to_concept || link.to_concept || "self");
    };
    for (const [uuid, outcome] of await this.parallel(recreateBox, [...deletion.links.keys()])) {
      if (!outcome.ok) {
        result.failures.set(uuid, `Could not restore: ${errorText(outcome.error)}`);
      } else {
        result.restored.set(uuid, outcome.value);
        result.succeeded.push(outcome.value);
      }
    }

    const recreateObservation = (uuid: string) => {
      const gone = deletion.observations.get(uuid)!;
      return this.annotations.createAnnotations([annotationPayload(gone.observation, gone.imagedMoment)]);
    };
    for (const [observationUuid, outcome] of await this.parallel(recreateObservation, [...deletion.observations.keys()])) {
      const members = deletion.associations.filter((a) => a.observation.uuid === observationUuid);
      if (!outcome.ok) {
        for (const assoc of members) result.failures.set(assoc.uuid, `Could not restore: ${errorText(outcome.error)}`);
        continue;
      }
      const gone = deletion.observations.get(observationUuid)!.observation;
      const remote = findCreated(outcome.value, {
        concept: gone.concept ?? "",
        observer: gone.observer ?? null,
        timestamp: gone.observation_timestamp ?? null,
        boxes: boxData(gone),
      });
      // One observation object for all its restored boxes, under its new UUID.
      let observation: Observation | null = null;
      for (const assoc of members) {
        const match = remote ? matchBox(remote, assoc.uuid, assoc.data) : null;
        if (!remote || !match) {
          result.failures.set(assoc.uuid, "Restored, but the box was not found");
          continue;
        }
        observation ??= withUuid(assoc.observation, remote.uuid ? String(remote.uuid) : assoc.observation.uuid);
        const restored = new BoundingBoxAssociation(String(match.uuid), JSON.parse(match.link_value || "{}"), observation, match.to_concept || "self");
        result.restored.set(assoc.uuid, restored);
        result.succeeded.push(restored);
      }
    }
    return result;
  }

  /**
   * Reload *associations* from Annosaurus, one request per observation.
   *
   * @returns an error per box that could not be reloaded, including ones
   *   someone else deleted (those are marked deleted).
   */
  async refresh(associations: BoundingBoxAssociation[]): Promise<Map<string, string>> {
    return sync(associations, await this.loadObservations(associations));
  }

  // Helpers

  /** Move each box from an expected state to a target state. */
  private restoreStates(plan: [BoundingBoxAssociation, BoxState, BoxState][]): Promise<BulkResult> {
    const targets = new Map(plan.map(([a, expected, target]) => [a.uuid, { expected, target }]));
    return this.mutateAndPush(
      plan.map(([a]) => a),
      (assoc) => {
        const { expected, target } = targets.get(assoc.uuid)!;
        if (!sameContent(boxState(assoc), expected)) throw new ConflictError(CHANGED_ELSEWHERE);
        assoc.applyState(target.concept, target.toConcept, target.data);
        return target.observer;
      },
    );
  }

  /** Reload, change and push each box. */
  private async mutateAndPush(associations: BoundingBoxAssociation[], mutate: Mutation): Promise<BulkResult> {
    const loaded = await this.loadObservations(associations);
    const result = emptyResult({ failures: sync(associations, loaded) });
    const groups = byObservation(associations.filter((a) => !result.failures.has(a.uuid)));

    const work = async (group: BoundingBoxAssociation[]): Promise<BulkResult> => {
      const part = emptyResult();
      for (const assoc of group) {
        const before = boxState(assoc);
        const snapshot = assoc.snapshot();
        let observer: string | null;
        try {
          const chosen = mutate(assoc);
          observer = typeof chosen === "string" && chosen ? chosen : null;
        } catch (error) {
          if (!(error instanceof ConflictError)) throw error;
          part.failures.set(assoc.uuid, error.message);
          continue;
        }
        try {
          await this.annotations.pushChanges(assoc, observer);
        } catch (error) {
          assoc.revertUnpushed(snapshot);
          part.failures.set(assoc.uuid, errorText(error));
          continue;
        }
        part.succeeded.push(assoc);
        const after = boxState(assoc);
        if (!sameContent(after, before)) part.steps.push({ association: assoc, before, after });
      }
      return part;
    };

    const order = new Map(associations.map((a, i) => [a.uuid, i]));
    for (const [, part] of await this.parallel(work, [...groups.values()], (g) => g[0].uuid)) {
      if (!part.ok) throw part.error; // a bug, not an upstream failure
      result.succeeded.push(...part.value.succeeded);
      for (const [k, v] of part.value.failures) result.failures.set(k, v);
      result.steps.push(...part.value.steps);
    }
    result.succeeded.sort((a, b) => order.get(a.uuid)! - order.get(b.uuid)!);
    result.steps.sort((a, b) => order.get(a.association.uuid)! - order.get(b.association.uuid)!);
    return result;
  }

  /** Fetch each distinct observation once; errors are returned, not thrown. */
  private loadObservations(associations: BoundingBoxAssociation[]): Promise<Map<string, Outcome<RawObservation>>> {
    const uuids = [...new Set(associations.map((a) => a.observation.uuid))];
    return this.parallel((uuid: string) => this.annotations.getObservation(uuid), uuids);
  }

  /** Run *fn* over *items* a few at a time; map each key to its outcome. */
  private async parallel<I, T>(
    fn: (item: I) => Promise<T>,
    items: I[],
    key: (item: I) => string = (item) => String(item),
  ): Promise<Map<string, Outcome<T>>> {
    const settled = await settleLimit(items, this.maxWorkers, async (item) => fn(item));
    return new Map(
      items.map((item, i) => {
        const s = settled[i];
        const outcome: Outcome<T> = s.status === "fulfilled" ? { ok: true, value: s.value } : { ok: false, error: s.reason };
        return [key(item), outcome];
      }),
    );
  }
}

const valueOf = <T>(outcome: Outcome<T> | undefined): T | null => (outcome?.ok ? outcome.value : null);

/** The observation's boxes by lowercase UUID. */
function boxesOf(observation: RawObservation): Map<string, RawAssociation> {
  return new Map(
    (observation.associations ?? []).filter((a) => a.link_name === BOX_LINK_NAME).map((a) => [String(a.uuid ?? "").toLowerCase(), a]),
  );
}

function byObservation(associations: BoundingBoxAssociation[]): Map<string, BoundingBoxAssociation[]> {
  const groups = new Map<string, BoundingBoxAssociation[]>();
  for (const assoc of associations) {
    const key = assoc.observation.uuid;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(assoc);
  }
  return groups;
}

/** Load the fetched server state into each box; return per-box failures. */
function sync(associations: BoundingBoxAssociation[], loaded: Map<string, Outcome<RawObservation>>): Map<string, string> {
  const failures = new Map<string, string>();
  for (const assoc of associations) {
    const outcome = loaded.get(assoc.observation.uuid)!;
    if (!outcome.ok) {
      if (statusOf(outcome.error) === 404) {
        assoc.deleted = true;
        failures.set(assoc.uuid, DELETED_ELSEWHERE);
      } else {
        failures.set(assoc.uuid, `Could not reload: ${errorText(outcome.error)}`);
      }
      continue;
    }
    const observation = outcome.value;
    const current = boxesOf(observation).get(assoc.uuid);
    if (!current) {
      assoc.deleted = true;
      failures.set(assoc.uuid, DELETED_ELSEWHERE);
      continue;
    }
    try {
      assoc.loadRemote(
        observation.concept ?? assoc.concept,
        current.to_concept || "self",
        JSON.parse(current.link_value || "{}"),
        observation.observer ?? null,
        observation.observation_timestamp ?? null,
      );
    } catch (error) {
      if (!(error instanceof BoxDataError) && !(error instanceof SyntaxError)) throw error;
      failures.set(assoc.uuid, `Server copy is not a valid box: ${error.message}`);
    }
  }
  return failures;
}

/** Observations whose boxes are all among *associations*. */
function dangling(associations: BoundingBoxAssociation[], loaded: Map<string, Outcome<RawObservation>>): Set<string> {
  const selected = new Set(associations.map((a) => a.uuid));
  const out = new Set<string>();
  for (const assoc of associations) {
    const observation = valueOf(loaded.get(assoc.observation.uuid));
    if (observation && [...boxesOf(observation).keys()].every((u) => selected.has(u))) out.add(assoc.observation.uuid);
  }
  return out;
}

function remoteLink(observation: RawObservation, uuid: string): LinkSpec {
  const link = boxesOf(observation).get(uuid)!;
  return {
    link_name: BOX_LINK_NAME,
    to_concept: link.to_concept || "self",
    link_value: link.link_value || "",
    mime_type: link.mime_type ?? null,
  };
}

const OBSERVATION_FIELDS = ["concept", "observer", "observation_timestamp", "group", "activity"] as const;
const MOMENT_FIELDS = ["video_reference_uuid", "timecode", "elapsed_time_millis", "recorded_timestamp"] as const;
const LINK_FIELDS = ["link_name", "to_concept", "link_value", "mime_type"] as const;

/** Bulk-create body that recreates *observation* as it was (no UUIDs; Annosaurus ignores them). */
export function annotationPayload(observation: RawObservation, moment: RawMoment): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const k of OBSERVATION_FIELDS) if (observation[k]) payload[k] = observation[k];
  for (const k of MOMENT_FIELDS) if (moment[k] != null) payload[k] = moment[k];
  payload.imaged_moment_uuid = moment.uuid || observation.imaged_moment_uuid;
  if (observation.duration_millis != null) payload.duration_millis = observation.duration_millis;
  payload.associations = (observation.associations ?? []).map((a) =>
    Object.fromEntries(LINK_FIELDS.filter((k) => a[k] != null).map((k) => [k, a[k]])),
  );
  // Annosaurus drops an imaged moment with its last observation when it has
  // no images; its ancillary data must then come back too.
  const alone = (moment.observations?.length ? moment.observations : [observation]).length <= 1;
  if (alone && !moment.image_references?.length && moment.ancillary_data) {
    payload.ancillary_data = structuredClone(moment.ancillary_data);
  }
  return payload;
}

/**
 * Find a just-created observation in a bulk-create reply. Annosaurus makes
 * its own UUIDs and replies with every observation on the moment, so the new
 * one is found by concept, observer, boxes and, among look-alikes, its time.
 */
export function findCreated(
  created: RawObservation[] | null | undefined,
  want: { concept: string; observer: string | null; timestamp: string | null; boxes: unknown[] },
): RawObservation | null {
  let matches = (created ?? []).filter((annotation) => {
    if (annotation.concept !== want.concept) return false;
    if ((annotation.observer || "") !== (want.observer || "")) return false;
    const have = boxData(annotation);
    return want.boxes.every((box) => have.some((h) => jsonEqual(h, box)));
  });
  if (want.timestamp && matches.length > 1) {
    const same = matches.filter((a) => sameInstant(a.observation_timestamp ?? null, want.timestamp));
    if (same.length) matches = same;
  }
  if (!matches.length) return null;
  const found = matches[matches.length - 1];
  return { ...found, uuid: found.observation_uuid };
}

function boxData(observation: RawObservation): unknown[] {
  const data: unknown[] = [];
  for (const a of observation.associations ?? []) {
    if (a.link_name !== BOX_LINK_NAME) continue;
    try {
      data.push(JSON.parse(a.link_value || "{}"));
    } catch {
      // not JSON; cannot match
    }
  }
  return data;
}

/** Equal to the second; Annosaurus may store less precision than sent. */
function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  try {
    return Math.abs(parseIso(a) - parseIso(b)) < 1_000_000;
  } catch {
    return false;
  }
}

/** The observation's box with this UUID, else one with this data. */
function matchBox(observation: RawObservation, uuid: string | null, data: unknown): RawAssociation | null {
  const boxes = (observation.associations ?? []).filter((a) => a.link_name === BOX_LINK_NAME);
  const byUuid = uuid ? boxes.find((b) => String(b.uuid ?? "").toLowerCase() === uuid) : undefined;
  if (byUuid) return byUuid;
  for (const box of boxes) {
    try {
      if (jsonEqual(JSON.parse(box.link_value || "{}"), data)) return box;
    } catch {
      // not JSON; cannot match
    }
  }
  return null;
}

function withUuid(observation: Observation, uuid: string): Observation {
  return new Observation({
    uuid: parseUuid(uuid),
    concept: observation.concept,
    observer: observation.observer,
    group: observation.group,
    imagedMomentUuid: observation.imagedMomentUuid,
    observationTimestamp: observation.observationTimestamp,
  });
}
