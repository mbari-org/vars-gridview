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
import { findDuplicates, sameLabel } from "@/lib/duplicates";
import { useAnalysis } from "@/stores/analysis";
import { useCuration } from "@/stores/curation";
import { useStage } from "@/stores/stage";
import { useQuery } from "@/stores/query";
import { useResults } from "@/stores/results";

/** One frame in the gallery, with its shown boxes in display order. */
export interface FrameGroup {
  sourceId: string;
  boxes: Localization[];
}

export type GroupBy = "box" | "frame" | "map";
/** Copies shown: none, boxes drawn twice on a frame, or near-identical anywhere. */
export type Copies = "none" | "frame" | "near";
/** Frames by sign-off: any, still to check (or changed since), or signed off. */
export type Coverage = "any" | "todo" | "done";
export const DEFAULT_INSPECTOR_WIDTH = 420;
export const DEFAULT_STAGE_SHARE = 0.55;

/** How the loaded page is shown: filters, sort, layout and tile size. */
export const useView = defineStore("view", () => {
  const results = useResults();
  const analysis = useAnalysis();
  const query = useQuery();
  const curation = useCuration();
  const stage = useStage();
  const verified = ref<Tri>("any");
  const training = ref<Tri>("any");
  /** Only boxes whose neighbors doubt the label. */
  const doubtfulOnly = ref(false);
  /** Show only copies, grouped: drawn twice on a frame, or near-identical. */
  const copies = ref<Copies>("none");
  /** Only frames still to sign off, or only signed-off ones. */
  const coverage = ref<Coverage>("any");
  /** Only frames with some boxes marked for training and some not. */
  const partialOnly = ref(false);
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
  /** On a narrow screen, the one pane showing. */
  const pane = ref<"query" | "gallery" | "inspector">("gallery");
  /** Touch: taps add to and take from the selection instead of replacing it. */
  const selectMode = ref(false);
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
      copies.value = "none";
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

  /**
   * Boxes drawn twice: near-identical boxes on one frame, best copy first.
   * Every known box counts, so a copy the query didn't return (another
   * label, say) is found once its frame is loaded whole.
   */
  const duplicates = computed(() => {
    const pageFrames = new Set(results.list.map((l) => l.source_id));
    return findDuplicates(Object.values(results.items).filter((l) => pageFrames.has(l.source_id)));
  });
  /** The groups of copies being shown. */
  const copyGroups = computed(() =>
    copies.value === "frame" ? duplicates.value : copies.value === "near" ? curation.nearGroups : [],
  );
  /** Each shown copy's group (numbered from 1) and whether it is the one to keep. */
  const copyOf = computed(() => {
    const map = new Map<string, { n: number; best: boolean }>();
    copyGroups.value.forEach((g, i) => g.forEach((l, j) => map.set(l.uuid, { n: i + 1, best: j === 0 })));
    return map;
  });
  /** Groups whose copies disagree on the label: settle the name first. */
  const conflicts = computed(() => copyGroups.value.filter((g) => !sameLabel(g)));
  /** Every copy but the best in each same-label group: what to delete. */
  const extraCopies = computed(() =>
    copyGroups.value.filter(sameLabel).flatMap((g) => g.slice(1).map((l) => l.uuid)),
  );

  /** Frames shown by sign-off and training state (memoized per pass). */
  function frameFilter(): ((sourceId: string) => boolean) | null {
    if (coverage.value === "any" && !partialOnly.value) return null;
    const memo = new Map<string, boolean>();
    return (sourceId) => {
      let keep = memo.get(sourceId);
      if (keep === undefined) {
        const state = curation.status(sourceId).state;
        keep =
          (coverage.value === "any" || (coverage.value === "done") === (state === "done")) &&
          (!partialOnly.value || curation.training(sourceId) === "partial");
        memo.set(sourceId, keep);
      }
      return keep;
    };
  }

  const filtered = computed(() => {
    const only: ReadonlySet<string> | null = doubtfulOnly.value ? analysis.doubtful : null;
    const f = {
      verified: verified.value,
      training: training.value,
      text: text.value,
      only,
      confidence: confidence.value,
    };
    const frameOk = frameFilter();
    // Copies come grouped, and may include boxes from outside the page.
    const base = copies.value === "none" ? results.list : copyGroups.value.flat();
    return base.filter((l) => matchesFilters(l, f) && (!frameOk || frameOk(l.source_id)));
  });
  const sortKeys = computed<SortKey[]>(() => [
    { id: sortId.value, descending: descending.value },
    ...(thenId.value ? [{ id: thenId.value, descending: thenDescending.value }] : []),
  ]);
  // Copies stay grouped, best first, whatever the sort.
  const visible = computed(() =>
    copies.value === "none" ? sortLocalizations(filtered.value, sortKeys.value, false, ctx) : filtered.value,
  );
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
      copies.value !== "none" ||
      coverage.value !== "any" ||
      partialOnly.value ||
      confidence.value[0] > 0 ||
      confidence.value[1] < 1 ||
      text.value.trim() !== "",
  );

  function clearFilters() {
    verified.value = "any";
    training.value = "any";
    doubtfulOnly.value = false;
    copies.value = "none";
    coverage.value = "any";
    partialOnly.value = false;
    confidence.value = [0, 1];
    text.value = "";
  }

  // Checks on whole frames load every box on the page's frames first.
  watch(
    [() => coverage.value !== "any" || partialOnly.value || copies.value === "frame", () => results.resultSet],
    ([whole]) => {
      if (whole) stage.ensureMany([...new Set(results.list.map((l) => l.source_id))]);
    },
  );

  return {
    verified, training, confidence, doubtfulOnly, copies, coverage, partialOnly, duplicates, copyGroups, copyOf, conflicts, extraCopies, text, sortId, descending, thenId, thenDescending,
    tileSize, inspectorOpen, queryOpen, pane, selectMode, groupBy, inspectorWidth, stageShare,
    visible, visibleIds, frames, filtering, clearFilters,
  };
});
