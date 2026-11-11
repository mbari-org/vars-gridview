import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { describe, toConstraints, type QueryFilter } from "@/lib/filters";
import { load, save } from "@/lib/storage";
import { useSession } from "@/stores/session";
import { useResults } from "@/stores/results";
import { useSelection } from "@/stores/selection";
import { useToasts } from "@/stores/toasts";

export interface SavedQuery {
  filters: QueryFilter[];
  pageSize: number;
  ranAt: string;
}

// Plain copy; structuredClone rejects reactive proxies.
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** The query being built, and recently run ones. */
export const useQuery = defineStore("query", () => {
  const results = useResults();
  const session = useSession();
  // Per user, so people sharing a workstation don't see each other's queries.
  const key = (name: string) => `${session.username}:${name}`;
  const filters = ref<QueryFilter[]>([]);
  const pageSize = ref<number>(2000);
  const history = ref<SavedQuery[]>([]);

  watch(
    () => session.username,
    () => {
      filters.value = load(key("filters"), []);
      pageSize.value = load(key("pageSize"), 2000);
      history.value = load(key("history"), []);
    },
    { immediate: true },
  );
  watch(filters, (v) => save(key("filters"), v), { deep: true });
  watch(pageSize, (v) => save(key("pageSize"), v));
  watch(history, (v) => save(key("history"), v), { deep: true });

  const summary = computed(() => filters.value.map(describe));

  function add(filter: QueryFilter) {
    filters.value = [...filters.value, filter];
  }

  function remove(id: string) {
    filters.value = filters.value.filter((f) => f.id !== id);
  }

  function restore(saved: SavedQuery) {
    filters.value = clone(saved.filters);
    pageSize.value = saved.pageSize;
  }

  async function run() {
    const size = Math.max(1, Math.min(20000, Math.floor(pageSize.value) || 1));
    pageSize.value = size;
    try {
      await results.load(filters.value.flatMap(toConstraints), size, 0);
    } catch (error) {
      useToasts().push("error", "Query failed", (error as Error).message);
      return;
    }
    useSelection().reset();
    const key = JSON.stringify(filters.value.map(({ id: _id, ...f }) => f));
    history.value = [
      { filters: clone(filters.value), pageSize: size, ranAt: new Date().toISOString() },
      ...history.value.filter(
        (h) => JSON.stringify(h.filters.map(({ id: _id, ...f }) => f)) !== key,
      ),
    ].slice(0, 12);
  }

  return { filters, pageSize, history, summary, add, remove, restore, run };
});
