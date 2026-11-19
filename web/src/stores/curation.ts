import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import { api } from "@/api/client";
import type { DuplicatePair } from "@/api/types";
import { groupPairs } from "@/lib/duplicates";
import { trainingState, type TrainingState } from "@/lib/training";
import { usePrefs } from "@/stores/prefs";
import { useResults } from "@/stores/results";
import { useToasts } from "@/stores/toasts";

/**
 * Training-set curation: whether frames agree on the training flag, and
 * near-duplicate boxes found across VARS.
 */
export const useCuration = defineStore("curation", () => {
  const results = useResults();
  const toasts = useToasts();
  const { prefs } = usePrefs();

  function training(sourceId: string): TrainingState {
    return trainingState(results.onSameFrame(sourceId));
  }

  watch(
    () => results.resultSet,
    () => {
      nearPairs.value = [];
    },
  );

  // Near-duplicates across VARS

  const nearPairs = shallowRef<DuplicatePair[]>([]);
  const searching = ref(false);
  /** Groups of near-identical boxes, best copy first, in page order. */
  const nearGroups = computed(() => groupPairs(nearPairs.value, results.items, results.order));

  /** Look across VARS for copies of these boxes; returns the groups found. */
  async function findNear(uuids: string[]): Promise<number> {
    if (!uuids.length || searching.value) return 0;
    searching.value = true;
    const resultSet = results.resultSet;
    try {
      const found = await api.nearDuplicates(uuids, prefs.similarityModel, prefs.duplicateThreshold);
      if (resultSet !== results.resultSet) return 0;
      results.addContext(found.boxes);
      nearPairs.value = found.pairs;
      const groups = nearGroups.value.length;
      if (!groups) toasts.push("info", "No near-duplicates", `None at ${Math.round(prefs.duplicateThreshold * 100)}% similarity or more.`);
      return groups;
    } catch (error) {
      toasts.push("error", "Could not look for near-duplicates", (error as Error).message);
      return 0;
    } finally {
      searching.value = false;
    }
  }

  function clearNear() {
    nearPairs.value = [];
  }

  return { training, nearPairs, nearGroups, searching, findNear, clearNear };
});
