import { defineStore } from "pinia";
import { shallowRef } from "vue";
import { api } from "@/api/client";
import type { PickSource } from "@/lib/filters";

// Knowledge-base lists, fetched once per page load on first use.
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
    let promise = pending.get(name);
    if (!promise) {
      promise = loaders[name]()
        .then((items) => {
          lists[name].value = items;
          return items;
        })
        .finally(() => pending.delete(name));
      pending.set(name, promise);
    }
    return promise;
  }

  return { ...lists, ensure };
});
