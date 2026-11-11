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

  /** Load all boxes on a frame once per page. */
  async function ensure(sourceId: string) {
    if (loaded.value.has(sourceId) || loading.value.has(sourceId)) return;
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

  function reset() {
    drawing.value = false;
    loaded.value = new Set();
    failed.value = new Set();
  }

  return { drawing, loaded, loading, failed, ensure, reset };
});
