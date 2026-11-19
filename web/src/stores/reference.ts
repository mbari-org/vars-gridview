import { defineStore } from "pinia";
import { shallowRef } from "vue";
import { api } from "@/api/client";
import type { PickSource } from "@/lib/filters";

// Knowledge-base lists, fetched once per session on first use.
export const useReference = defineStore("reference", () => {
  const lists = {
    concepts: shallowRef<string[] | null>(null),
    parts: shallowRef<string[] | null>(null),
    sequences: shallowRef<string[] | null>(null),
    users: shallowRef<string[] | null>(null),
  };
  const loaders = {
    concepts: api.concepts,
    parts: api.parts,
    sequences: api.videoSequences,
    users: api.users,
  };
  const pending = new Map<string, Promise<string[]>>();

  function ensure(name: PickSource | "parts"): Promise<string[]> {
    const current = lists[name].value;
    if (current) return Promise.resolve(current);
    const waiting = pending.get(name);
    if (waiting) return waiting;
    // A reply after reset() belongs to the old session; drop it.
    const promise: Promise<string[]> = loaders[name]()
      .then((items) => {
        if (pending.get(name) === promise) lists[name].value = items;
        return items;
      })
      .finally(() => {
        if (pending.get(name) === promise) pending.delete(name);
      });
    pending.set(name, promise);
    return promise;
  }

  /** Forget the lists: the next session may be another deployment's. */
  function reset() {
    for (const list of Object.values(lists)) list.value = null;
    pending.clear();
  }

  return { ...lists, ensure, reset };
});
