import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { load, save } from "@/lib/storage";
import {
  matchesFilters,
  sortLocalizations,
  type StatusFilter,
} from "@/lib/view";
import type { Localization } from "@/api/types";
import { useResults } from "@/stores/results";

/** One frame in the gallery, with its shown boxes in display order. */
export interface FrameGroup {
  sourceId: string;
  boxes: Localization[];
}

export type GroupBy = "box" | "frame";
export const DEFAULT_INSPECTOR_WIDTH = 420;
export const DEFAULT_STAGE_SHARE = 0.55;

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
  const groupBy = ref<GroupBy>(load("groupBy", "box"));
  const inspectorWidth = ref<number>(load("inspectorWidth", DEFAULT_INSPECTOR_WIDTH));
  /** Share of the side panel's height given to the frame (the rest: details). */
  const stageShare = ref<number>(load("stageShare", DEFAULT_STAGE_SHARE));

  watch(sortId, (v) => save("sort", v));
  watch(descending, (v) => save("descending", v));
  watch(tileSize, (v) => save("tileSize", v));
  watch(inspectorOpen, (v) => save("inspectorOpen", v));
  watch(queryOpen, (v) => save("queryOpen", v));
  watch(groupBy, (v) => save("groupBy", v));
  watch(inspectorWidth, (v) => save("inspectorWidth", v));
  watch(stageShare, (v) => save("stageShare", v));

  const visible = computed(() => {
    const f = { status: status.value, text: text.value };
    const filtered = results.list.filter((l) => matchesFilters(l, f));
    return sortLocalizations(filtered, sortId.value, descending.value);
  });
  const visibleIds = computed(() => visible.value.map((l) => l.uuid));
  /** Shown boxes grouped by frame, frames in order of their first box. */
  const frames = computed<FrameGroup[]>(() => {
    const groups = new Map<string, FrameGroup>();
    for (const loc of visible.value) {
      const group = groups.get(loc.source_id);
      if (group) group.boxes.push(loc);
      else groups.set(loc.source_id, { sourceId: loc.source_id, boxes: [loc] });
    }
    return [...groups.values()];
  });
  const filtering = computed(
    () => status.value !== "all" || text.value.trim() !== "",
  );

  function clearFilters() {
    status.value = "all";
    text.value = "";
  }

  return {
    status, text, sortId, descending, tileSize, inspectorOpen, queryOpen, groupBy, inspectorWidth, stageShare,
    visible, visibleIds, frames, filtering, clearFilters,
  };
});
