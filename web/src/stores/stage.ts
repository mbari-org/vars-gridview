import { defineStore } from "pinia";
import { ref, shallowRef, watch } from "vue";
import { api } from "@/api/client";
import { useResults } from "@/stores/results";

/**
 * The stage: the big frame in the side panel.
 *
 * Opening a frame loads every box on it from VARS, so the frame is shown
 * as it really is, not only the boxes this page happens to hold.
 */
// Frames per bulk request; each is one VARS query over their moments.
const BULK = 400;

export const useStage = defineStore("stage", () => {
  const results = useResults();
  const drawing = ref(false);
  const loaded = shallowRef<ReadonlySet<string>>(new Set());
  const loading = shallowRef<ReadonlySet<string>>(new Set());
  const failed = shallowRef<ReadonlySet<string>>(new Set());

  // A new page replaces every loaded box; frames must be loaded again.
  watch(
    () => results.resultSet,
    () => {
      loaded.value = new Set();
      failed.value = new Set();
    },
  );

  const add = (set: ReadonlySet<string>, id: string) => new Set([...set, id]);
  const without = (set: ReadonlySet<string>, id: string) =>
    new Set([...set].filter((s) => s !== id));

  /** Load all boxes on a frame once per page (again when *force*). */
  async function ensure(sourceId: string, force = false) {
    if ((loaded.value.has(sourceId) && !force) || loading.value.has(sourceId)) return;
    const resultSet = results.resultSet;
    loading.value = add(loading.value, sourceId);
    try {
      const boxes = await api.frameBoxes(sourceId);
      if (resultSet !== results.resultSet) return;
      results.addContext(boxes);
      loaded.value = add(loaded.value, sourceId);
      failed.value = without(failed.value, sourceId);
    } catch {
      // The page's own boxes still show; say the rest are missing.
      if (resultSet === results.resultSet) failed.value = add(failed.value, sourceId);
    } finally {
      loading.value = without(loading.value, sourceId);
    }
  }

  /** Frames being loaded in bulk, for progress. */
  const bulk = ref<{ done: number; total: number } | null>(null);

  /**
   * Load every box on many frames, a few requests in all. Duplicates,
   * coverage and training checks need whole frames, not the page's share.
   */
  async function ensureMany(sourceIds: string[]) {
    const todo = sourceIds.filter((id) => !loaded.value.has(id) && !loading.value.has(id));
    if (!todo.length) return;
    const resultSet = results.resultSet;
    loading.value = new Set([...loading.value, ...todo]);
    bulk.value = { done: 0, total: todo.length };
    try {
      for (let i = 0; i < todo.length; i += BULK) {
        const batch = todo.slice(i, i + BULK);
        try {
          const found = await api.framesBoxes(batch);
          if (resultSet !== results.resultSet) return;
          results.addContext(Object.values(found).flat());
          loaded.value = new Set([...loaded.value, ...Object.keys(found)]);
        } catch {
          if (resultSet === results.resultSet) failed.value = new Set([...failed.value, ...batch]);
        }
        bulk.value = { done: Math.min(i + BULK, todo.length), total: todo.length };
      }
    } finally {
      const gone = new Set(todo);
      loading.value = new Set([...loading.value].filter((id) => !gone.has(id)));
      bulk.value = null;
    }
  }

  function reset() {
    drawing.value = false;
    loaded.value = new Set();
    failed.value = new Set();
  }

  return { drawing, loaded, loading, failed, bulk, ensure, ensureMany, reset };
});
