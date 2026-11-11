import { defineStore } from "pinia";
import { computed, shallowRef, watch } from "vue";
import {
  emptySelection,
  retain,
  select,
  selectGroup,
  type Modifier,
} from "@/lib/selection";
import { useResults } from "@/stores/results";
import { useView } from "@/stores/view";

/**
 * The selected boxes, one set for the whole app.
 *
 * The grid, frame tiles and the stage all select boxes; a frame is just
 * all of its boxes. Only boxes on screen can be selected: shown tiles plus
 * the boxes on the stage's frame (the focused box's), so an action never
 * reaches something the user can't see.
 */
export const useSelection = defineStore("selection", () => {
  const view = useView();
  const results = useResults();
  const state = shallowRef(emptySelection());

  const selected = computed(() => state.value.selected);
  const focus = computed(() => state.value.focus);
  const count = computed(() => state.value.selected.size);
  const focused = computed(() => (focus.value ? results.items[focus.value] ?? null : null));
  /** Boxes on the stage's frame, page and off-page. */
  const frameIds = computed(() =>
    focused.value ? results.onSameFrame(focused.value.source_id).map((l) => l.uuid) : [],
  );
  const selectable = computed(() => new Set([...view.visibleIds, ...frameIds.value]));
  /** Selected UUIDs in display order: grid first, then the rest of the frame. */
  const ordered = computed(() => {
    const shown = new Set(view.visibleIds);
    return [
      ...view.visibleIds.filter((u) => state.value.selected.has(u)),
      ...frameIds.value.filter((u) => state.value.selected.has(u) && !shown.has(u)),
    ];
  });

  // When the focused box goes away (deleted, undone), stay on its frame:
  // focus another box there, so the stage doesn't vanish mid-task.
  let lastFrame: string | null = null;
  watch(focused, (loc) => {
    if (loc) lastFrame = loc.source_id;
  });
  watch(selectable, (ids) => {
    const had = state.value.focus;
    state.value = retain(state.value, ids);
    if (had && !state.value.focus && lastFrame) {
      const next = results.onSameFrame(lastFrame)[0];
      if (next) state.value = { ...state.value, focus: next.uuid };
    }
  });

  /** A click (or arrow key) on a grid tile. */
  function click(uuid: string, modifier: Modifier = "none") {
    state.value = select(state.value, view.visibleIds, uuid, modifier);
  }

  /** A click on a box drawn on the stage. */
  function pick(uuid: string, modifier: Modifier = "none") {
    state.value = select(state.value, frameIds.value, uuid, modifier);
  }

  /** A click on a frame tile: all of its shown boxes at once. */
  function clickFrame(sourceId: string, modifier: Modifier = "none") {
    const groups = view.frames.map((f) => f.boxes.map((b) => b.uuid));
    const index = view.frames.findIndex((f) => f.sourceId === sourceId);
    if (index >= 0) state.value = selectGroup(state.value, groups, index, modifier);
  }

  /** Move to the next or previous frame, in either grouping. */
  function stepFrame(direction: 1 | -1): boolean {
    const frames = view.frames;
    if (!frames.length) return false;
    const current = frames.findIndex((f) => f.sourceId === focused.value?.source_id);
    const next = current < 0 ? 0 : current + direction;
    if (next < 0 || next >= frames.length) return false;
    if (view.groupBy === "frame") clickFrame(frames[next].sourceId);
    else click(frames[next].boxes[0].uuid);
    return true;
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

  return {
    selected, focus, focused, count, ordered, frameIds,
    click, pick, clickFrame, stepFrame, focusOnly, selectAll, clear, reset,
  };
});
