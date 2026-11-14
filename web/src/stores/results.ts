import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { api } from "@/api/client";
import type {
  Constraint,
  Localization,
  MutationResult,
  SkippedBox,
  VectorQuery,
} from "@/api/types";

/** A box taken away, and where it was (-1: on a frame, not in the page). */
export interface Removed {
  loc: Localization;
  index: number;
}

/**
 * The loaded page of localizations and how it was fetched.
 *
 * `items` holds every box the app knows: the page's (listed in `order`)
 * plus others on frames that were opened, which the stage shows and edits
 * but which never count toward the page.
 */
export const useResults = defineStore("results", () => {
  const items = shallowRef<Record<string, Localization>>({});
  const order = shallowRef<string[]>([]);
  const total = ref(0);
  const offset = ref(0);
  const limit = ref(0);
  const skipped = ref(0);
  const covered = ref(0);
  const skippedBoxes = shallowRef<SkippedBox[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const hasQueried = ref(false);
  // Bumped whenever a different page is shown; undo only puts boxes back
  // into the page they were taken from.
  const resultSet = ref(0);
  let constraints: Constraint[] = [];
  let vector: VectorQuery | null = null;
  let generation = 0;
  let aborter: AbortController | null = null;
  // Deletes already lower `total`; add them back so the server sees the
  // total from when this page loaded.
  let removedHere = 0;

  // Offsets need not be page-aligned (see step), so count from them.
  const page = computed(() => (limit.value ? Math.ceil(offset.value / limit.value) + 1 : 0));
  const pages = computed(() =>
    limit.value
      ? page.value + Math.ceil(Math.max(total.value - offset.value - limit.value, 0) / limit.value)
      : 0,
  );
  const list = computed(() => order.value.map((u) => items.value[u]).filter(Boolean));
  const inPage = computed(() => new Set(order.value));
  /** Every known box by frame, page boxes first, each in page order. */
  const byFrame = computed(() => {
    const map = new Map<string, Localization[]>();
    const add = (loc: Localization) => {
      const list = map.get(loc.source_id);
      if (list) list.push(loc);
      else map.set(loc.source_id, [loc]);
    };
    for (const loc of list.value) add(loc);
    for (const loc of Object.values(items.value)) if (!inPage.value.has(loc.uuid)) add(loc);
    return map;
  });

  /** Load a page; a newer call wins if they overlap. */
  async function load(
    next: Constraint[],
    pageSize: number,
    start = 0,
    previousTotal?: number,
    nextVector: VectorQuery | null = null,
  ) {
    const mine = ++generation;
    aborter?.abort();
    aborter = new AbortController();
    loading.value = true;
    error.value = null;
    try {
      const result = await api.query(next, pageSize, start, previousTotal, nextVector, aborter.signal);
      if (mine !== generation) return;
      vector = nextVector;
      const map: Record<string, Localization> = {};
      for (const loc of result.localizations) map[loc.uuid] = loc;
      items.value = map;
      order.value = result.localizations.map((l) => l.uuid);
      total.value = result.total;
      offset.value = result.offset;
      limit.value = result.limit;
      skipped.value = result.skipped;
      covered.value = result.covered ?? 0;
      skippedBoxes.value = result.skipped_boxes;
      constraints = next;
      hasQueried.value = true;
      removedHere = 0;
      resultSet.value++;
    } catch (e) {
      // A canceled query keeps the page that was showing.
      if (e instanceof DOMException && e.name === "AbortError") return;
      if (mine === generation) error.value = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      if (mine === generation) loading.value = false;
    }
  }

  /** Step one page; the server may back a forward step up (see below). */
  function step(direction: 1 | -1) {
    if (loading.value) return Promise.resolve();
    if (direction === 1 && offset.value + limit.value >= total.value) return Promise.resolve();
    if (direction === -1 && offset.value === 0) return Promise.resolve();
    const start = Math.max(offset.value + direction * limit.value, 0);
    // Going forward, the server backs up by boxes edited out of the results.
    const previous = direction === 1 ? total.value + removedHere : undefined;
    return load(constraints, limit.value, start, previous, vector);
  }

  /** Jump to a page (1-based). */
  function goTo(target: number) {
    if (loading.value || !limit.value) return Promise.resolve();
    const start = Math.min(Math.max(target - 1, 0) * limit.value, Math.max(total.value - 1, 0));
    return load(constraints, limit.value, start, undefined, vector);
  }

  /** Stop a running query; what was shown stays. */
  function cancel() {
    generation++;
    aborter?.abort();
    aborter = null;
    loading.value = false;
  }

  /** Load the current page again (after fixing boxes, say). */
  function reload() {
    return load(constraints, limit.value, offset.value, undefined, vector);
  }

  /** Forget everything loaded (sign-out, expired session). */
  function clear() {
    generation++;
    items.value = {};
    order.value = [];
    total.value = offset.value = limit.value = skipped.value = covered.value = 0;
    skippedBoxes.value = [];
    loading.value = false;
    error.value = null;
    hasQueried.value = false;
    constraints = [];
    vector = null;
    resultSet.value++;
  }

  /** Replace loaded boxes with these versions; unknown ones are ignored. */
  /**
   * A fresh copy of a box from the server (after an edit, or loading its
   * frame) knows nothing of the search that found it: keep that score, or
   * the box drops to the end of a best-match-first page.
   */
  function fresh(loc: Localization, previous: Localization | undefined): Localization {
    return loc.score == null && previous?.score != null ? { ...loc, score: previous.score } : loc;
  }

  function patch(locs: Localization[]) {
    const present = locs.filter((l) => items.value[l.uuid]);
    if (!present.length) return;
    const next = { ...items.value };
    for (const loc of present) next[loc.uuid] = fresh(loc, next[loc.uuid]);
    items.value = next;
  }

  /** Set identity or population by observation on every loaded box. */
  function setLinks(field: "identity" | "population", byObservation: Record<string, string | null>) {
    const next = { ...items.value };
    let changed = false;
    for (const [uuid, loc] of Object.entries(next)) {
      if (!(loc.observation_uuid in byObservation)) continue;
      const value = byObservation[loc.observation_uuid];
      if ((loc[field] ?? null) === value) continue;
      next[uuid] = { ...loc, [field]: value };
      changed = true;
    }
    if (changed) items.value = next;
  }

  /** Add boxes seen on a frame; page boxes among them are refreshed. */
  function addContext(locs: Localization[]) {
    if (!locs.length) return;
    const next = { ...items.value };
    for (const loc of locs) next[loc.uuid] = fresh(loc, next[loc.uuid]);
    items.value = next;
  }

  /** Take boxes away; returns them with their positions. */
  function remove(uuids: Iterable<string>): Removed[] {
    const gone = new Set([...uuids].filter((u) => items.value[u]));
    if (!gone.size) return [];
    const positions = new Map(order.value.map((u, i) => [u, i]));
    const removed: Removed[] = [...gone]
      .map((u) => ({ loc: items.value[u], index: positions.get(u) ?? -1 }))
      .sort((a, b) => a.index - b.index);
    const fromPage = removed.filter((r) => r.index >= 0).length;
    const next = { ...items.value };
    for (const uuid of gone) delete next[uuid];
    items.value = next;
    if (fromPage) {
      order.value = order.value.filter((u) => !gone.has(u));
      total.value = Math.max(0, total.value - fromPage);
      removedHere += fromPage;
    }
    return removed;
  }

  /** Put removed boxes back where they were (undo, or a failed delete). */
  function reinsert(removed: Removed[]) {
    const back = removed.filter((r) => !items.value[r.loc.uuid]);
    if (!back.length) return;
    const next = { ...items.value };
    const nextOrder = [...order.value];
    let toPage = 0;
    for (const { loc, index } of [...back].sort((a, b) => a.index - b.index)) {
      next[loc.uuid] = loc;
      if (index < 0) continue;
      nextOrder.splice(Math.min(index, nextOrder.length), 0, loc.uuid);
      toPage++;
    }
    items.value = next;
    order.value = nextOrder;
    total.value += toPage;
    removedHere -= toPage;
  }

  /** Swap a box for its restored copy, which may have a new UUID. */
  function replace(previous: string, loc: Localization) {
    if (!items.value[previous]) return addContext([loc]);
    const next = { ...items.value };
    next[loc.uuid] = fresh(loc, next[previous]);
    if (loc.uuid !== previous) delete next[previous];
    items.value = next;
    order.value = order.value.map((u) => (u === previous ? loc.uuid : u));
  }

  /**
   * Apply a server reply. *adjust* lets edits still waiting for the server
   * keep their predicted look on boxes this reply touches.
   */
  function apply(result: MutationResult, adjust: (loc: Localization) => Localization = (l) => l) {
    if (result.created.length) addContext(result.created.map(adjust));
    for (const { previous_uuid, localization } of result.restored) {
      replace(previous_uuid, adjust(localization));
    }
    if (result.updated.length) patch(result.updated.map(adjust));
    if (result.deleted.length) remove(result.deleted);
  }

  /** Every known box on a frame, page and otherwise. */
  function onSameFrame(sourceId: string): Localization[] {
    return byFrame.value.get(sourceId) ?? [];
  }

  return {
    items, order, list, total, offset, limit, skipped, covered, skippedBoxes, loading, error, hasQueried, resultSet,
    inPage, page, pages, load, reload, step, goTo, cancel, apply, patch, setLinks, addContext, remove, reinsert, replace,
    onSameFrame, clear,
  };
});
