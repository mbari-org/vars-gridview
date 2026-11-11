// Pure selection rules for the grid, shared by mouse and keyboard.

export interface SelectionState {
  selected: Set<string>;
  anchor: string | null;
  focus: string | null;
}

export type Modifier = "none" | "toggle" | "range" | "range-add";

export function emptySelection(): SelectionState {
  return { selected: new Set(), anchor: null, focus: null };
}

function rangeBetween(order: string[], a: string, b: string): string[] {
  const i = order.indexOf(a);
  const j = order.indexOf(b);
  if (i < 0 || j < 0) return [b];
  return order.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/** Apply a click (or keyboard move) on *uuid* to the selection. */
export function select(
  state: SelectionState,
  order: string[],
  uuid: string,
  modifier: Modifier,
): SelectionState {
  if (modifier === "toggle") {
    const selected = new Set(state.selected);
    if (selected.has(uuid)) selected.delete(uuid);
    else selected.add(uuid);
    return { selected, anchor: uuid, focus: uuid };
  }
  const anchor =
    state.anchor && order.includes(state.anchor) ? state.anchor : null;
  if ((modifier === "range" || modifier === "range-add") && anchor) {
    const range = rangeBetween(order, anchor, uuid);
    const selected =
      modifier === "range-add" ? new Set([...state.selected, ...range]) : new Set(range);
    return { selected, anchor, focus: uuid };
  }
  return { selected: new Set([uuid]), anchor: uuid, focus: uuid };
}

/** Drop anything no longer in *visible* (filtered out or deleted). */
export function retain(state: SelectionState, visible: Set<string>): SelectionState {
  const selected = new Set([...state.selected].filter((u) => visible.has(u)));
  if (
    selected.size === state.selected.size &&
    (!state.focus || visible.has(state.focus))
  ) {
    return state;
  }
  return {
    selected,
    anchor: state.anchor && visible.has(state.anchor) ? state.anchor : null,
    focus: state.focus && visible.has(state.focus) ? state.focus : null,
  };
}

/** Index reached by an arrow key in a grid of *columns*, or null at an edge. */
export function step(
  index: number,
  key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
  columns: number,
  count: number,
): number | null {
  const next = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowUp: index - columns,
    ArrowDown: index + columns,
  }[key];
  return next >= 0 && next < count ? next : null;
}
