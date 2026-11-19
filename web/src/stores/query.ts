import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { tileUrl } from "@/backend/tiles";
import type { Localization, VectorQuery } from "@/api/types";
import type { BoxList } from "@/lib/boxlist";
import { api } from "@/api/client";
import { describe, filterDef, toConstraints, type QueryFilter } from "@/lib/filters";
import { newId } from "@/lib/browser";
import { describeVector, fromBody, sameQuery, toBody, type QueryBody, type VectorClause } from "@/lib/querydoc";
import { load, save } from "@/lib/storage";
import { useLibrary } from "@/stores/library";
import { usePrefs } from "@/stores/prefs";
import { useSession } from "@/stores/session";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useToasts } from "@/stores/toasts";

export type { Example, VectorClause } from "@/lib/querydoc";
export { describeVector } from "@/lib/querydoc";

/** The query being built; saved and recent ones are in the library store. */
export const useQuery = defineStore("query", () => {
  const results = useResults();
  const session = useSession();
  // Per user and deployment: people sharing a workstation don't see each
  // other's queries, and one deployment's concepts don't leak into another.
  const key = (name: string) => `${session.owner}:${name}`;
  const filters = ref<QueryFilter[]>([]);
  const vector = ref<VectorClause | null>(null);
  /** A list of boxes opened from a file: its order and per-box notes. */
  const list = ref<{ name: string; order: Record<string, number>; notes: Record<string, string> } | null>(null);
  const pageSize = ref<number>(2000);
  /** The saved query the builder was opened from, while it still matches. */
  const origin = ref<string | null>(null);

  watch(
    () => session.owner,
    () => {
      filters.value = load(key("filters"), []);
      pageSize.value = load(key("pageSize"), 2000);
      origin.value = null;
      const saved = load<VectorClause | null>(key("vector"), null);
      vector.value = saved?.text || saved?.examples?.length ? saved : null;
    },
    { immediate: true },
  );
  watch(filters, (v) => save(key("filters"), v), { deep: true });
  watch(pageSize, (v) => save(key("pageSize"), v));
  watch(vector, (v) => save(key("vector"), v), { deep: true });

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

  /** The query being built, as the server and files keep it. */
  const body = computed<QueryBody>(() => toBody(filters.value, vector.value, pageSize.value));
  const originQuery = computed(() => useLibrary().saved.find((q) => q.id === origin.value) ?? null);
  /** The builder has drifted from the saved query it was opened from. */
  const modified = computed(() => !!originQuery.value && !sameQuery(originQuery.value.body, body.value));

  /**
   * Open a stored query in the builder. Concept trees are expanded again,
   * so new descendants in the knowledge base are included.
   */
  async function restore(stored: QueryBody, from: string | null = null) {
    const state = fromBody(stored);
    await Promise.all(
      state.filters
        .filter((f) => filterDef(f.kind).expandsDescendants && f.values[0])
        .map(async (f) => {
          try {
            f.expanded = await api.descendants(f.values[0]);
          } catch {
            useToasts().push("error", `Could not expand ${f.values[0]}`, "Only the concept itself will be searched.");
          }
        }),
    );
    filters.value = state.filters;
    vector.value = state.vector;
    pageSize.value = state.pageSize;
    list.value = null;
    origin.value = from;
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
    origin.value = null;
    filters.value = sameLabel
      ? [{ id: newId(), kind: "concept", values: concepts }]
      : [];
    vector.value = {
      model: usePrefs().prefs.similarityModel,
      examples: examples.slice(0, 50).map((e) => ({
        uuid: e.uuid,
        source_id: e.source_id,
        box: e.box,
        concept: e.concept,
        crop: tileUrl(e),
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
    origin.value = null;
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
    // A list opened from a file is the file's; it isn't a query to repeat.
    if (!list.value) useLibrary().recordRun(body.value);
  }

  return {
    filters, vector, list, pageSize, summary, body, origin, originQuery, modified,
    add, remove, restore, run, findSimilar, openList,
  };
});
