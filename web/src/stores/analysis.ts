import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import { api } from "@/api/client";
import type { Localization, Suggestion, VectorStatus } from "@/api/types";
import { plural } from "@/lib/labels";
import { usePrefs } from "@/stores/prefs";
import { useResults } from "@/stores/results";
import { useToasts } from "@/stores/toasts";

/** A suggestion, with the label the box had when it was made. */
export interface Suggested extends Suggestion {
  at: string;
}

const BATCH = 250;

/**
 * What embeddings say about the loaded boxes: similarity scores, label
 * suggestions from their neighbours across VARS, and a 2D map. All of it
 * belongs to the page and is dropped when another loads.
 */
export const useAnalysis = defineStore("analysis", () => {
  const results = useResults();
  const { prefs } = usePrefs();
  const toasts = useToasts();

  const status = ref<VectorStatus | null>(null);
  const scores = shallowRef<Record<string, number>>({});
  /** What the scores measure, e.g. "Similarity to 3 boxes". */
  const scoreSource = ref<string | null>(null);
  const suggestions = shallowRef<Record<string, Suggested>>({});
  const classifying = ref<{ done: number; total: number } | null>(null);
  const layout = shallowRef<Record<string, [number, number]>>({});
  const mapping = ref(false);
  const scoring = ref(false);
  /** Image measurements (sharpness etc.) by box, filled in on demand. */
  const metrics = shallowRef<Record<string, Record<string, number>>>({});
  const measuring = ref<{ done: number; total: number } | null>(null);
  /** Outlier score within the label and look-alikes-together order, by box. */
  const arrangement = shallowRef<Record<string, { outlier: number | null; order: number; cluster: number }>>({});
  const arranging = ref(false);

  watch(
    () => results.resultSet,
    () => {
      scores.value = {};
      scoreSource.value = null;
      suggestions.value = {};
      layout.value = {};
      metrics.value = {};
      arrangement.value = {};
    },
  );

  async function loadStatus() {
    try {
      status.value = await api.vectorStatus();
    } catch (error) {
      toasts.push("error", "Could not reach the embedding services", (error as Error).message);
    }
    return status.value;
  }

  function scoreOf(loc: Localization): number | null {
    return scores.value[loc.uuid] ?? loc.score ?? null;
  }

  /** Score every loaded box by similarity to *anchors*. */
  async function scoreSimilarity(anchors: string[]) {
    if (!anchors.length || scoring.value) return false;
    scoring.value = true;
    try {
      scores.value = await api.similarity(results.order, anchors, prefs.similarityModel);
      scoreSource.value = `Similarity to ${plural(anchors.length, "box", "boxes")}`;
      return true;
    } catch (error) {
      toasts.push("error", "Similarity failed", (error as Error).message);
      return false;
    } finally {
      scoring.value = false;
    }
  }

  /** Score every loaded box by how well it matches a description. */
  async function rankByText(text: string) {
    if (!text.trim() || scoring.value) return false;
    scoring.value = true;
    try {
      scores.value = await api.similarity(results.order, [], prefs.searchModel, text.trim());
      scoreSource.value = `Match to "${text.trim()}"`;
      return true;
    } catch (error) {
      toasts.push("error", "Ranking by description failed", (error as Error).message);
      return false;
    } finally {
      scoring.value = false;
    }
  }

  /** Ask each box's neighbours across VARS what it is. */
  async function classify(uuids: string[]) {
    if (!uuids.length || classifying.value) return;
    const at = Object.fromEntries(uuids.map((u) => [u, results.items[u]?.concept ?? ""]));
    classifying.value = { done: 0, total: uuids.length };
    const set = results.resultSet;
    try {
      for (let i = 0; i < uuids.length; i += BATCH) {
        const batch = uuids.slice(i, i + BATCH);
        const out = await api.classify(batch, prefs.classifyModel, prefs.neighbors, prefs.threshold);
        if (set !== results.resultSet) return;
        const next = { ...suggestions.value };
        for (const [uuid, s] of Object.entries(out)) next[uuid] = { ...s, at: at[uuid] };
        suggestions.value = next;
        classifying.value = { done: Math.min(i + BATCH, uuids.length), total: uuids.length };
      }
      const doubtful = uuids.filter((u) => doubts(results.items[u])).length;
      toasts.push(
        "success",
        `Checked ${plural(uuids.length, "label")}`,
        doubtful ? `${plural(doubtful, "box", "boxes")} may be mislabeled` : "Neighbours agree with every label",
      );
    } catch (error) {
      toasts.push("error", "Suggesting labels failed", (error as Error).message);
    } finally {
      classifying.value = null;
    }
  }

  /** How much the neighbours back the box's current label. */
  function agreement(loc: Localization | undefined): number | null {
    const s = loc && suggestions.value[loc.uuid];
    if (!loc || !s) return null;
    if (loc.concept === s.at) return s.agreement;
    // Relabeled since: read the new label off the same vote.
    const concept = s.concepts.find((v) => v.name === loc.concept)?.p;
    if (concept !== undefined) return concept;
    return s.ranks.find((v) => v.name === loc.concept)?.p ?? 0;
  }

  /** The neighbours lean to a different label than the box has. */
  function doubts(loc: Localization | undefined): boolean {
    const s = loc && suggestions.value[loc.uuid];
    if (!loc || !s?.suggestion) return false;
    // The server placed the suggestion in the concept tree for the label it
    // saw: a genus next to its own species is not a mistake.
    if (loc.concept === s.at) return s.relation === "differs";
    return s.suggestion.name !== loc.concept && (agreement(loc) ?? 0) < 0.5;
  }

  const doubtful = computed(
    () => new Set(results.list.filter((l) => doubts(l)).map((l) => l.uuid)),
  );
  const checked = computed(() => Object.keys(suggestions.value).length);

  async function buildMap(uuids: string[]) {
    if (mapping.value || !uuids.length) return;
    mapping.value = true;
    const set = results.resultSet;
    try {
      const out = await api.embeddingMap(uuids, prefs.similarityModel);
      if (set === results.resultSet) layout.value = out;
    } catch (error) {
      toasts.push("error", "Could not build the map", (error as Error).message);
    } finally {
      mapping.value = false;
    }
  }

  /** Measure boxes not measured yet (sorting by sharpness etc. needs it). */
  async function measure(uuids: string[]) {
    const todo = uuids.filter((u) => !metrics.value[u]);
    if (!todo.length || measuring.value) return;
    const set = results.resultSet;
    measuring.value = { done: 0, total: todo.length };
    try {
      for (let i = 0; i < todo.length; i += 200) {
        const out = await api.metrics(todo.slice(i, i + 200));
        if (set !== results.resultSet) return;
        metrics.value = { ...metrics.value, ...out };
        measuring.value = { done: Math.min(i + 200, todo.length), total: todo.length };
      }
    } catch (error) {
      toasts.push("error", "Measuring images failed", (error as Error).message);
    } finally {
      measuring.value = null;
    }
  }

  /** Score outliers and order look-alikes together, for these boxes. */
  async function arrange(uuids: string[]) {
    if (arranging.value || !uuids.length) return;
    if (uuids.every((u) => arrangement.value[u])) return;
    arranging.value = true;
    const set = results.resultSet;
    try {
      const out = await api.arrange(uuids, prefs.similarityModel);
      if (set === results.resultSet) arrangement.value = out;
    } catch (error) {
      toasts.push("error", "Arranging by similarity failed", (error as Error).message);
    } finally {
      arranging.value = false;
    }
  }

  function metricOf(loc: Localization, name: string): number | null {
    return metrics.value[loc.uuid]?.[name] ?? null;
  }

  function clearScores() {
    scores.value = {};
    scoreSource.value = null;
  }

  return {
    status, scores, scoreSource, suggestions, classifying, layout, mapping, scoring,
    metrics, measuring, arrangement, arranging, doubtful, checked,
    loadStatus, scoreOf, scoreSimilarity, rankByText, classify, agreement, doubts, buildMap, clearScores,
    measure, metricOf, arrange,
  };
});
