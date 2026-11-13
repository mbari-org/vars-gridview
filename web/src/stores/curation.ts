import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import { api } from "@/api/client";
import type { DuplicatePair, SignOff } from "@/api/types";
import { frameStatus, trainingState, type FrameStatus, type TrainingState } from "@/lib/coverage";
import { groupPairs } from "@/lib/duplicates";
import { plural } from "@/lib/labels";
import { usePrefs } from "@/stores/prefs";
import { useResults } from "@/stores/results";
import { useStage } from "@/stores/stage";
import { useToasts } from "@/stores/toasts";

/**
 * Training-set curation: frames signed off as fully boxed (kept by the
 * server for everyone), and near-duplicate boxes found across VARS.
 */
export const useCuration = defineStore("curation", () => {
  const results = useResults();
  const stage = useStage();
  const toasts = useToasts();
  const { prefs } = usePrefs();

  /** Sign-offs by imaged moment, for moments of loaded boxes. */
  const signoffs = shallowRef<Record<string, SignOff>>({});
  /** Frames being signed off or reopened. */
  const busy = shallowRef<ReadonlySet<string>>(new Set());
  let asked = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The last sign-off toast; a walk through frames keeps only the newest. */
  let lastToast: number | null = null;

  async function lookup() {
    const moments = [...new Set(Object.values(results.items).map((l) => l.imaged_moment_uuid))].filter(
      (m) => !asked.has(m),
    );
    if (!moments.length) return;
    moments.forEach((m) => asked.add(m));
    const resultSet = results.resultSet;
    try {
      const found = await api.signOffs(moments);
      if (resultSet === results.resultSet && Object.keys(found).length) {
        signoffs.value = { ...signoffs.value, ...found };
      }
    } catch {
      // Unknown status shows as not signed off; asking again on the next page.
      moments.forEach((m) => asked.delete(m));
    }
  }

  watch(
    () => results.resultSet,
    () => {
      signoffs.value = {};
      asked = new Set();
      nearPairs.value = [];
    },
  );
  // New boxes (pages, whole frames, copies) may sit on signed-off frames.
  watch(
    () => results.items,
    () => {
      clearTimeout(timer);
      timer = setTimeout(lookup, 150);
    },
  );

  function status(sourceId: string): FrameStatus {
    return frameStatus(results.onSameFrame(sourceId), signoffs.value, stage.loaded.has(sourceId));
  }

  function training(sourceId: string): TrainingState {
    return trainingState(results.onSameFrame(sourceId));
  }

  function setBusy(sourceId: string, on: boolean) {
    const next = new Set(busy.value);
    if (on) next.add(sourceId);
    else next.delete(sourceId);
    busy.value = next;
  }

  function forget(moments: string[]) {
    const next = { ...signoffs.value };
    for (const m of moments) delete next[m];
    signoffs.value = next;
  }

  /** Every object on this frame is boxed: say so, for everyone. */
  async function signOff(sourceId: string, announce = true): Promise<boolean> {
    setBusy(sourceId, true);
    try {
      const signoff = await api.signOff(sourceId);
      const next = { ...signoffs.value };
      for (const m of signoff.moments) next[m] = signoff;
      signoffs.value = next;
      // The server read the frame afresh; pick up boxes this page lacks.
      if (signoff.boxes.some((u) => !results.items[u])) await stage.ensure(sourceId, true);
      if (announce) {
        if (lastToast !== null) toasts.dismiss(lastToast);
        lastToast = toasts.push("success", "Signed off: every object is boxed", `${plural(signoff.boxes.length, "box", "boxes")} on the frame.`, {
          label: "Undo",
          run: () => reopen(sourceId, false),
        });
      }
      return true;
    } catch (error) {
      toasts.push("error", "Could not sign off the frame", (error as Error).message);
      return false;
    } finally {
      setBusy(sourceId, false);
    }
  }

  async function reopen(sourceId: string, announce = true): Promise<boolean> {
    const moments = [...new Set(results.onSameFrame(sourceId).map((l) => l.imaged_moment_uuid))];
    setBusy(sourceId, true);
    try {
      await api.reopen(sourceId);
      forget(moments);
      if (announce) {
        toasts.push("info", "Frame reopened", "It is no longer signed off.", {
          label: "Undo",
          run: () => signOff(sourceId, false),
        });
      }
      return true;
    } catch (error) {
      toasts.push("error", "Could not reopen the frame", (error as Error).message);
      return false;
    } finally {
      setBusy(sourceId, false);
    }
  }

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

  return { signoffs, busy, status, training, signOff, reopen, nearPairs, nearGroups, searching, findNear, clearNear };
});
