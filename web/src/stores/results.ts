import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { api } from "@/api/client";
import type { Constraint, Localization, MutationResult } from "@/api/types";

/** The loaded page of localizations and how it was fetched. */
export const useResults = defineStore("results", () => {
  const items = shallowRef<Record<string, Localization>>({});
  const order = shallowRef<string[]>([]);
  const total = ref(0);
  const offset = ref(0);
  const limit = ref(0);
  const skipped = ref(0);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const hasQueried = ref(false);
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
      constraints = next;
      hasQueried.value = true;
      removedHere = 0;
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

  /** Forget everything loaded (sign-out, expired session). */
  function clear() {
    generation++;
    items.value = {};
    order.value = [];
    total.value = offset.value = limit.value = skipped.value = 0;
    loading.value = false;
    error.value = null;
    hasQueried.value = false;
    constraints = [];
  }

  function apply(result: MutationResult) {
    if (result.updated.length) {
      const next = { ...items.value };
      for (const loc of result.updated) if (next[loc.uuid]) next[loc.uuid] = loc;
      items.value = next;
    }
    if (result.deleted.length) {
      const gone = new Set(result.deleted);
      const next = { ...items.value };
      for (const uuid of gone) delete next[uuid];
      items.value = next;
      order.value = order.value.filter((u) => !gone.has(u));
      total.value = Math.max(0, total.value - gone.size);
      removedHere += gone.size;
    }
  }

  /** Other boxes drawn on the same frame. */
  function onSameFrame(sourceId: string): Localization[] {
    return list.value.filter((l) => l.source_id === sourceId);
  }

  return {
    items, order, list, total, offset, limit, skipped, loading, error, hasQueried,
    page, pages, load, step, apply, onSameFrame, clear,
  };
});
