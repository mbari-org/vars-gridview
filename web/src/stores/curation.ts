import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import { api } from "@/api/client";
import type { DuplicatePair, SignOff } from "@/api/types";
import {
  frameStatus,
  trainingState,
  type FrameStatus,
  type SignOffs,
  type TrainingState,
} from "@/lib/coverage";
import { groupPairs } from "@/lib/duplicates";
import { plural } from "@/lib/labels";
import { load, save } from "@/lib/storage";
import { usePrefs } from "@/stores/prefs";
import { useQuery } from "@/stores/query";
import { useSession } from "@/stores/session";
import { useResults } from "@/stores/results";
import { useStage } from "@/stores/stage";
import { useToasts } from "@/stores/toasts";

/**
 * Training-set curation: frames checked per class (kept by the server for
 * everyone), and near-duplicate boxes found across VARS.
 */
export const useCuration = defineStore("curation", () => {
  const results = useResults();
  const stage = useStage();
  const toasts = useToasts();
  const query = useQuery();
  const { prefs } = usePrefs();

  /**
   * The classes being checked: what E signs off and what the Coverage
   * filter counts. Exact concepts; a new query's concept filter sets them.
   */
  const classes = ref<string[]>([]);
  let queryClasses = "";
  // Per user, like the query being built; a reload keeps the campaign.
  const session = useSession();
  const key = () => `${session.username}:coverageClasses`;
  watch(
    () => session.username,
    () => {
      classes.value = load<string[]>(key(), []);
      // Only a change to the query's concepts replaces what was kept.
      queryClasses = conceptKey();
    },
    { immediate: true },
  );
  watch(classes, (v) => save(key(), v));

  /** Sign-offs by imaged moment and concept, for moments of loaded boxes. */
  const signoffs = shallowRef<SignOffs>({});
  /** Frames being signed off or reopened. */
  const busy = shallowRef<ReadonlySet<string>>(new Set());
  let asked = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The last sign-off toast; a walk through frames keeps only the newest. */
  let lastToast: number | null = null;

  function store(found: SignOff[]) {
    const next: Record<string, Record<string, SignOff>> = { ...signoffs.value };
    for (const s of found) {
      for (const m of s.moments) next[m] = { ...next[m], [s.concept]: s };
    }
    signoffs.value = next;
  }

  function forget(moments: string[], concepts: string[]) {
    const next: Record<string, Record<string, SignOff>> = { ...signoffs.value };
    for (const m of moments) {
      if (!next[m]) continue;
      next[m] = Object.fromEntries(Object.entries(next[m]).filter(([c]) => !concepts.includes(c)));
    }
    signoffs.value = next;
  }

  async function lookup() {
    const moments = [...new Set(Object.values(results.items).map((l) => l.imaged_moment_uuid))].filter(
      (m) => !asked.has(m),
    );
    if (!moments.length) return;
    moments.forEach((m) => asked.add(m));
    const resultSet = results.resultSet;
    try {
      const found = Object.values(await api.signOffs(moments)).flat();
      if (resultSet === results.resultSet && found.length) store(found);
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
      const named = conceptKey();
      if (named && named !== queryClasses) classes.value = named.split("\n");
      queryClasses = named;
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

  /**
   * The query's classes, as one comparable string: a sign-off filter's
   * concepts, else its exact concept filter's.
   */
  function conceptKey(): string {
    const of = (kinds: string[]) => query.filters.filter((f) => kinds.includes(f.kind)).flatMap((f) => f.values);
    const coverage = of(["signed-off", "not-signed-off"]);
    const named = coverage.length ? coverage : of(["concept"]);
    return [...new Set(named)].sort().join("\n");
  }

  function status(sourceId: string): FrameStatus {
    return frameStatus(results.onSameFrame(sourceId), signoffs.value, classes.value, stage.loaded.has(sourceId));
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

  /** Each of *concepts* is fully boxed on this frame, or absent: say so, for everyone. */
  async function signOff(sourceId: string, concepts: string[], announce = true): Promise<boolean> {
    if (!concepts.length) return false;
    setBusy(sourceId, true);
    try {
      const found = await api.signOff(sourceId, concepts);
      store(found);
      // The server read the frame afresh; pick up boxes this page lacks.
      if (found.some((s) => s.boxes.some((u) => !results.items[u]))) await stage.ensure(sourceId, true);
      if (announce) {
        if (lastToast !== null) toasts.dismiss(lastToast);
        lastToast = toasts.push("success", `Signed off ${listed(concepts)}`, found.map(describeSignOff).join("; "), {
          label: "Undo",
          run: () => reopen(sourceId, concepts, false),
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

  async function reopen(sourceId: string, concepts: string[], announce = true): Promise<boolean> {
    if (!concepts.length) return false;
    const moments = [...new Set(results.onSameFrame(sourceId).map((l) => l.imaged_moment_uuid))];
    setBusy(sourceId, true);
    try {
      await api.reopen(sourceId, concepts);
      forget(moments, concepts);
      if (announce) {
        toasts.push("info", `Reopened ${listed(concepts)}`, "No longer signed off on this frame.", {
          label: "Undo",
          run: () => signOff(sourceId, concepts, false),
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

  return { classes, signoffs, busy, status, training, signOff, reopen, nearPairs, nearGroups, searching, findNear, clearNear };
});

/** "Nanomia", "Nanomia and Aegina", "3 classes". */
export function listed(concepts: readonly string[]): string {
  if (concepts.length <= 2) return concepts.join(" and ");
  return `${concepts.length} classes`;
}

export function describeSignOff(s: SignOff): string {
  return s.boxes.length ? `${s.concept}: ${plural(s.boxes.length, "box", "boxes")}` : `${s.concept}: none here`;
}
