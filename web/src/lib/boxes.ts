// Geometry for the inspector's box editor; all in source-frame pixels.

import type { Box } from "@/api/types";

export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Move a box by (dx, dy), kept inside the frame. */
export function moveBox(box: Box, dx: number, dy: number, frameW: number, frameH: number): Box {
  return {
    ...box,
    x: Math.round(Math.min(Math.max(box.x + dx, 0), Math.max(frameW - box.width, 0))),
    y: Math.round(Math.min(Math.max(box.y + dy, 0), Math.max(frameH - box.height, 0))),
  };
}

/** Drag one edge or corner; the opposite side stays put. */
export function resizeBox(
  box: Box,
  handle: Handle,
  dx: number,
  dy: number,
  frameW: number,
  frameH: number,
  minSize = 2,
): Box {
  let left = box.x;
  let top = box.y;
  let right = box.x + box.width;
  let bottom = box.y + box.height;
  if (handle.includes("w")) left = Math.min(Math.max(left + dx, 0), right - minSize);
  if (handle.includes("e")) right = Math.max(Math.min(right + dx, frameW), left + minSize);
  if (handle.includes("n")) top = Math.min(Math.max(top + dy, 0), bottom - minSize);
  if (handle.includes("s")) bottom = Math.max(Math.min(bottom + dy, frameH), top + minSize);
  const x = Math.round(left);
  const y = Math.round(top);
  return { x, y, width: Math.round(right) - x, height: Math.round(bottom) - y };
}

export function handlePoint(box: Box, handle: Handle): [number, number] {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const x = handle.includes("w") ? box.x : handle.includes("e") ? box.x + box.width : cx;
  const y = handle.includes("n") ? box.y : handle.includes("s") ? box.y + box.height : cy;
  return [x, y];
}

export const HANDLE_CURSOR: Record<Handle, string> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
};

/** View that shows *box* with context, matching the viewport's aspect. */
export function viewAround(box: Box, aspect: number, frameW: number, frameH: number): Rect {
  let w = Math.max(box.width * 3, 120);
  let h = Math.max(box.height * 3, 120);
  if (w / h > aspect) h = w / aspect;
  else w = h * aspect;
  w = Math.min(w, Math.max(frameW, frameH * aspect));
  h = w / aspect;
  return { x: box.x + box.width / 2 - w / 2, y: box.y + box.height / 2 - h / 2, w, h };
}

/** Zoom *view* by *factor* keeping point (px, py) fixed on screen. */
export function zoomAt(view: Rect, factor: number, px: number, py: number): Rect {
  return {
    x: px - (px - view.x) * factor,
    y: py - (py - view.y) * factor,
    w: view.w * factor,
    h: view.h * factor,
  };
}

export function sameBox(a: Box, b: Box): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** The box spanned by two corners (any order), clipped to the frame, in whole pixels. */
export function boxFromCorners(
  a: [number, number],
  b: [number, number],
  frameW: number,
  frameH: number,
): Box {
  const clampX = (v: number) => Math.min(Math.max(v, 0), frameW);
  const clampY = (v: number) => Math.min(Math.max(v, 0), frameH);
  const x0 = Math.round(clampX(Math.min(a[0], b[0])));
  const y0 = Math.round(clampY(Math.min(a[1], b[1])));
  const x1 = Math.round(clampX(Math.max(a[0], b[0])));
  const y1 = Math.round(clampY(Math.max(a[1], b[1])));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** What a view actually shows: widened to the viewport's aspect around its center. */
export function onScreen(view: Rect, aspect: number): Rect {
  const w = Math.max(view.w, view.h * aspect);
  const h = w / aspect;
  return { x: view.x + view.w / 2 - w / 2, y: view.y + view.h / 2 - h / 2, w, h };
}

/** Widest a view may be: the whole frame, fitted (100%). */
export function fitWidth(aspect: number, frameW: number, frameH: number): number {
  return Math.max(frameW, frameH * aspect);
}

/**
 * Keep a view on the frame: never zoomed out past the whole frame, and
 * never panned off it (an axis the frame doesn't fill stays centered).
 */
export function constrainView(view: Rect, aspect: number, frameW: number, frameH: number): Rect {
  let v = onScreen(view, aspect);
  const widest = fitWidth(aspect, frameW, frameH);
  if (v.w > widest) {
    const cx = v.x + v.w / 2;
    const cy = v.y + v.h / 2;
    v = { x: cx - widest / 2, y: cy - widest / aspect / 2, w: widest, h: widest / aspect };
  }
  const place = (start: number, size: number, frame: number) =>
    size >= frame ? (frame - size) / 2 : Math.min(Math.max(start, 0), frame - size);
  return { ...v, x: place(v.x, v.w, frameW), y: place(v.y, v.h, frameH) };
}

/**
 * Boxes containing a point, smallest first: a small box inside a big one
 * is the likelier target, and the big one is still reachable by cycling.
 */
export function boxesAt<T extends { box: Box }>(point: [number, number], items: T[]): T[] {
  const [x, y] = point;
  return items
    .map((item, order) => ({ item, order }))
    .filter(({ item: { box: b } }) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height)
    .sort((a, b) => a.item.box.width * a.item.box.height - b.item.box.width * b.item.box.height || a.order - b.order)
    .map(({ item }) => item);
}

/** The box a click picks among *hits*: after the current one, else the first. */
export function nextUnder(hits: string[], current: string | null): string | null {
  if (!hits.length) return null;
  const at = current ? hits.indexOf(current) : -1;
  return hits[(at + 1) % hits.length];
}
