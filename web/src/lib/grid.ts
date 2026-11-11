// Layout math for the virtualized tile grid.

export interface GridLayout {
  columns: number;
  rows: number;
  cell: number; // horizontal pitch: tile width plus gap
  rowPitch: number; // vertical pitch: tile height plus gap
  tile: number; // tile width
  tileHeight: number;
  gap: number;
  padding: number;
  height: number;
}

/**
 * Columns of tiles about *tileSize* wide, stretched to fill the row.
 * *ratio* is height over width (frames are wider than they are tall).
 */
export function gridLayout(
  width: number,
  count: number,
  tileSize: number,
  gap = 8,
  padding = 16,
  ratio = 1,
): GridLayout {
  const usable = Math.max(width - padding * 2, tileSize);
  const columns = Math.max(1, Math.floor((usable + gap) / (tileSize + gap)));
  // Grow tiles to fill the row instead of leaving a ragged right edge.
  const tile = Math.floor((usable - gap * (columns - 1)) / columns);
  const tileHeight = Math.round(tile * ratio);
  const rows = Math.ceil(count / columns);
  const rowPitch = tileHeight + gap;
  return {
    columns,
    rows,
    cell: tile + gap,
    rowPitch,
    tile,
    tileHeight,
    gap,
    padding,
    height: rows ? padding * 2 + rows * rowPitch - gap : 0,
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
    Math.floor((scrollTop - layout.padding) / layout.rowPitch) - overscanRows,
  );
  const lastRow = Math.ceil(
    (scrollTop + viewportHeight - layout.padding) / layout.rowPitch,
  ) + overscanRows;
  return [
    Math.min(firstRow * layout.columns, count),
    Math.min(lastRow * layout.columns, count),
  ];
}
