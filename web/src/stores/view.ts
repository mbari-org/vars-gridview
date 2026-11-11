import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { load, save } from "@/lib/storage";
import {
  matchesFilters,
  sortLocalizations,
  type StatusFilter,
} from "@/lib/view";
import { useResults } from "@/stores/results";

/** How the loaded page is shown: filters, sort and tile size. */
export const useView = defineStore("view", () => {
  const results = useResults();
  const status = ref<StatusFilter>("all");
  const text = ref("");
  const sortId = ref(load("sort", "query"));
  const descending = ref(load("descending", false));
  const tileSize = ref(load("tileSize", 180));
  const inspectorOpen = ref(load("inspectorOpen", true));
  const queryOpen = ref(load("queryOpen", true));

  watch(sortId, (v) => save("sort", v));
  watch(descending, (v) => save("descending", v));
  watch(tileSize, (v) => save("tileSize", v));
  watch(inspectorOpen, (v) => save("inspectorOpen", v));
  watch(queryOpen, (v) => save("queryOpen", v));

  const visible = computed(() => {
    const f = { status: status.value, text: text.value };
    const filtered = results.list.filter((l) => matchesFilters(l, f));
    return sortLocalizations(filtered, sortId.value, descending.value);
  });
  const visibleIds = computed(() => visible.value.map((l) => l.uuid));
  const filtering = computed(
    () => status.value !== "all" || text.value.trim() !== "",
  );

  function clearFilters() {
    status.value = "all";
    text.value = "";
  }

  return {
    status, text, sortId, descending, tileSize, inspectorOpen, queryOpen,
    visible, visibleIds, filtering, clearFilters,
  };
});
