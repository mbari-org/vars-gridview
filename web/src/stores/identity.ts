import { defineStore } from "pinia";
import { shallowRef, watch } from "vue";
import { api } from "@/api/client";
import type { DiveIdentities, Localization } from "@/api/types";
import { useResults } from "@/stores/results";

/**
 * Identity references (which observations are the same individual), per
 * dive. Loaded for the dives on the page; edits update it in place.
 */
export const useIdentity = defineStore("identity", () => {
  const results = useResults();
  const dives = shallowRef<Record<string, DiveIdentities>>({});
  const loading = new Set<string>();

  async function load(sequence: string, force = false) {
    if (!sequence || loading.has(sequence) || (dives.value[sequence] && !force)) return;
    loading.add(sequence);
    try {
      const dive = await api.identities(sequence);
      dives.value = { ...dives.value, [sequence]: dive };
    } catch {
      // Identity numbers are extra context; the page works without them.
    } finally {
      loading.delete(sequence);
    }
  }

  // The dives on a new page.
  watch(
    () => results.resultSet,
    () => {
      dives.value = {};
      const sequences = new Set(results.list.map((l) => l.video_sequence_name).filter(Boolean));
      for (const s of sequences) load(s as string);
    },
  );

  function of(loc: Localization | null | undefined): string | null {
    if (!loc?.video_sequence_name) return null;
    return dives.value[loc.video_sequence_name]?.by_observation[loc.observation_uuid] ?? null;
  }

  /** Record new values (observation -> value or null) in the loaded dives. */
  function apply(values: Record<string, string | null>) {
    const next = { ...dives.value };
    for (const [sequence, dive] of Object.entries(next)) {
      const by = { ...dive.by_observation };
      let touched = false;
      for (const [obs, value] of Object.entries(values)) {
        const here = results.list.some((l) => l.observation_uuid === obs && l.video_sequence_name === sequence) ||
          obs in by;
        if (!here) continue;
        touched = true;
        if (value === null) delete by[obs];
        else by[obs] = value;
      }
      if (touched) next[sequence] = { ...dive, by_observation: by };
    }
    dives.value = next;
  }

  function dive(sequence: string | null | undefined): DiveIdentities | null {
    return sequence ? (dives.value[sequence] ?? null) : null;
  }

  return { dives, load, of, apply, dive };
});
