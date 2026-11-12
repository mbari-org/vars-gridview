import { defineStore } from "pinia";
import { ref, watch } from "vue";
import { api } from "@/api/client";
import type { StoredQuery } from "@/api/types";
import { checkBody, sameQuery, type NamedBody, type QueryBody } from "@/lib/querydoc";
import { load, save } from "@/lib/storage";
import { plural } from "@/lib/labels";
import { useSession } from "@/stores/session";
import { useToasts } from "@/stores/toasts";

/** The user's saved queries and recent runs, kept by the server. */
export const useLibrary = defineStore("library", () => {
  const session = useSession();
  const toasts = useToasts();
  const saved = ref<StoredQuery[]>([]);
  const recent = ref<StoredQuery[]>([]);
  const ready = ref(false);
  /** Bumped to ask the library panel to start saving the current query. */
  const saveRequests = ref(0);

  function fail(title: string, error: unknown) {
    toasts.push("error", title, (error as Error).message);
  }

  async function refresh() {
    try {
      const got = await api.library();
      saved.value = got.saved;
      recent.value = got.recent;
      ready.value = true;
      await adoptBrowserHistory();
    } catch (error) {
      fail("Could not load your queries", error);
    }
  }

  // Recent queries used to live in this browser; move them to the server once.
  async function adoptBrowserHistory() {
    const key = `${session.username}:history`;
    const old = load<{ filters: unknown[]; pageSize?: number; vector?: unknown }[]>(key, []);
    if (!old.length) return;
    for (const h of [...old].reverse()) {
      try {
        await api.recordRun(checkBody({ filters: h.filters, vector: h.vector, page_size: h.pageSize }));
      } catch {
        // An entry the server can't take isn't worth keeping.
      }
    }
    save(key, []);
    recent.value = (await api.library()).recent;
  }

  watch(
    () => [session.status, session.username] as const,
    ([status]) => {
      saved.value = [];
      recent.value = [];
      ready.value = false;
      if (status === "signed-in") refresh();
    },
    { immediate: true },
  );

  function upsert(list: StoredQuery[], query: StoredQuery, first = false): StoredQuery[] {
    const rest = list.filter((q) => q.id !== query.id);
    return first ? [query, ...rest] : list.some((q) => q.id === query.id) ? list.map((q) => (q.id === query.id ? query : q)) : [...rest, query];
  }

  async function saveQuery(item: NamedBody): Promise<StoredQuery | null> {
    try {
      const query = await api.saveQuery(item);
      saved.value = [...saved.value, query];
      return query;
    } catch (error) {
      fail("Could not save the query", error);
      return null;
    }
  }

  async function importQueries(items: NamedBody[]): Promise<StoredQuery[]> {
    if (!items.length) return [];
    try {
      const added = await api.importQueries(items);
      saved.value = [...saved.value, ...added];
      toasts.push("success", `Saved ${plural(added.length, "query", "queries")}`);
      return added;
    } catch (error) {
      fail("Could not import the queries", error);
      return [];
    }
  }

  async function update(id: string, patch: Partial<NamedBody>): Promise<StoredQuery | null> {
    try {
      const query = await api.updateQuery(id, patch);
      recent.value = recent.value.filter((q) => q.id !== id);
      saved.value = upsert(saved.value, query);
      return query;
    } catch (error) {
      fail("Could not update the query", error);
      return null;
    }
  }

  /** Delete a saved query, with a way back. */
  async function remove(id: string) {
    const index = saved.value.findIndex((q) => q.id === id);
    const query = saved.value[index];
    if (!query) return;
    saved.value = saved.value.filter((q) => q.id !== id);
    try {
      await api.deleteQuery(id);
    } catch (error) {
      saved.value = [...saved.value.slice(0, index), query, ...saved.value.slice(index)];
      fail("Could not delete the query", error);
      return;
    }
    toasts.push("info", `Deleted "${query.name}"`, undefined, {
      label: "Undo",
      run: async () => {
        const back = await saveQuery({ name: query.name, description: query.description, body: query.body });
        if (!back) return;
        const ids = saved.value.map((q) => q.id).filter((i) => i !== back.id);
        ids.splice(index, 0, back.id);
        await reorder(ids);
      },
    });
  }

  async function reorder(ids: string[]) {
    const byId = new Map(saved.value.map((q) => [q.id, q]));
    const before = saved.value;
    saved.value = ids.map((i) => byId.get(i)).filter((q): q is StoredQuery => !!q);
    try {
      await api.orderQueries(ids);
    } catch (error) {
      saved.value = before;
      fail("Could not reorder", error);
    }
  }

  /** Note a run; the server keeps recent queries unique and counts runs. */
  async function recordRun(body: QueryBody) {
    try {
      const query = await api.recordRun(body);
      recent.value = upsert(recent.value, query, true).slice(0, 50);
      const now = query.last_run_at;
      // Saved queries asking the same thing count the run too.
      saved.value = saved.value.map((q) =>
        sameQuery(q.body, body) ? { ...q, last_run_at: now, run_count: q.run_count + 1 } : q,
      );
    } catch {
      // History is a convenience; the query itself already ran.
    }
  }

  async function forget(id: string) {
    recent.value = recent.value.filter((q) => q.id !== id);
    await api.deleteQuery(id).catch(() => undefined);
  }

  async function clearRecent() {
    const before = recent.value;
    recent.value = [];
    try {
      await api.clearRecent();
    } catch (error) {
      recent.value = before;
      fail("Could not clear recent queries", error);
    }
  }

  return { saved, recent, ready, saveRequests, refresh, saveQuery, importQueries, update, remove, reorder, recordRun, forget, clearRecent };
});
