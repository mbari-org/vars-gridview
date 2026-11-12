import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type { Localization } from "@/api/types";
import { load, save } from "@/lib/storage";
import {
  matchesFilters,
  SORT_OPTIONS,
  sortLocalizations,
  type SortContext,
  type SortKey,
  type Tri,
} from "@/lib/view";
import { findDuplicates } from "@/lib/duplicates";
import { useAnalysis } from "@/stores/analysis";
import { useQuery } from "@/stores/query";
import { useResults } from "@/stores/results";

/** One frame in the gallery, with its shown boxes in display order. */
export interface FrameGroup {
  sourceId: string;
  boxes: Localization[];
}

export type GroupBy = "box" | "frame" | "map";
export const DEFAULT_INSPECTOR_WIDTH = 420;
export const DEFAULT_STAGE_SHARE = 0.55;

/** How the loaded page is shown: filters, sort, layout and tile size. */
export const useView = defineStore("view", () => {
  const results = useResults();
  const analysis = useAnalysis();
  const query = useQuery();
  const verified = ref<Tri>("any");
  const training = ref<Tri>("any");
  /** Only boxes whose neighbours doubt the label. */
  const doubtfulOnly = ref(false);
  /** Only boxes drawn twice (near-identical boxes on one frame). */
  const duplicatesOnly = ref(false);
  const text = ref("");
  /** Detector confidence range shown (0..1). */
  const confidence = ref<[number, number]>([0, 1]);
  const sortId = ref<string>(load("sort", "query"));
  const descending = ref<boolean>(load("descending", false));
  /** Second sort key, for ties ("" for none). */
  const thenId = ref<string>(load("thenSort", ""));
  const thenDescending = ref<boolean>(load("thenDescending", false));
  const tileSize = ref(load("tileSize", 180));
  const inspectorOpen = ref(load("inspectorOpen", true));
  const queryOpen = ref(load("queryOpen", true));
  const groupBy = ref<GroupBy>(load("groupBy", "box"));
  const inspectorWidth = ref<number>(load("inspectorWidth", DEFAULT_INSPECTOR_WIDTH));
  /** Share of the side panel's height given to the frame (the rest: details). */
  const stageShare = ref<number>(load("stageShare", DEFAULT_STAGE_SHARE));

  watch(sortId, (v) => save("sort", v));
  watch(descending, (v) => save("descending", v));
  watch(thenId, (v) => save("thenSort", v));
  watch(thenDescending, (v) => save("thenDescending", v));
  watch(tileSize, (v) => save("tileSize", v));
  watch(inspectorOpen, (v) => save("inspectorOpen", v));
  watch(queryOpen, (v) => save("queryOpen", v));
  watch(groupBy, (v) => save("groupBy", v));
  watch(inspectorWidth, (v) => save("inspectorWidth", v));
  watch(stageShare, (v) => save("stageShare", v));

  // Picking a sort sets its natural direction (scores: highest first).
  watch(sortId, (id) => {
    descending.value = !!SORT_OPTIONS.find((o) => o.id === id)?.descendingByDefault;
  });
  watch(thenId, (id) => {
    thenDescending.value = !!SORT_OPTIONS.find((o) => o.id === id)?.descendingByDefault;
  });
  // A page from a description or example search arrives best match first.
  watch(
    () => results.resultSet,
    () => {
      if (query.list) {
        sortId.value = "list";
        descending.value = false;
      } else if (results.list.some((l) => l.score != null)) {
        sortId.value = "similarity";
        descending.value = true;
      } else if (["similarity", "doubt", "suggested", "list"].includes(sortId.value)) {
        sortId.value = "query";
      }
      doubtfulOnly.value = false;
      duplicatesOnly.value = false;
    },
  );

  const ctx: SortContext = {
    score: (l) => analysis.scoreOf(l),
    agreement: (l) => analysis.agreement(l),
    suggestion: (l) => analysis.suggestions[l.uuid]?.suggestion?.name ?? null,
    metric: (l, name) => analysis.metricOf(l, name),
    outlier: (l) => analysis.arrangement[l.uuid]?.outlier ?? null,
    order: (l) => analysis.arrangement[l.uuid]?.order ?? null,
    listIndex: (l) => query.list?.order[l.uuid] ?? null,
  };

  /** Groups of near-identical boxes on the page, best copy first. */
  const duplicates = computed(() => findDuplicates(results.list));
  const duplicateIds = computed(() => new Set(duplicates.value.flat().map((l) => l.uuid)));
  /** Every copy but the best in each group: what to delete. */
  const extraCopies = computed(() => duplicates.value.flatMap((g) => g.slice(1).map((l) => l.uuid)));

  const filtered = computed(() => {
    let only: ReadonlySet<string> | null = doubtfulOnly.value ? analysis.doubtful : null;
    if (duplicatesOnly.value) {
      only = only ? new Set([...only].filter((u) => duplicateIds.value.has(u))) : duplicateIds.value;
    }
    const f = {
      verified: verified.value,
      training: training.value,
      text: text.value,
      only,
      confidence: confidence.value,
    };
    return results.list.filter((l) => matchesFilters(l, f));
  });
  const sortKeys = computed<SortKey[]>(() => [
    { id: sortId.value, descending: descending.value },
    ...(thenId.value ? [{ id: thenId.value, descending: thenDescending.value }] : []),
  ]);
  const visible = computed(() => sortLocalizations(filtered.value, sortKeys.value, false, ctx));
  const visibleIds = computed(() => visible.value.map((l) => l.uuid));

  // Sorting by an image measurement measures what is shown.
  watch(
    [sortKeys, () => results.resultSet],
    () => {
      const options = sortKeys.value.map((k) => SORT_OPTIONS.find((o) => o.id === k.id));
      if (options.some((o) => o?.metric)) analysis.measure(results.order);
      if (options.some((o) => o?.arrange)) analysis.arrange(results.order);
    },
    { immediate: true },
  );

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
    () =>
      verified.value !== "any" ||
      training.value !== "any" ||
      doubtfulOnly.value ||
      duplicatesOnly.value ||
      confidence.value[0] > 0 ||
      confidence.value[1] < 1 ||
      text.value.trim() !== "",
  );

  function clearFilters() {
    verified.value = "any";
    training.value = "any";
    doubtfulOnly.value = false;
    duplicatesOnly.value = false;
    confidence.value = [0, 1];
    text.value = "";
  }

  return {
    verified, training, confidence, doubtfulOnly, duplicatesOnly, duplicates, extraCopies, text, sortId, descending, thenId, thenDescending,
    tileSize, inspectorOpen, queryOpen, groupBy, inspectorWidth, stageShare,
    visible, visibleIds, frames, filtering, clearFilters,
  };
});
