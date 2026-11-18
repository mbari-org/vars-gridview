import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { api, ApiError } from "@/api/client";
import type { Box, Localization, MutationResult } from "@/api/types";
import { newId } from "@/lib/browser";
import { MOD } from "@/lib/keys";
import { groupOf, labelOf, plural } from "@/lib/labels";
import * as P from "@/lib/predict";
import { usePrefs } from "@/stores/prefs";
import { type Removed, useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useIdentity } from "@/stores/identity";
import { useSession } from "@/stores/session";
import { useToasts } from "@/stores/toasts";

export type Dialog =
  | { kind: "label" }
  | { kind: "delete"; uuids: string[]; dangling: number | null; token: number }
  | { kind: "shortcuts" }
  | { kind: "skipped" }
  | { kind: "create"; sourceId: string; box: Box }
  /** Labeling an object proposal before it is accepted. */
  | { kind: "proposal"; key: string }
  | { kind: "settings" }
  | { kind: "identity" }
  | { kind: "activity" }
  | { kind: "balance" }
  | null;

/** What to do with observations a delete leaves without boxes. */
export type DanglingPolicy = "ask" | "keep" | "delete";

/** One undoable change, as this tab sees it. */
interface Entry {
  kind: "edit" | "delete" | "create" | "identity" | "population";
  summary: string;
  /** Server id; null until the server answers (or if nothing changed). */
  change: string | null;
  /** Edits: the boxes before and after. */
  before: Localization[];
  after: Localization[];
  /** Deletes and creates: the boxes taken away or added, and where. */
  removed: Removed[];
  resultSet: number;
  /** Identity and population edits: each observation's value before and after. */
  identities?: { before: Record<string, string | null>; after: Record<string, string | null> };
  /** Toast offering to undo it, closed once it is undone some other way. */
  toast?: number;
}

interface Overlay {
  uuids: Set<string>;
  predict: P.Predict;
}

const HISTORY_LIMIT = 100;

/**
 * Edits to localizations.
 *
 * Each edit shows at once (a prediction) and is sent in order through one
 * queue, so the user never waits and requests never race. While an edit
 * is in flight its prediction stays on top of whatever the server sends
 * for earlier edits. Undo and redo go through the same queue.
 */
export const useEdits = defineStore("edits", () => {
  const results = useResults();
  const selection = useSelection();
  const session = useSession();
  const toasts = useToasts();
  const identity = useIdentity();
  const dialog = ref<Dialog>(null);
  const undoStack = shallowRef<Entry[]>([]);
  const redoStack = shallowRef<Entry[]>([]);
  const queued = ref(0);
  const pending = shallowRef<ReadonlySet<string>>(new Set());
  // A preference, so it follows the user; kept here for its callers.
  const danglingPolicy = computed<DanglingPolicy>({
    get: () => usePrefs().prefs.danglingPolicy,
    set: (v) => (usePrefs().prefs.danglingPolicy = v),
  });

  const saving = computed(() => queued.value > 0);
  const canUndo = computed(() => undoStack.value.length > 0);
  const canRedo = computed(() => redoStack.value.length > 0);
  const nextUndo = computed(() => undoStack.value.at(-1)?.summary ?? null);
  const nextRedo = computed(() => redoStack.value.at(-1)?.summary ?? null);

  // Queue

  let tail: Promise<unknown> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    queued.value++;
    const run = tail.then(task).finally(() => queued.value--);
    tail = run.catch(() => undefined);
    return run;
  }

  // Predictions

  let overlays: Overlay[] = [];

  function show(added: Overlay[]) {
    overlays = [...overlays, ...added];
    syncPending();
  }

  function drop(removed: Overlay[]) {
    overlays = overlays.filter((o) => !removed.includes(o));
    syncPending();
  }

  function syncPending() {
    pending.value = new Set(overlays.flatMap((o) => [...o.uuids]));
  }

  const adjust = (loc: Localization) => P.overlay(loc, overlays);

  // History

  function remember(entry: Entry) {
    undoStack.value = [...undoStack.value, entry].slice(-HISTORY_LIMIT);
    redoStack.value = [];
  }

  function forget(entry: Entry) {
    undoStack.value = undoStack.value.filter((e) => e !== entry);
    redoStack.value = redoStack.value.filter((e) => e !== entry);
  }

  function reset() {
    undoStack.value = [];
    redoStack.value = [];
    overlays = [];
    syncPending();
    dialog.value = null;
  }

  // Feedback

  function report(result: MutationResult, done: string | null, entry?: Entry) {
    if (result.concept_remapped) {
      const { requested, canonical } = result.concept_remapped;
      toasts.push("info", `"${requested}" is filed as "${canonical}"`);
    }
    if (result.failures.length) {
      toasts.push(
        "error",
        `${plural(result.failures.length, "box", "boxes")} could not be saved`,
        result.failures.slice(0, 8).map((f) => `${f.uuid.slice(0, 8)}: ${f.error}`).join("\n"),
      );
    } else if (done) {
      const action = entry?.change ? { label: "Undo", run: () => undo(entry) } : undefined;
      const id = toasts.push("success", done, undefined, action);
      if (entry) entry.toast = id;
    }
  }

  function failed(what: string, error: unknown) {
    toasts.push("error", `${what} failed`, (error as Error).message);
  }

  // Edits

  interface EditSpec {
    summary: string;
    uuids: string[];
    predict: P.Predict;
    /** Prediction for other loaded boxes on the same observations. */
    siblings?: P.Predict;
    call: () => Promise<MutationResult>;
    /** Confirm with a toast (with Undo) when it lands. */
    announce?: boolean;
  }

  function edit(spec: EditSpec): Promise<MutationResult | null> {
    const covered = new Set(spec.uuids.filter((u) => results.items[u]));
    const before = [...covered].map((u) => results.items[u]);
    if (!before.length) return Promise.resolve(null);
    const mine: Overlay[] = [{ uuids: covered, predict: spec.predict }];
    let others: Localization[] = [];
    if (spec.siblings) {
      const observations = new Set(before.map((l) => l.observation_uuid));
      others = results.list.filter(
        (l) => observations.has(l.observation_uuid) && !covered.has(l.uuid),
      );
      if (others.length) {
        mine.push({ uuids: new Set(others.map((l) => l.uuid)), predict: spec.siblings });
      }
    }
    show(mine);
    results.patch([...before, ...others].map(adjust));

    const entry: Entry = {
      kind: "edit",
      summary: spec.summary,
      change: null,
      before,
      after: [],
      removed: [],
      resultSet: results.resultSet,
    };
    remember(entry);

    return enqueue(async () => {
      try {
        const result = await spec.call();
        drop(mine);
        results.apply(result, adjust);
        entry.change = result.change;
        entry.after = result.updated.filter((l) => covered.has(l.uuid));
        if (!result.change) forget(entry);
        report(result, spec.announce ? spec.summary : null, entry);
        return result;
      } catch (error) {
        drop(mine);
        results.patch([...before, ...others].map(adjust));
        forget(entry);
        failed(spec.summary, error);
        return null;
      }
    });
  }

  const targets = () => selection.ordered;
  const n = (count: number) => plural(count, "box", "boxes");
  const me = () => session.username;

  /** Label the selection, or *uuids* when given. */
  function label(concept: string | null, part: string | null, uuids = targets(), announce = true) {
    if (!uuids.length) return;
    const what = [concept, part && part !== "self" ? part : null].filter(Boolean).join(" ");
    return edit({
      summary: `Labeled ${n(uuids.length)} ${what}`,
      uuids,
      predict: P.labeled(concept, part, me()),
      siblings: concept ? P.relabeled(concept) : undefined,
      call: () => api.label(uuids, concept, part),
      announce,
    });
  }

  /** Give boxes different labels at once (e.g. each its suggestion). */
  async function labelEach(assignments: Record<string, string>) {
    const groups = new Map<string, string[]>();
    for (const [uuid, concept] of Object.entries(assignments)) {
      groups.set(concept, [...(groups.get(concept) ?? []), uuid]);
    }
    const outcomes = await Promise.all(
      [...groups].map(([concept, uuids]) => label(concept, null, uuids, false)),
    );
    // Count what reached VARS; failures already raised their own toasts.
    const done = outcomes.reduce(
      (sum, r, i) => sum + (r ? [...groups][i][1].length - r.failures.length : 0),
      0,
    );
    if (done) {
      toasts.push("success", `Relabeled ${n(done)} as suggested`, `${plural(groups.size, "label")}; ${MOD}+Z undoes each`);
    }
  }

  function verify(value: boolean) {
    const uuids = targets();
    if (!uuids.length) return;
    return edit({
      summary: `${value ? "Verified" : "Unverified"} ${n(uuids.length)}`,
      uuids,
      predict: P.verified(value, me()),
      call: () => api.verify(uuids, value),
    });
  }

  function training(value: boolean, uuids = targets()) {
    if (!uuids.length) return;
    return edit({
      summary: value ? `Marked ${n(uuids.length)} for training` : `Unmarked ${n(uuids.length)}`,
      uuids,
      predict: P.trained(value),
      call: () => api.training(uuids, value),
    });
  }

  function verifyAndTrain() {
    const uuids = targets();
    if (!uuids.length) return;
    return edit({
      summary: `Accepted ${n(uuids.length)}`,
      uuids,
      predict: P.accepted(me()),
      call: () => api.verifyAndTrain(uuids),
    });
  }

  function moveBox(uuid: string, box: Box) {
    return edit({
      summary: "Moved a box",
      uuids: [uuid],
      predict: P.moved(box),
      call: () => api.moveBox(uuid, box),
    });
  }

  // Deletes

  let deleteToken = 0;

  /**
   * Delete the selection. Asks about observations it would leave empty
   * only when there are some and no choice has been remembered.
   */
  async function askDelete() {
    const uuids = targets();
    if (!uuids.length) return;
    if (danglingPolicy.value !== "ask") {
      deleteNow(uuids, danglingPolicy.value === "delete");
      return;
    }
    const token = ++deleteToken;
    let shown = false;
    // Show the dialog only if the check is slow, so quick ones don't flash.
    const timer = setTimeout(() => {
      if (token !== deleteToken) return;
      shown = true;
      dialog.value = { kind: "delete", uuids, dangling: null, token };
    }, 250);
    const open = () => dialog.value?.kind === "delete" && dialog.value.token === token;
    try {
      const plan = await api.deletePlan(uuids);
      clearTimeout(timer);
      if (token !== deleteToken || (shown && !open())) return;
      if (plan.dangling_observations === 0) {
        if (open()) dialog.value = null;
        deleteNow(uuids, false);
      } else {
        dialog.value = { kind: "delete", uuids, dangling: plan.dangling_observations, token };
      }
    } catch (error) {
      clearTimeout(timer);
      if (open()) dialog.value = null;
      if (token === deleteToken) failed("Preparing the delete", error);
    }
  }

  function confirmDelete(deleteObservations: boolean, rememberChoice = false) {
    if (dialog.value?.kind !== "delete") return;
    const { uuids } = dialog.value;
    dialog.value = null;
    if (rememberChoice) danglingPolicy.value = deleteObservations ? "delete" : "keep";
    deleteNow(uuids, deleteObservations);
  }

  function deleteNow(uuids: string[], deleteObservations: boolean) {
    const removed = results.remove(uuids);
    if (!removed.length) return;
    const summary = `Deleted ${n(removed.length)}`;
    const entry: Entry = {
      kind: "delete",
      summary,
      change: null,
      before: [],
      after: [],
      removed,
      resultSet: results.resultSet,
    };
    remember(entry);
    const here = () => entry.resultSet === results.resultSet;
    const live = removed.map((r) => r.loc.uuid);
    return enqueue(async () => {
      try {
        const result = await api.delete(live, deleteObservations);
        const gone = new Set(result.deleted);
        // Anything the server kept comes back.
        if (here()) results.reinsert(entry.removed.filter((r) => !gone.has(r.loc.uuid)));
        entry.removed = entry.removed.filter((r) => gone.has(r.loc.uuid));
        results.apply(result, adjust);
        entry.change = result.change;
        if (!result.change) forget(entry);
        report(result, `Deleted ${n(gone.size)}`, entry);
      } catch (error) {
        if (here()) results.reinsert(entry.removed);
        forget(entry);
        failed("Delete", error);
      }
    });
  }

  // Undo and redo

  /** Undo the latest change, or *target* if given (from a toast). */
  function undo(target?: Entry) {
    const entry = target ?? undoStack.value.at(-1);
    if (!entry || !undoStack.value.includes(entry)) {
      if (!target) toasts.push("info", "Nothing to undo");
      return;
    }
    undoStack.value = undoStack.value.filter((e) => e !== entry);
    if (entry.toast !== undefined) toasts.dismiss(entry.toast);
    return travel(entry, "undo");
  }

  function redo() {
    const entry = redoStack.value.at(-1);
    if (!entry) {
      toasts.push("info", "Nothing to redo");
      return;
    }
    redoStack.value = redoStack.value.slice(0, -1);
    return travel(entry, "redo");
  }

  /**
   * Undo or redo *entry*. An edit swaps box states. A delete and a create
   * are each other's inverse: one direction brings boxes back, the other
   * takes them away.
   */
  function travel(entry: Entry, direction: "undo" | "redo") {
    if (entry.kind === "identity" || entry.kind === "population") return travelLinks(entry, direction);
    const undoing = direction === "undo";
    const effect =
      entry.kind === "edit" ? "states" : (entry.kind === "delete") === undoing ? "back" : "away";
    const target = undoing ? entry.before : entry.after;
    const origin = undoing ? entry.after : entry.before;
    const here = () => entry.resultSet === results.resultSet;
    const uuids = () => entry.removed.map((r) => r.loc.uuid);

    let mine: Overlay[] = [];
    if (effect === "states") {
      mine = [{ uuids: new Set(target.map((l) => l.uuid)), predict: P.restoredFrom(target) }];
      show(mine);
      results.patch(target.map(adjust));
    } else if (effect === "back") {
      if (here()) results.reinsert(entry.removed);
    } else {
      const removed = results.remove(uuids());
      if (removed.length) entry.removed = removed;
    }

    const goBack = () => {
      if (!(effect === "away" || here())) return;
      if (effect === "states") results.patch(origin.map(adjust));
      else if (effect === "back") results.remove(uuids());
      else results.reinsert(entry.removed);
    };

    return enqueue(async () => {
      if (!entry.change) {
        drop(mine);
        return;
      }
      try {
        const result = await (undoing ? api.undo : api.redo)(entry.change);
        drop(mine);
        results.apply(result, adjust);
        if (effect === "states" && !undoing) {
          const done = new Set(entry.after.map((l) => l.uuid));
          entry.after = result.updated.filter((l) => done.has(l.uuid));
        } else if (effect === "back") {
          // Restored boxes may come back under new UUIDs; keep only those.
          const back = new Map(result.restored.map((r) => [r.previous_uuid, r.localization]));
          if (here()) results.remove(uuids().filter((u) => !back.has(u)));
          entry.removed = entry.removed
            .filter((r) => back.has(r.loc.uuid))
            .map((r) => ({ index: r.index, loc: back.get(r.loc.uuid)! }));
        }
        const stack = undoing ? redoStack : undoStack;
        stack.value = [...stack.value, entry];
        report(result, null);
        if (!result.failures.length) {
          toasts.push("info", `${undoing ? "Undid" : "Redid"}: ${entry.summary}`);
        }
      } catch (error) {
        drop(mine);
        goBack();
        if (!(error instanceof ApiError && [404, 409].includes(error.status))) {
          const stack = undoing ? undoStack : redoStack;
          stack.value = [...stack.value, entry];
        }
        failed(undoing ? "Undo" : "Redo", error);
      }
    });
  }

  /** Show observation-level values (identity or population) at once. */
  function applyLinks(kind: Entry["kind"], values: Record<string, string | null>) {
    if (kind === "population") results.setLinks("population", values);
    else identity.apply(values);
  }

  function travelLinks(entry: Entry, direction: "undo" | "redo") {
    const undoing = direction === "undo";
    const { before, after } = entry.identities!;
    const apply = (values: Record<string, string | null>) => applyLinks(entry.kind, values);
    apply(undoing ? before : after);
    return enqueue(async () => {
      if (!entry.change) return;
      try {
        const result = await (undoing ? api.undo : api.redo)(entry.change);
        apply((entry.kind === "population" ? result.populations : result.identities) ?? {});
        const stack = undoing ? redoStack : undoStack;
        stack.value = [...stack.value, entry];
        report(result, null);
        if (!result.failures.length) {
          toasts.push("info", `${undoing ? "Undid" : "Redid"}: ${entry.summary}`);
        }
      } catch (error) {
        apply(undoing ? after : before);
        if (!(error instanceof ApiError && [404, 409].includes(error.status))) {
          const stack = undoing ? undoStack : redoStack;
          stack.value = [...stack.value, entry];
        }
        failed(undoing ? "Undo" : "Redo", error);
      }
    });
  }

  // Identity

  /**
   * Mark boxes' observations as one individual: an existing number, a new
   * one (the dive's next), or none to unlink them.
   */
  function setIdentity(uuids: string[], choice: { value: string | null } | { new: true }) {
    const locs = uuids.map((u) => results.items[u]).filter(Boolean);
    if (!locs.length) return;
    const observations = [...new Set(locs.map((l) => l.observation_uuid))];
    const before = Object.fromEntries(
      observations.map((o) => [o, identity.of(locs.find((l) => l.observation_uuid === o))]),
    );
    const isNew = "new" in choice;
    const value = isNew ? null : choice.value;
    if (!isNew) identity.apply(Object.fromEntries(observations.map((o) => [o, value])));
    const what = n(locs.length);
    const entry: Entry = {
      kind: "identity",
      summary: isNew ? `Marked ${what} as a new individual` : value === null ? `Unlinked ${what}` : `Linked ${what} as #${value}`,
      change: null,
      before: [],
      after: [],
      removed: [],
      resultSet: results.resultSet,
      identities: { before, after: {} },
    };
    remember(entry);
    const sequence = locs[0].video_sequence_name;
    return enqueue(async () => {
      try {
        const result = await api.setIdentity(uuids, value, isNew);
        const after = result.identities ?? {};
        identity.apply(after);
        entry.identities!.after = after;
        entry.change = result.change;
        const assigned = Object.values(after).find((v) => v !== null);
        if (isNew && assigned) entry.summary = `Marked ${what} as individual #${assigned}`;
        if (!result.change) forget(entry);
        report(result, entry.summary, entry);
        if (sequence) identity.load(sequence, true);
        return result;
      } catch (error) {
        identity.apply(before);
        forget(entry);
        failed("Linking individuals", error);
        return null;
      }
    });
  }

  // Groups (population-quantity)

  /**
   * Mark boxes as drawn around a group of *value* animals ("999": a bunch,
   * not counted), or as single animals (null).
   */
  function setPopulation(uuids: string[], value: string | null) {
    const locs = uuids.map((u) => results.items[u]).filter(Boolean);
    if (!locs.length) return;
    const before: Record<string, string | null> = {};
    for (const l of locs) before[l.observation_uuid] = l.population ?? null;
    const after = Object.fromEntries(Object.keys(before).map((o) => [o, value]));
    results.setLinks("population", after);
    const what = n(locs.length);
    const entry: Entry = {
      kind: "population",
      summary: value === null ? `Marked ${what} as single animals` : `Marked ${what} as ${groupOf(value)}`,
      change: null,
      before: [],
      after: [],
      removed: [],
      resultSet: results.resultSet,
      identities: { before, after },
    };
    remember(entry);
    return enqueue(async () => {
      try {
        const result = await api.setPopulation(uuids, value);
        results.setLinks("population", result.populations ?? {});
        entry.change = result.change;
        if (!result.change) forget(entry);
        report(result, entry.summary, entry);
        return result;
      } catch (error) {
        results.setLinks("population", before);
        forget(entry);
        failed("Marking groups", error);
        return null;
      }
    });
  }

  // Drawing

  /** Boxes drawn but not yet saved, shown on the stage meanwhile. */
  const drafts = shallowRef<{ id: string; sourceId: string; box: Box }[]>([]);

  /** Save a box drawn on a frame as a new observation. */
  function create(sourceId: string, box: Box, concept: string, part: string | null) {
    const draft = { id: newId(), sourceId, box: { ...box } };
    drafts.value = [...drafts.value, draft];
    const entry: Entry = {
      kind: "create",
      summary: `Added ${labelOf({ concept, part: part ?? "self" })}`,
      change: null,
      before: [],
      after: [],
      removed: [],
      resultSet: results.resultSet,
    };
    remember(entry);
    return enqueue(async () => {
      try {
        const result = await api.create(sourceId, box, concept, part);
        results.apply(result, adjust);
        entry.change = result.change;
        entry.removed = result.created.map((loc) => ({ loc, index: -1 }));
        if (result.created[0]) entry.summary = `Added ${labelOf(result.created[0])}`;
        if (!result.change) forget(entry);
        report(result, null);
        // The new box takes focus, ready to adjust, if its frame is still open.
        const made = result.created[0];
        if (made && selection.focused?.source_id === sourceId) selection.pick(made.uuid);
        return result;
      } catch (error) {
        forget(entry);
        failed("Adding the box", error);
        return null;
      } finally {
        drafts.value = drafts.value.filter((d) => d !== draft);
      }
    });
  }

  /** Save accepted object proposals on a frame, unverified, as one change. */
  function createProposals(sourceId: string, generator: string, boxes: { box: Box; concept: string; confidence: number }[]) {
    if (!boxes.length) return Promise.resolve(null);
    const mine = boxes.map((b) => ({ id: newId(), sourceId, box: { ...b.box } }));
    drafts.value = [...drafts.value, ...mine];
    const entry: Entry = {
      kind: "create",
      summary: `Added ${n(boxes.length)} from proposals`,
      change: null,
      before: [],
      after: [],
      removed: [],
      resultSet: results.resultSet,
    };
    remember(entry);
    return enqueue(async () => {
      try {
        const result = await api.createProposals(sourceId, generator, boxes);
        results.apply(result, adjust);
        entry.change = result.change;
        entry.removed = result.created.map((loc) => ({ loc, index: -1 }));
        entry.summary = `Added ${n(result.created.length)} from proposals`;
        if (!result.change) forget(entry);
        report(result, entry.summary, entry);
        return result;
      } catch (error) {
        forget(entry);
        failed("Adding the proposals", error);
        return null;
      } finally {
        drafts.value = drafts.value.filter((d) => !mine.includes(d));
      }
    });
  }

  return {
    dialog, saving, pending, danglingPolicy, canUndo, canRedo, nextUndo, nextRedo,
    drafts, label, labelEach, setIdentity, setPopulation, verify, training, verifyAndTrain, moveBox, askDelete, confirmDelete, create,
    createProposals,
    undo, redo, reset,
  };
});
