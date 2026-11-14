import { defineStore } from "pinia";
import { shallowRef } from "vue";
import { api } from "@/api/client";
import type { DiveIdentities, Localization } from "@/api/types";
import { useResults } from "@/stores/results";

/**
 * Identity references (which observations are the same individual). Each
 * box carries its own; a whole dive's numbers load only when the identity
 * dialog needs them, since a page can span hundreds of dives.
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
      // Identity numbers are extra context; the dialog works without them.
    } finally {
      loading.delete(sequence);
    }
  }

  function of(loc: Localization | null | undefined): string | null {
    return loc?.identity ?? null;
  }

  /** Record new values (observation -> value or null) on loaded boxes and dives. */
  function apply(values: Record<string, string | null>) {
    results.setLinks("identity", values);
    const next = { ...dives.value };
    let touched = false;
    for (const [sequence, dive] of Object.entries(next)) {
      const by = { ...dive.by_observation };
      let changed = false;
      for (const [obs, value] of Object.entries(values)) {
        const here =
          obs in by || results.list.some((l) => l.observation_uuid === obs && l.video_sequence_name === sequence);
        if (!here) continue;
        changed = true;
        if (value === null) delete by[obs];
        else by[obs] = value;
      }
      if (changed) {
        next[sequence] = { ...dive, by_observation: by };
        touched = true;
      }
    }
    if (touched) dives.value = next;
  }

  function dive(sequence: string | null | undefined): DiveIdentities | null {
    return sequence ? (dives.value[sequence] ?? null) : null;
  }

  return { dives, load, of, apply, dive };
});
