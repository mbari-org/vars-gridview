import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { api } from "@/api/client";
import type { Constraint, Localization, MutationResult, SkippedBox } from "@/api/types";

/** A box taken out of the page, and where it was. */
export interface Removed {
  loc: Localization;
  index: number;
}

/** The loaded page of localizations and how it was fetched. */
export const useResults = defineStore("results", () => {
  const items = shallowRef<Record<string, Localization>>({});
  const order = shallowRef<string[]>([]);
  const total = ref(0);
  const offset = ref(0);
  const limit = ref(0);
  const skipped = ref(0);
  const skippedBoxes = shallowRef<SkippedBox[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const hasQueried = ref(false);
  // Bumped whenever a different page is shown; undo only puts boxes back
  // into the page they were taken from.
  const resultSet = ref(0);
  let constraints: Constraint[] = [];
  let generation = 0;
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

  /** Load a page; a newer call wins if they overlap. */
  async function load(next: Constraint[], pageSize: number, start = 0, previousTotal?: number) {
    const mine = ++generation;
    loading.value = true;
    error.value = null;
    try {
      const result = await api.query(next, pageSize, start, previousTotal);
      if (mine !== generation) return;
      const map: Record<string, Localization> = {};
      for (const loc of result.localizations) map[loc.uuid] = loc;
      items.value = map;
      order.value = result.localizations.map((l) => l.uuid);
      total.value = result.total;
      offset.value = result.offset;
      limit.value = result.limit;
      skipped.value = result.skipped;
      skippedBoxes.value = result.skipped_boxes;
      constraints = next;
      hasQueried.value = true;
      removedHere = 0;
      resultSet.value++;
    } catch (e) {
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
    return load(constraints, limit.value, start, previous);
  }

  /** Load the current page again (after fixing boxes, say). */
  function reload() {
    return load(constraints, limit.value, offset.value);
  }

  /** Forget everything loaded (sign-out, expired session). */
  function clear() {
    generation++;
    items.value = {};
    order.value = [];
    total.value = offset.value = limit.value = skipped.value = 0;
    skippedBoxes.value = [];
    loading.value = false;
    error.value = null;
    hasQueried.value = false;
    constraints = [];
    resultSet.value++;
  }

  /** Replace loaded boxes with these versions; unknown ones are ignored. */
  function patch(locs: Localization[]) {
    const present = locs.filter((l) => items.value[l.uuid]);
    if (!present.length) return;
    const next = { ...items.value };
    for (const loc of present) next[loc.uuid] = loc;
    items.value = next;
  }

  /** Take boxes off the page; returns them with their positions. */
  function remove(uuids: Iterable<string>): Removed[] {
    const gone = new Set([...uuids].filter((u) => items.value[u]));
    if (!gone.size) return [];
    const removed: Removed[] = [];
    order.value.forEach((u, index) => {
      if (gone.has(u)) removed.push({ loc: items.value[u], index });
    });
    const next = { ...items.value };
    for (const uuid of gone) delete next[uuid];
    items.value = next;
    order.value = order.value.filter((u) => !gone.has(u));
    total.value = Math.max(0, total.value - gone.size);
    removedHere += gone.size;
    return removed;
  }

  /** Put removed boxes back where they were (undo, or a failed delete). */
  function reinsert(removed: Removed[]) {
    const back = removed.filter((r) => !items.value[r.loc.uuid]);
    if (!back.length) return;
    const next = { ...items.value };
    const nextOrder = [...order.value];
    for (const { loc, index } of [...back].sort((a, b) => a.index - b.index)) {
      next[loc.uuid] = loc;
      nextOrder.splice(Math.min(index, nextOrder.length), 0, loc.uuid);
    }
    items.value = next;
    order.value = nextOrder;
    total.value += back.length;
    removedHere -= back.length;
  }

  /** Swap a box for its restored copy, which may have a new UUID. */
  function replace(previous: string, loc: Localization) {
    if (!items.value[previous]) return;
    const next = { ...items.value };
    delete next[previous];
    next[loc.uuid] = loc;
    items.value = next;
    order.value = order.value.map((u) => (u === previous ? loc.uuid : u));
  }

  /**
   * Apply a server reply. *adjust* lets edits still waiting for the server
   * keep their predicted look on boxes this reply touches.
   */
  function apply(result: MutationResult, adjust: (loc: Localization) => Localization = (l) => l) {
    for (const { previous_uuid, localization } of result.restored) {
      replace(previous_uuid, adjust(localization));
    }
    if (result.updated.length) patch(result.updated.map(adjust));
    if (result.deleted.length) remove(result.deleted);
  }

  /** Other boxes drawn on the same frame. */
  function onSameFrame(sourceId: string): Localization[] {
    return list.value.filter((l) => l.source_id === sourceId);
  }

  return {
    items, order, list, total, offset, limit, skipped, skippedBoxes, loading, error, hasQueried, resultSet,
    page, pages, load, reload, step, apply, patch, remove, reinsert, replace, onSameFrame, clear,
  };
});
