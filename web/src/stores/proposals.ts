import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import { api } from "@/api/client";
import type { Localization, Suggestion } from "@/api/types";
import { m3 } from "@/backend/connection";
import { detectFrame } from "@/backend/detector";
import { bestGuess } from "@/lib/classify";
import { proposer, type Proposal, type ProposalSettings } from "@/lib/proposals";
import { useEdits } from "@/stores/edits";
import { usePrefs } from "@/stores/prefs";
import { useResults } from "@/stores/results";
import { useSession } from "@/stores/session";
import { useToasts } from "@/stores/toasts";

/** Proposals labeled per request; the embedding server takes this many at once. */
const SUGGEST_BATCH = 32;

export interface LabeledProposal extends Proposal {
  /** What it will be saved as; null until something suggests a label. */
  label: string | null;
  /** The label is the neighbors' top vote, not a decisive one. */
  weak: boolean;
  /** The annotator chose the label. */
  chosen: boolean;
}

/**
 * Object proposals on the stage's frame: the detector runs once, then the
 * annotator tunes thresholds on a live preview, checks the suggested labels,
 * and accepts what is left as new boxes for review.
 */
export const useProposals = defineStore("proposals", () => {
  const session = useSession();
  const results = useResults();
  const edits = useEdits();
  const toasts = useToasts();
  const { prefs } = usePrefs();

  const anchor = shallowRef<Localization | null>(null);
  const status = ref<"idle" | "running" | "ready" | "error">("idle");
  const error = ref("");
  /** Where the model ran and how long it took, once it has. */
  const ran = ref<{ backend: string; fallback: string | null; ms: number } | null>(null);
  const settings = ref<ProposalSettings>(preset());
  let propose: ReturnType<typeof proposer> | null = null;

  const chosen = ref<Record<string, string>>({});
  const removed = ref<Set<string>>(new Set());
  const suggestions = ref<Record<string, Suggestion | null>>({});
  const suggesting = ref(false);
  /** Vector search failed or is off: labels must be chosen by hand. */
  const noSuggestions = ref(false);
  /** The proposal the pointer is on, in the list or on the stage. */
  const hovered = ref<string | null>(null);

  function preset(): ProposalSettings {
    return { conf: prefs.proposalConf, iou: prefs.proposalIou, overlap: prefs.proposalOverlap };
  }

  const available = computed(() => !!session.detector);
  const sourceId = computed(() => anchor.value?.source_id ?? null);
  const existing = computed(() => (sourceId.value ? results.onSameFrame(sourceId.value).map((l) => l.box) : []));

  /** Detections after thresholds and boxes already there; ticks with the sliders. */
  const tuned = computed(() => {
    if (status.value !== "ready" || !propose) return { proposals: [] as Proposal[], alreadyBoxed: 0 };
    return propose(settings.value, existing.value);
  });

  const proposals = computed<LabeledProposal[]>(() =>
    tuned.value.proposals
      .filter((p) => !removed.value.has(p.key))
      .map((p) => {
        const own = chosen.value[p.key];
        if (own) return { ...p, label: own, weak: false, chosen: true };
        const guess = bestGuess(suggestions.value[p.key] ?? null);
        return { ...p, label: guess?.name ?? null, weak: guess?.weak ?? false, chosen: false };
      }),
  );
  const alreadyBoxed = computed(() => tuned.value.alreadyBoxed);
  const unlabeled = computed(() => proposals.value.filter((p) => !p.label).length);

  /** Run the detector on *loc*'s frame. */
  async function run(loc: Localization) {
    const info = session.detector;
    if (!info) return;
    close();
    anchor.value = loc;
    status.value = "running";
    settings.value = preset();
    try {
      const found = await detectFrame(m3(), info, loc);
      if (anchor.value !== loc) return;
      propose = proposer(found, loc.scale);
      ran.value = { backend: found.backend, fallback: found.fallback, ms: found.ms };
      status.value = "ready";
    } catch (e) {
      if (anchor.value !== loc) return;
      error.value = (e as Error).message;
      status.value = "error";
    }
  }

  function close() {
    anchor.value = null;
    status.value = "idle";
    error.value = "";
    ran.value = null;
    propose = null;
    chosen.value = {};
    removed.value = new Set();
    suggestions.value = {};
    noSuggestions.value = false;
    hovered.value = null;
  }

  // Ask the neighbors about proposals as they appear; each is asked once.
  let timer: ReturnType<typeof setTimeout> | undefined;
  watch(
    () => proposals.value.map((p) => p.key).join("|"),
    () => {
      clearTimeout(timer);
      timer = setTimeout(suggestMissing, 250);
    },
  );

  async function suggestMissing() {
    const at = sourceId.value;
    if (!at || suggesting.value || noSuggestions.value) return;
    const todo = proposals.value.filter((p) => !(p.key in suggestions.value));
    if (!todo.length) return;
    suggesting.value = true;
    try {
      for (let i = 0; i < todo.length; i += SUGGEST_BATCH) {
        const batch = todo.slice(i, i + SUGGEST_BATCH);
        const out = await api.suggestFor(
          at,
          batch.map((p) => p.box),
          prefs.classifyModel,
          prefs.neighbors,
          prefs.threshold,
        );
        if (sourceId.value !== at) return;
        suggestions.value = { ...suggestions.value, ...Object.fromEntries(batch.map((p, j) => [p.key, out[j]])) };
      }
    } catch (e) {
      noSuggestions.value = true;
      toasts.push("error", "Could not suggest labels for proposals", (e as Error).message);
    } finally {
      suggesting.value = false;
    }
    // Proposals that appeared meanwhile.
    if (sourceId.value === at) suggestMissing();
  }

  function setLabel(key: string, concept: string) {
    chosen.value = { ...chosen.value, [key]: concept };
  }

  function remove(key: string) {
    removed.value = new Set([...removed.value, key]);
    if (hovered.value === key) hovered.value = null;
  }

  /** Save every proposal left as a new, unverified box. */
  async function accept() {
    const info = session.detector;
    const at = sourceId.value;
    if (!info || !at || !proposals.value.length) return;
    if (unlabeled.value) {
      toasts.push("error", "Some proposals have no label", "Label or remove them first");
      return;
    }
    const boxes = proposals.value.map((p) => ({ box: p.box, concept: p.label!, confidence: p.confidence }));
    close();
    await edits.createProposals(at, info.name, boxes);
  }

  function savePreset() {
    prefs.proposalConf = settings.value.conf;
    prefs.proposalIou = settings.value.iou;
    prefs.proposalOverlap = settings.value.overlap;
  }

  const atPreset = computed(() => {
    const p = preset();
    return p.conf === settings.value.conf && p.iou === settings.value.iou && p.overlap === settings.value.overlap;
  });

  // A new page leaves the frame behind.
  watch(
    () => results.resultSet,
    () => close(),
  );

  return {
    available, anchor, sourceId, status, error, ran, settings, proposals, alreadyBoxed, unlabeled, suggestions,
    suggesting, noSuggestions, hovered, atPreset, run, close, setLabel, remove, accept, savePreset,
    resetToPreset: () => (settings.value = preset()),
  };
});
