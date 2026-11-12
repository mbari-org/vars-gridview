import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type { Box, Localization, VectorQuery } from "@/api/types";
import type { BoxList } from "@/lib/boxlist";
import { describe, toConstraints, type QueryFilter } from "@/lib/filters";
import { newId } from "@/lib/browser";
import { plural } from "@/lib/labels";
import { load, save } from "@/lib/storage";
import { usePrefs } from "@/stores/prefs";
import { useSession } from "@/stores/session";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useToasts } from "@/stores/toasts";

/** Example boxes for a "find similar" search, kept to show what was asked. */
export interface Example {
  uuid: string;
  source_id: string;
  box: Box;
  concept: string;
}

/** Find by meaning: a description, or boxes like some examples. */
export interface VectorClause {
  model: string;
  text?: string;
  examples?: Example[];
}

export interface SavedQuery {
  filters: QueryFilter[];
  pageSize: number;
  ranAt: string;
  /** Descriptions are kept; example searches can't outlive their page. */
  vector?: VectorClause | null;
}

export function describeVector(v: VectorClause): string {
  return v.text ? `"${v.text}"` : `Like ${plural(v.examples?.length ?? 0, "box", "boxes")}`;
}

// Plain copy; structuredClone rejects reactive proxies.
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** The query being built, and recently run ones. */
export const useQuery = defineStore("query", () => {
  const results = useResults();
  const session = useSession();
  // Per user, so people sharing a workstation don't see each other's queries.
  const key = (name: string) => `${session.username}:${name}`;
  const filters = ref<QueryFilter[]>([]);
  const vector = ref<VectorClause | null>(null);
  /** A list of boxes opened from a file: its order and per-box notes. */
  const list = ref<{ name: string; order: Record<string, number>; notes: Record<string, string> } | null>(null);
  const pageSize = ref<number>(2000);
  const history = ref<SavedQuery[]>([]);

  watch(
    () => session.username,
    () => {
      filters.value = load(key("filters"), []);
      pageSize.value = load(key("pageSize"), 2000);
      history.value = load(key("history"), []);
      const saved = load<VectorClause | null>(key("vector"), null);
      vector.value = saved?.text ? saved : null;
    },
    { immediate: true },
  );
  watch(filters, (v) => save(key("filters"), v), { deep: true });
  watch(pageSize, (v) => save(key("pageSize"), v));
  watch(history, (v) => save(key("history"), v), { deep: true });
  watch(vector, (v) => save(key("vector"), v?.text ? v : null), { deep: true });

  const summary = computed(() => [
    ...(vector.value ? [describeVector(vector.value)] : []),
    ...filters.value.map(describe),
  ]);

  function add(filter: QueryFilter) {
    filters.value = [...filters.value, filter];
  }

  function remove(id: string) {
    filters.value = filters.value.filter((f) => f.id !== id);
  }

  function restore(saved: SavedQuery) {
    filters.value = clone(saved.filters);
    pageSize.value = saved.pageSize;
    vector.value = saved.vector ? clone(saved.vector) : null;
  }

  function payload(): VectorQuery | null {
    const v = vector.value;
    if (!v || (!v.text && !v.examples?.length)) return null;
    return {
      model: v.model,
      text: v.text || null,
      uuids: v.examples?.map((e) => e.uuid) ?? [],
      limit: usePrefs().prefs.searchLimit,
    };
  }

  /**
   * Search VARS for boxes like *examples*, as a new query (the current one
   * stays in history). *sameLabel* keeps to the examples' concepts.
   */
  function findSimilar(examples: Localization[], sameLabel = false) {
    if (!examples.length) return;
    const concepts = [...new Set(examples.map((e) => e.concept))];
    filters.value = sameLabel
      ? [{ id: newId(), kind: "concept", values: concepts }]
      : [];
    vector.value = {
      model: usePrefs().prefs.similarityModel,
      examples: examples.slice(0, 50).map(({ uuid, source_id, box, concept }) => ({
        uuid,
        source_id,
        box,
        concept,
      })),
    };
    return run();
  }

  /** Show exactly the boxes a file names, in its order, with its notes. */
  function openList(boxes: BoxList) {
    if (!boxes.boxes.length) return;
    list.value = {
      name: boxes.name,
      order: Object.fromEntries(boxes.boxes.map((b, i) => [b.uuid, i])),
      notes: Object.fromEntries(boxes.boxes.filter((b) => b.note).map((b) => [b.uuid, b.note!])),
    };
    vector.value = null;
    filters.value = [{ id: newId(), kind: "association_uuid", values: boxes.boxes.map((b) => b.uuid) }];
    pageSize.value = Math.max(pageSize.value, Math.min(boxes.boxes.length * 2, 20000));
    return run(true);
  }

  async function run(keepList = false) {
    if (!keepList) list.value = null;
    const size = Math.max(1, Math.min(20000, Math.floor(pageSize.value) || 1));
    pageSize.value = size;
    try {
      await results.load(filters.value.flatMap(toConstraints), size, 0, undefined, payload());
    } catch (error) {
      useToasts().push("error", "Query failed", (error as Error).message);
      return;
    }
    useSelection().reset();
    const kept = vector.value?.text ? clone(vector.value) : null;
    const id = (h: { filters: QueryFilter[]; vector?: VectorClause | null }) =>
      JSON.stringify([h.filters.map(({ id: _id, ...f }) => f), h.vector?.text ?? null]);
    const entry = { filters: clone(filters.value), pageSize: size, ranAt: new Date().toISOString(), vector: kept };
    history.value = [entry, ...history.value.filter((h) => id(h) !== id(entry))].slice(0, 12);
  }

  return {
    filters, vector, list, pageSize, history, summary,
    add, remove, restore, run, findSimilar, openList,
  };
});
