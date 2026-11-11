// Layout math for the virtualized tile grid.

export interface GridLayout {
  columns: number;
  rows: number;
  cell: number; // tile pitch including gap
  tile: number;
  gap: number;
  padding: number;
  height: number;
}

export function gridLayout(
  width: number,
  count: number,
  tileSize: number,
  gap = 8,
  padding = 16,
): GridLayout {
  const usable = Math.max(width - padding * 2, tileSize);
  const columns = Math.max(1, Math.floor((usable + gap) / (tileSize + gap)));
  // Grow tiles to fill the row instead of leaving a ragged right edge.
  const tile = Math.floor((usable - gap * (columns - 1)) / columns);
  const rows = Math.ceil(count / columns);
  const cell = tile + gap;
  return {
    columns,
    rows,
    cell,
    tile,
    gap,
    padding,
    height: rows ? padding * 2 + rows * cell - gap : 0,
  };
}

/** First and last (exclusive) item index to render for a scroll window. */
export function visibleRange(
  layout: GridLayout,
  scrollTop: number,
  viewportHeight: number,
  count: number,
  overscanRows = 2,
): [number, number] {
  const firstRow = Math.max(
    0,
    Math.floor((scrollTop - layout.padding) / layout.cell) - overscanRows,
  );
  const lastRow = Math.ceil(
    (scrollTop + viewportHeight - layout.padding) / layout.cell,
  ) + overscanRows;
  return [
    Math.min(firstRow * layout.columns, count),
    Math.min(lastRow * layout.columns, count),
  ];
}
