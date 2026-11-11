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

  const page = computed(() => (limit.value ? Math.floor(offset.value / limit.value) + 1 : 0));
  const pages = computed(() => (limit.value ? Math.ceil(total.value / limit.value) : 0));
  const list = computed(() => order.value.map((u) => items.value[u]).filter(Boolean));

  /** Load a page; a newer call wins if they overlap. */
  async function load(next: Constraint[], pageSize: number, start = 0) {
    const mine = ++generation;
    loading.value = true;
    error.value = null;
    try {
      const result = await api.query(next, pageSize, start);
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
    } catch (e) {
      if (mine === generation) error.value = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      if (mine === generation) loading.value = false;
    }
  }

  function goToPage(n: number) {
    if (n < 1 || n > pages.value || loading.value) return Promise.resolve();
    return load(constraints, limit.value, (n - 1) * limit.value);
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
    }
  }

  /** Other boxes drawn on the same frame. */
  function onSameFrame(sourceId: string): Localization[] {
    return list.value.filter((l) => l.source_id === sourceId);
  }

  return {
    items, order, list, total, offset, limit, skipped, loading, error, hasQueried,
    page, pages, load, goToPage, apply, onSameFrame,
  };
});
