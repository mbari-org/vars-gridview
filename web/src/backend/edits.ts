// The edit API the server used to serve (edit routes of server/app.py), now
// run in the browser against Annosaurus. Each returns the shape
// web/src/api/types.ts has for that endpoint, and refuses a request with
// BackendError and the status the server used.

import type { Box, Failure, Localization, MutationResult, RepairResult, Restored } from "@/api/types";
import { AnnotationService } from "./annotations";
import { BoundingBoxAssociation, BoxDataError } from "./association";
import { History, newChange, type Change } from "./history";
import { loadIdentities } from "./identity";
import { setIdentities, setLinks } from "./linkWrites";
import { IDENTITY_LINK, POPULATION_LINK } from "./links";
import { M3Error } from "./m3";
import {
  AnnotationOperations,
  type CreateSpec,
  ConflictError,
  emptyResult,
  UnknownConceptError,
  UpstreamError,
  errorText,
  type BulkResult,
  type EditStep,
} from "./operations";
import type { LocalizationRecord } from "./records";
import { BackendError, type Session } from "./session";
import { repairBox } from "./skips";
import { formatIso } from "./time";
import { parseUuid } from "./values";

/** POST /localizations/delete-plan reply. */
export interface DeletePlan {
  dangling_observations: number;
}

const NOT_LOADED = "Not loaded; run the query again";
const NONE_LOADED = "None of those boxes are loaded; run the query again";
const POPULATION_VALUE = /^[1-9][0-9]{0,5}$/;

// Session state the edits keep: undo history and a queue, so one session's
// edits run one at a time (the server's edit lock).
interface EditState {
  history: History;
  tail: Promise<unknown>;
}

const states = new WeakMap<Session, EditState>();

function stateOf(session: Session): EditState {
  let state = states.get(session);
  if (!state) states.set(session, (state = { history: new History(), tail: Promise.resolve() }));
  return state;
}

/** The session's undo history. */
export const historyOf = (session: Session): History => stateOf(session).history;

/** Run *fn* after the session's earlier edits finish. */
function locked<T>(session: Session, fn: () => Promise<T>): Promise<T> {
  const state = stateOf(session);
  const run = state.tail.then(fn, fn);
  state.tail = run.catch(() => undefined);
  return run;
}

function operations(session: Session): AnnotationOperations {
  return new AnnotationOperations(new AnnotationService(session.m3.annosaurus, session.username), session.kb);
}

/** Record a change in the activity log; never fails the edit. */
function report(session: Session, action: string, boxes: string[], detail = ""): void {
  if (!session.report || !boxes.length) return;
  const unique = [...new Set(boxes)];
  const warn = (error: unknown) => console.warn(`Could not record ${action} in the activity log:`, error);
  try {
    const pending = session.report(action, unique, detail);
    if (pending) pending.catch(warn);
  } catch (error) {
    warn(error);
  }
}

/** Turn upstream failures into 502s, as the server's _upstream did. */
async function upstream<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof M3Error) throw new BackendError(502, `VARS request failed: ${error.message}`);
    if (error instanceof UpstreamError) throw new BackendError(502, error.message);
    throw error;
  }
}

/** Validated selection UUIDs (lowercase). */
function selection(uuids: string[]): string[] {
  if (!uuids?.length) throw new BackendError(422, "Choose at least one box");
  return uuids.map(uuid);
}

function uuid(value: string): string {
  try {
    return parseUuid(String(value));
  } catch {
    throw new BackendError(422, `Not a UUID: ${value}`);
  }
}

/** Checks a box as the server's Box schema did. */
function checkBox(box: Box): Box {
  const data = { x: box?.x, y: box?.y, width: box?.width, height: box?.height };
  try {
    BoundingBoxAssociation.validateData(data);
  } catch (error) {
    throw new BackendError(422, errorText(error));
  }
  return data;
}

const blankIsNull = (value: string | null | undefined): string | null => value?.trim() || null;

function emptyMutation(fields: Partial<MutationResult> = {}): MutationResult {
  return {
    created: [],
    updated: [],
    deleted: [],
    restored: [],
    failures: [],
    concept_remapped: null,
    identities: {},
    populations: {},
    change: null,
    ...fields,
  };
}

async function canonical(ops: AnnotationOperations, concept: string): Promise<string> {
  try {
    return await upstream(() => ops.canonicalConcept(concept));
  } catch (error) {
    if (error instanceof UnknownConceptError) throw new BackendError(422, error.message);
    throw error;
  }
}

async function checkPart(session: Session, part: string): Promise<void> {
  if (!(await upstream(() => session.kb.getParts())).includes(part)) {
    throw new BackendError(422, `'${part}' is not a known part`);
  }
}

/**
 * The client's view of an operation's outcome: every edited box (failed
 * ones too, rolled back, so the client resyncs) plus loaded boxes on the
 * same observations, whose concept changed with them.
 */
function respond(session: Session, records: LocalizationRecord[], result: BulkResult, missing: string[] = []): MutationResult {
  const failures: Failure[] = [...result.failures].map(([u, error]) => ({ uuid: u, error }));
  failures.push(...missing.map((u) => ({ uuid: u, error: NOT_LOADED })));
  // Deleted here, or found deleted by someone else when reloading.
  const deleted = records.filter((r) => r.association.deleted).map((r) => r.association.uuid);
  for (const u of deleted) session.registry.discard(u);

  const changed = new Map<string, LocalizationRecord>();
  for (const r of records) if (!r.association.deleted) changed.set(r.association.uuid, r);
  for (const record of [...changed.values()]) {
    const observation = record.association.observation;
    for (const sibling of session.registry.onObservation(observation.uuid)) {
      if (sibling.association.deleted) continue;
      sibling.association.observation.concept = observation.concept;
      if (!changed.has(sibling.association.uuid)) changed.set(sibling.association.uuid, sibling);
    }
  }
  return emptyMutation({ updated: [...changed.values()].map((r) => r.toLocalization()), deleted, failures });
}

/** Apply an operation to loaded boxes, record it for undo and report it. */
async function edit(
  session: Session,
  uuids: string[],
  apply: (associations: BoundingBoxAssociation[]) => Promise<BulkResult>,
  action: string,
  detail = "",
  deleteDangling = false,
): Promise<MutationResult> {
  const { found: records, missing } = session.registry.records(uuids);
  const result = await locked(session, () => apply(records.map((r) => r.association)));
  const response = respond(session, records, result, missing);
  const byUuid = new Map(records.map((r) => [r.association.uuid, r]));
  const history = historyOf(session);
  if (result.deletion?.associations.length) {
    const deletion = result.deletion;
    response.change = history.add(
      newChange("delete", {
        records: new Map(deletion.associations.map((a) => [a.uuid, byUuid.get(a.uuid)!])),
        deletion,
        deleteDangling,
      }),
    );
  } else if (result.steps.length) {
    response.change = history.add(
      newChange("edit", {
        records: new Map(result.steps.map((s) => [s.association.uuid, byUuid.get(s.association.uuid)!])),
        steps: result.steps,
      }),
    );
  }
  // Only boxes the edit changed; setting a value a box already had is no change.
  const changed = result.deletion ? result.deletion.associations.map((a) => a.uuid) : result.steps.map((s) => s.association.uuid);
  report(session, action, changed, detail);
  return response;
}

// Edits

/** Where a new box on a frame goes: any box on the frame knows its moment,
 * video and image. */
function frameSpec(template: LocalizationRecord) {
  const imageReference = template.association.imageReferenceUuid;
  return {
    imagedMomentUuid: template.association.observation.imagedMomentUuid,
    videoReferenceUuid: template.video.video_reference_uuid ?? null,
    recordedTimestamp: template.recordedTimestamp != null ? formatIso(template.recordedTimestamp) : null,
    elapsedTimeMillis: template.video.elapsed_time_millis ?? null,
    imageExtra: template.isImage && imageReference ? { image_reference_uuid: imageReference } : {},
    group: template.association.observation.group || null,
  };
}

function frameTemplate(session: Session, sourceId: string): LocalizationRecord {
  const onFrame = session.registry.onSource(sourceId);
  if (!onFrame.length) throw new BackendError(404, "Unknown frame; run the query again");
  return onFrame[0];
}

/** New boxes as new observations on a frame, registered and undoable as one change. */
async function createOnFrame(
  session: Session,
  template: LocalizationRecord,
  specs: CreateSpec[],
): Promise<{ records: LocalizationRecord[]; missing: number; change: string | null }> {
  const ops = operations(session);
  return locked(session, async () => {
    let created: (BoundingBoxAssociation | null)[];
    try {
      ({ created } = await upstream(() => ops.createMany(specs)));
    } catch (error) {
      if (error instanceof BoxDataError) throw new BackendError(422, error.message);
      throw error;
    }
    // New observations: no identity or group yet.
    const records = created
      .filter((a): a is BoundingBoxAssociation => a !== null)
      .map((association) =>
        template.with({ association, generation: session.registry.generation, identity: null, population: null }),
      );
    for (const record of records) session.registry.add(record);
    const change = records.length
      ? historyOf(session).add(newChange("create", { records: new Map(records.map((r) => [r.association.uuid, r])) }))
      : null;
    return { records, missing: created.length - records.length, change };
  });
}

/** POST /localizations: draw a new box on a loaded frame, as a new observation. */
export async function createBox(
  session: Session,
  body: { source_id: string; concept: string; part?: string | null; box: Box },
): Promise<MutationResult> {
  if (!body.concept) throw new BackendError(422, "Choose a concept");
  const box = checkBox(body.box);
  const template = frameTemplate(session, body.source_id);
  const concept = await canonical(operations(session), body.concept);
  const part = body.part || "self";
  if (part !== "self") await checkPart(session, part);
  const { imageExtra, ...where } = frameSpec(template);
  const { records, change } = await createOnFrame(session, template, [
    { ...where, concept, part, box, extra: Object.keys(imageExtra).length ? imageExtra : null },
  ]);
  if (!records.length) throw new BackendError(502, "Annosaurus did not return the new box");
  report(session, "draw", [records[0].association.uuid], concept);
  return emptyMutation({
    created: [records[0].toLocalization()],
    change,
    concept_remapped: concept !== body.concept ? { requested: body.concept, canonical: concept } : null,
  });
}

/** Accepted object proposals on a loaded frame: new observations left
 * unverified for review, with the detector and its confidence in each box. */
export async function createProposals(
  session: Session,
  body: { source_id: string; generator: string; boxes: { box: Box; concept: string; confidence: number }[] },
): Promise<MutationResult> {
  if (!body.boxes.length) throw new BackendError(422, "No proposals to accept");
  const boxes = body.boxes.map((b) => {
    if (!b.concept) throw new BackendError(422, "Every proposal needs a label");
    return { ...b, box: checkBox(b.box) };
  });
  const template = frameTemplate(session, body.source_id);
  const ops = operations(session);
  const names = [...new Set(boxes.map((b) => b.concept))];
  const canon = new Map(await Promise.all(names.map(async (n) => [n, await canonical(ops, n)] as const)));
  const { imageExtra, ...where } = frameSpec(template);
  const { records, missing, change } = await createOnFrame(
    session,
    template,
    boxes.map((b) => ({
      ...where,
      concept: canon.get(b.concept)!,
      part: "self",
      box: b.box,
      extra: { ...imageExtra, generator: body.generator, confidence: Math.round(b.confidence * 1e4) / 1e4 },
      verified: false,
    })),
  );
  const uuids = records.map((r) => r.association.uuid);
  report(session, "propose", uuids, body.generator);
  return emptyMutation({
    created: records.map((r) => r.toLocalization()),
    change,
    failures: missing ? [{ uuid: "", error: `Annosaurus did not return ${missing} of the new boxes` }] : [],
  });
}

/** POST /localizations/label: set concept and/or part, verifying each box. */
export async function label(
  session: Session,
  body: { uuids: string[]; concept?: string | null; part?: string | null },
): Promise<MutationResult> {
  const uuids = selection(body.uuids);
  const requested = blankIsNull(body.concept);
  const part = blankIsNull(body.part);
  if (requested === null && part === null) throw new BackendError(422, "Choose a concept or a part");
  const ops = operations(session);
  let concept: string | null = null;
  let remap: MutationResult["concept_remapped"] = null;
  if (requested !== null) {
    concept = await canonical(ops, requested);
    if (concept !== requested) remap = { requested, canonical: concept };
  }
  if (part !== null) await checkPart(session, part);
  const detail = [concept, part].filter(Boolean).join(" / ");
  const result = await edit(session, uuids, (a) => ops.label(a, concept, part), "label", detail);
  result.concept_remapped = remap;
  return result;
}

/** POST /localizations/verify */
export async function verify(session: Session, body: { uuids: string[]; verified: boolean }): Promise<MutationResult> {
  const uuids = selection(body.uuids);
  const ops = operations(session);
  return edit(session, uuids, (a) => ops.setVerified(a, body.verified), body.verified ? "verify" : "unverify");
}

/** POST /localizations/training */
export async function training(session: Session, body: { uuids: string[]; training: boolean }): Promise<MutationResult> {
  const uuids = selection(body.uuids);
  const ops = operations(session);
  return edit(session, uuids, (a) => ops.setTraining(a, body.training), body.training ? "train" : "untrain");
}

/** POST /localizations/verify-train */
export async function verifyTrain(session: Session, body: { uuids: string[] }): Promise<MutationResult> {
  const uuids = selection(body.uuids);
  const ops = operations(session);
  return edit(session, uuids, (a) => ops.verifyAndTrain(a), "verify-train");
}

/** PUT /localizations/{uuid}/box: move or resize one box. */
export async function moveBox(session: Session, boxUuid: string, body: Box): Promise<MutationResult> {
  const box = checkBox(body);
  const ops = operations(session);
  return edit(session, [uuid(boxUuid)], (a) => (a.length ? ops.updateBox(a[0], box) : Promise.resolve(emptyResult())), "move");
}

/** POST /localizations/delete-plan: how many observations a delete would empty. */
export async function deletePlan(session: Session, body: { uuids: string[] }): Promise<DeletePlan> {
  const { found } = session.registry.records(selection(body.uuids));
  const dangling = await upstream(() => operations(session).planDelete(found.map((r) => r.association)));
  return { dangling_observations: dangling.size };
}

/** POST /localizations/delete */
export async function deleteBoxes(
  session: Session,
  body: { uuids: string[]; delete_dangling_observations?: boolean },
): Promise<MutationResult> {
  const uuids = selection(body.uuids);
  const ops = operations(session);
  const dangling = Boolean(body.delete_dangling_observations);
  return upstream(() => edit(session, uuids, (a) => ops.delete(a, dangling), "delete", "", dangling));
}

/** POST /skipped/repair: save the corrected box for skipped boxes the query found fixable. */
export async function repairSkipped(session: Session, body: { uuids: string[] }): Promise<RepairResult> {
  const uuids = [...new Set(selection(body.uuids))];
  const ops = operations(session);
  return locked(session, async () => {
    const result: RepairResult = { repaired: [], failures: [] };
    for (const u of uuids) {
      const known = session.registry.repairable(u);
      if (!known) {
        result.failures.push({ uuid: u, error: "Not fixable here; run the query again" });
        continue;
      }
      const fixed = repairBox(known.linkValue);
      try {
        if (fixed === null) throw new ConflictError("No safe fix");
        await ops.replaceBoxData(known.observationUuid, u, known.linkValue, fixed);
      } catch (error) {
        const prefix = error instanceof M3Error ? "VARS: " : "";
        result.failures.push({ uuid: u, error: `${prefix}${errorText(error)}` });
        continue;
      }
      session.registry.repaired(u);
      result.repaired.push(u);
    }
    return result;
  });
}

// Identity references and population quantities

function linkFailures(
  records: LocalizationRecord[],
  failures: Map<string, string>,
  missing: string[],
): Failure[] {
  return [
    ...records
      .filter((r) => failures.has(r.association.observation.uuid))
      .map((r) => ({ uuid: r.association.uuid, error: failures.get(r.association.observation.uuid)! })),
    ...missing.map((u) => ({ uuid: u, error: NOT_LOADED })),
  ];
}

/** Keep loaded boxes' identity or group in step with VARS. */
function rememberLinks(session: Session, link: string, values: Record<string, string | null>): void {
  const field = link === POPULATION_LINK ? "population" : "identity";
  for (const [observation, value] of Object.entries(values)) {
    for (const record of session.registry.onObservation(observation)) record[field] = value;
  }
}

const uniqueObservations = (records: LocalizationRecord[]) => [...new Set(records.map((r) => r.association.observation.uuid))];

/** POST /localizations/identity: mark boxes' observations as one individual (or unmark them). */
export async function setIdentity(
  session: Session,
  body: { uuids: string[]; value?: string | null; new?: boolean },
): Promise<MutationResult> {
  if (body.value != null && body.value.length > 64) throw new BackendError(422, "An identity is at most 64 characters");
  const { found: records, missing } = session.registry.records(selection(body.uuids));
  if (!records.length) throw new BackendError(404, NONE_LOADED);
  const sequences = new Set(records.map((r) => r.video.video_sequence_name ?? null));
  if (sequences.size !== 1 || sequences.has(null)) {
    throw new BackendError(422, "Identity numbers belong to one dive; choose boxes from a single dive");
  }
  const ops = operations(session);
  const { value, result, steps, change } = await locked(session, async () => {
    let value = blankIsNull(body.value);
    if (body.new) {
      const dive = await upstream(() => loadIdentities(session.m3.annosaurus, [...sequences][0]!));
      value = String(dive.nextNumber());
    }
    const observations = uniqueObservations(records);
    const result = await setIdentities(ops.annotations, new Map(observations.map((o) => [o, value])));
    const steps = changedSteps(result.changed);
    const change = steps.length ? historyOf(session).add(newChange("identity", { identities: steps })) : null;
    return { value, result, steps, change };
  });
  const changedObs = new Set(steps.map(([o]) => o));
  report(
    session,
    "identity",
    records.filter((r) => changedObs.has(r.association.observation.uuid)).map((r) => r.association.uuid),
    value ? `#${value}` : "unlinked",
  );
  const identities = Object.fromEntries([...result.changed].map(([o, [, after]]) => [o, after]));
  rememberLinks(session, IDENTITY_LINK, identities);
  return emptyMutation({ identities, failures: linkFailures(records, result.failures, missing), change });
}

/** POST /localizations/population: mark boxes as drawn around a group of N (999: a bunch), or not. */
export async function setPopulation(
  session: Session,
  body: { uuids: string[]; value?: string | null },
): Promise<MutationResult> {
  const value = body.value ?? null;
  if (value !== null && !POPULATION_VALUE.test(value)) throw new BackendError(422, "A group size is a whole number from 1");
  const { found: records, missing } = session.registry.records(selection(body.uuids));
  if (!records.length) throw new BackendError(404, NONE_LOADED);
  const ops = operations(session);
  const observations = uniqueObservations(records);
  const { result, after, steps, change } = await locked(session, async () => {
    const result = await setLinks(ops.annotations, POPULATION_LINK, new Map(observations.map((o) => [o, value])));
    const after = Object.fromEntries([...result.changed].map(([o, [, a]]) => [o, a]));
    rememberLinks(session, POPULATION_LINK, after);
    const steps = changedSteps(result.changed);
    const change = steps.length ? historyOf(session).add(newChange("identity", { identities: steps, link: POPULATION_LINK })) : null;
    return { result, after, steps, change };
  });
  const changedObs = new Set(steps.map(([o]) => o));
  report(
    session,
    "group",
    records.filter((r) => changedObs.has(r.association.observation.uuid)).map((r) => r.association.uuid),
    value || "one",
  );
  return emptyMutation({ populations: after, failures: linkFailures(records, result.failures, missing), change });
}

function changedSteps(changed: Map<string, [string | null, string | null]>): [string, string | null, string | null][] {
  return [...changed].filter(([, [b, a]]) => b !== a).map(([o, [b, a]]) => [o, b, a]);
}

// Undo and redo: an edit swaps states; a delete and a create each undo with
// the other's action, so both come down to taking boxes away and bringing
// them back.

function changeFor(session: Session, id: string, undone: boolean): Change {
  const change = historyOf(session).get(id);
  if (!change) throw new BackendError(404, "That change is too old to undo");
  if (change.undone !== undone) throw new BackendError(409, change.undone ? "Already undone" : "Not undone");
  return change;
}

function recordsOf(session: Session, change: Change): LocalizationRecord[] {
  return [...change.records].map(([u, r]) => session.registry.record(u) ?? r);
}

async function swapStates(session: Session, change: Change, forward: boolean): Promise<MutationResult> {
  const ops = operations(session);
  const steps: EditStep[] = change.steps.map((step) => ({
    ...step,
    association: session.registry.record(step.association.uuid)?.association ?? step.association,
  }));
  const result = await upstream(() => (forward ? ops.reapply(steps) : ops.revert(steps)));
  // Only what moved is part of the change from now on.
  change.steps = steps.filter((s) => !result.failures.has(s.association.uuid));
  return respond(session, recordsOf(session, change), result);
}

async function takeAway(session: Session, change: Change, dangling: boolean): Promise<MutationResult> {
  const records = recordsOf(session, change);
  const result = await upstream(() => operations(session).delete(records.map((r) => r.association), dangling));
  change.deletion = result.deletion;
  change.records = new Map(result.deletion!.associations.map((a) => [a.uuid, change.records.get(a.uuid)!]));
  return respond(session, records, result);
}

async function bringBack(session: Session, change: Change): Promise<MutationResult> {
  const result = await upstream(() => operations(session).undelete(change.deletion!));
  const records: LocalizationRecord[] = [];
  const restored: Restored[] = [];
  for (const [oldUuid, assoc] of result.restored) {
    const record = change.records.get(oldUuid)!.with({ association: assoc, generation: session.registry.generation });
    session.registry.add(record);
    records.push(record);
    restored.push({ previous_uuid: oldUuid, localization: record.toLocalization() });
  }
  change.records = new Map(records.map((r) => [r.association.uuid, r]));
  const response = respond(session, records, result);
  const back = new Set(restored.map((r) => r.localization.uuid));
  response.updated = response.updated.filter((u: Localization) => !back.has(u.uuid));
  response.restored = restored;
  return response;
}

async function swapIdentities(session: Session, change: Change, forward: boolean): Promise<MutationResult> {
  const values = new Map(change.identities.map(([o, before, after]) => [o, forward ? after : before]));
  const result = await upstream(() => setLinks(operations(session).annotations, change.link, values));
  const done = Object.fromEntries([...values].filter(([o]) => !result.failures.has(o)));
  const failures = [...result.failures].map(([o, error]) => ({ uuid: o, error }));
  rememberLinks(session, change.link, done);
  return change.link === POPULATION_LINK ? emptyMutation({ populations: done, failures }) : emptyMutation({ identities: done, failures });
}

function logTravel(session: Session, action: "undo" | "redo", change: Change, response: MutationResult): void {
  let boxes: string[];
  let what: string;
  if (change.kind === "identity") {
    const observations = new Set([...Object.keys(response.identities ?? {}), ...Object.keys(response.populations ?? {})]);
    boxes = [...observations].flatMap((o) => session.registry.onObservation(o).map((r) => r.association.uuid));
    what = change.link === POPULATION_LINK ? "group" : "identity";
  } else {
    boxes = [
      ...response.updated.map((u) => u.uuid),
      ...response.created.map((u) => u.uuid),
      ...response.restored.map((r) => r.localization.uuid),
      ...response.deleted,
    ];
    what = change.kind;
  }
  report(session, action, boxes, what);
}

async function travel(session: Session, id: string, forward: boolean): Promise<MutationResult> {
  const { change, response } = await locked(session, async () => {
    const change = changeFor(session, id, forward);
    let response: MutationResult;
    if (change.kind === "identity") response = await swapIdentities(session, change, forward);
    else if (change.kind === "edit") response = await swapStates(session, change, forward);
    // Undoing a create or redoing a delete takes boxes away; the opposite brings them back.
    else if ((change.kind === "delete") === forward) response = await takeAway(session, change, forward ? change.deleteDangling : true);
    else response = await bringBack(session, change);
    change.undone = !forward;
    return { change, response };
  });
  logTravel(session, forward ? "redo" : "undo", change, response);
  response.change = id;
  return response;
}

/** POST /history/{id}/undo */
export async function undo(session: Session, changeId: string): Promise<MutationResult> {
  return travel(session, changeId, false);
}

/** POST /history/{id}/redo */
export async function redo(session: Session, changeId: string): Promise<MutationResult> {
  return travel(session, changeId, true);
}
