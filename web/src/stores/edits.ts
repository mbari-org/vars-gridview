import { defineStore } from "pinia";
import { ref } from "vue";
import { api } from "@/api/client";
import type { Box, MutationResult } from "@/api/types";
import { plural } from "@/lib/labels";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useToasts } from "@/stores/toasts";

export type Dialog =
  | { kind: "label" }
  | { kind: "delete"; uuids: string[]; dangling: number | null; token: number }
  | { kind: "shortcuts" }
  | null;

/** Edits to localizations, one at a time, with feedback. */
export const useEdits = defineStore("edits", () => {
  const results = useResults();
  const selection = useSelection();
  const toasts = useToasts();
  const busy = ref<string | null>(null);
  const dialog = ref<Dialog>(null);

  async function run(
    description: string,
    done: string,
    call: () => Promise<MutationResult>,
  ): Promise<MutationResult | null> {
    if (busy.value) {
      toasts.push("info", `Still ${busy.value.toLowerCase()}`);
      return null;
    }
    busy.value = description;
    try {
      const result = await call();
      results.apply(result);
      if (result.concept_remapped) {
        const { requested, canonical } = result.concept_remapped;
        toasts.push("info", `"${requested}" is filed as "${canonical}"`);
      }
      if (result.failures.length) {
        toasts.push(
          "error",
          `${plural(result.failures.length, "box", "boxes")} could not be saved`,
          result.failures.slice(0, 8).map((f) => `${f.uuid.slice(0, 8)}: ${f.error}`).join("\n"),
        );
      } else {
        toasts.push("success", done);
      }
      return result;
    } catch (error) {
      toasts.push("error", `${description} failed`, (error as Error).message);
      return null;
    } finally {
      busy.value = null;
    }
  }

  const targets = () => selection.ordered;
  const n = (uuids: string[]) => plural(uuids.length, "box", "boxes");

  function label(concept: string | null, part: string | null) {
    const uuids = targets();
    if (!uuids.length) return;
    const what = [concept, part && part !== "self" ? part : null].filter(Boolean).join(" ");
    return run("Labeling", `Labeled ${n(uuids)} ${what}`, () => api.label(uuids, concept, part));
  }

  function verify(verified: boolean) {
    const uuids = targets();
    if (!uuids.length) return;
    return run(
      verified ? "Verifying" : "Unverifying",
      `${verified ? "Verified" : "Unverified"} ${n(uuids)}`,
      () => api.verify(uuids, verified),
    );
  }

  function training(value: boolean) {
    const uuids = targets();
    if (!uuids.length) return;
    return run(
      "Updating training flags",
      value ? `Marked ${n(uuids)} for training` : `Unmarked ${n(uuids)}`,
      () => api.training(uuids, value),
    );
  }

  function verifyAndTrain() {
    const uuids = targets();
    if (!uuids.length) return;
    return run("Verifying", `Verified and marked ${n(uuids)} for training`, () =>
      api.verifyAndTrain(uuids),
    );
  }

  function moveBox(uuid: string, box: Box) {
    return run("Saving box", "Box saved", () => api.moveBox(uuid, box));
  }

  let deleteToken = 0;

  /** Open the delete confirmation; it asks the server what would dangle. */
  async function askDelete() {
    const uuids = targets();
    if (!uuids.length) return;
    const token = ++deleteToken;
    const current = () => dialog.value?.kind === "delete" && dialog.value.token === token;
    dialog.value = { kind: "delete", uuids, dangling: null, token };
    try {
      const plan = await api.deletePlan(uuids);
      if (current()) dialog.value = { kind: "delete", uuids, dangling: plan.dangling_observations, token };
    } catch (error) {
      if (current()) dialog.value = null;
      toasts.push("error", "Could not prepare the delete", (error as Error).message);
    }
  }

  async function confirmDelete(deleteObservations: boolean) {
    if (dialog.value?.kind !== "delete") return;
    const { uuids } = dialog.value;
    dialog.value = null;
    await run("Deleting", `Deleted ${n(uuids)}`, () => api.delete(uuids, deleteObservations));
  }

  return {
    busy, dialog, label, verify, training, verifyAndTrain, moveBox, askDelete, confirmDelete,
  };
});
