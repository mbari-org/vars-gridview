import { defineStore } from "pinia";
import { computed, shallowRef, watch } from "vue";
import { emptySelection, retain, select, type Modifier } from "@/lib/selection";
import { useResults } from "@/stores/results";
import { useView } from "@/stores/view";

export const useSelection = defineStore("selection", () => {
  const view = useView();
  const results = useResults();
  const state = shallowRef(emptySelection());

  const selected = computed(() => state.value.selected);
  const focus = computed(() => state.value.focus);
  const count = computed(() => state.value.selected.size);
  const focused = computed(() => (focus.value ? results.items[focus.value] ?? null : null));
  /** Selected UUIDs in display order. */
  const ordered = computed(() => view.visibleIds.filter((u) => state.value.selected.has(u)));

  // Hidden tiles must never stay selected; an action would hit them unseen.
  watch(
    () => view.visibleIds,
    (ids) => {
      state.value = retain(state.value, new Set(ids));
    },
  );

  function click(uuid: string, modifier: Modifier = "none") {
    state.value = select(state.value, view.visibleIds, uuid, modifier);
  }

  function focusOnly(uuid: string) {
    state.value = { ...state.value, focus: uuid };
  }

  function selectAll() {
    const ids = view.visibleIds;
    state.value = {
      selected: new Set(ids),
      anchor: state.value.anchor ?? ids[0] ?? null,
      focus: state.value.focus ?? ids[0] ?? null,
    };
  }

  function clear() {
    state.value = { selected: new Set(), anchor: null, focus: state.value.focus };
  }

  function reset() {
    state.value = emptySelection();
  }

  return { selected, focus, focused, count, ordered, click, focusOnly, selectAll, clear, reset };
});
