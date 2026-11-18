// Pre- and post-processing for a YOLO-style ONNX detector, run in the
// browser. Ported from the MBARI 1M single-class demo's js/core.js, which
// mirrors Ultralytics predict(): the same letterbox, candidates and NMS, so
// the browser finds what the Python model would.
//
// The model contract (see README): input "images", float32 NCHW RGB in
// [0, 1], any stride-32 size; output [1, 4 + classes, anchors], rows cx, cy,
// w, h in letterboxed pixels, then one score per class. Proposals are class
// agnostic, so a box's score is its best class.

export const STRIDE = 32;
export const PAD_VALUE = 114;
export const MAX_DET = 300;
export const MAX_NMS = 30000;
/** Candidates are kept down to this score so threshold changes need no rerun. */
export const CONF_FLOOR = 0.01;

/** A box in xyxy pixels with its score. */
export interface Detection {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  confidence: number;
}

export interface Letterbox {
  inW: number;
  inH: number;
  newW: number;
  newH: number;
  padX: number;
  padY: number;
  gainX: number;
  gainY: number;
}

/** Python's round(), half to even, which Ultralytics uses for sizes. */
export function pyRound(x: number): number {
  const r = Math.round(x);
  const even = Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
  return even || 0;
}

/** Ultralytics LetterBox(auto=True, center=True): the smallest stride
 * multiple holding the image scaled to fit *size*. */
export function letterbox(width: number, height: number, size: number, stride = STRIDE): Letterbox {
  const scale = Math.min(size / width, size / height);
  const newW = Math.max(pyRound(width * scale), 1);
  const newH = Math.max(pyRound(height * scale), 1);
  const dw = ((size - newW) % stride) / 2;
  const dh = ((size - newH) % stride) / 2;
  const padX = pyRound(dw - 0.1);
  const padY = pyRound(dh - 0.1);
  const inW = newW + padX + pyRound(dw + 0.1);
  const inH = newH + padY + pyRound(dh + 0.1);
  return { inW, inH, newW, newH, padX, padY, gainX: newW / width, gainY: newH / height };
}

/** RGBA bytes to a CHW float32 tensor in [0, 1]. */
export function rgbaToChw(rgba: ArrayLike<number>, width: number, height: number): Float32Array {
  const plane = width * height;
  if (rgba.length !== plane * 4) throw new Error(`expected ${plane * 4} bytes, got ${rgba.length}`);
  const out = new Float32Array(plane * 3);
  for (let i = 0, p = 0; p < plane; i += 4, p++) {
    out[p] = rgba[i] / 255;
    out[p + plane] = rgba[i + 1] / 255;
    out[p + 2 * plane] = rgba[i + 2] / 255;
  }
  return out;
}

/** Channel-major [rows, n] output to candidates above *floor*, best first.
 * Rows are cx, cy, w, h, then a score per class (at least one). */
export function candidates(data: ArrayLike<number>, rows: number, n: number, floor = CONF_FLOOR): Detection[] {
  if (rows < 5) throw new Error(`expected at least 5 output rows, got ${rows}`);
  if (data.length !== rows * n) throw new Error(`expected ${rows * n} values, got ${data.length}`);
  const out: Detection[] = [];
  for (let i = 0; i < n; i++) {
    let confidence = data[4 * n + i];
    for (let r = 5; r < rows; r++) confidence = Math.max(confidence, data[r * n + i]);
    if (!(confidence > floor)) continue;
    const cx = data[i];
    const cy = data[n + i];
    const hw = data[2 * n + i] / 2;
    const hh = data[3 * n + i] / 2;
    out.push({ x1: cx - hw, y1: cy - hh, x2: cx + hw, y2: cy + hh, confidence });
  }
  out.sort((a, b) => b.confidence - a.confidence);
  return out.length > MAX_NMS ? out.slice(0, MAX_NMS) : out;
}

export function iou(a: XYXY, b: XYXY): number {
  const w = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const h = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = w * h;
  const union = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
  return union > 0 ? inter / union : 0;
}

/** Greedy NMS over best-first candidates; drops IoU above the threshold. */
export function nms(sorted: Detection[], threshold: number, maxDet = MAX_DET): Detection[] {
  const kept: Detection[] = [];
  for (const c of sorted) {
    if (kept.every((k) => iou(k, c) <= threshold)) {
      kept.push(c);
      if (kept.length >= maxDet) break;
    }
  }
  return kept;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** Letterboxed pixels back to image pixels, clipped to the image. */
export function toImage(dets: Detection[], lb: Letterbox, width: number, height: number): Detection[] {
  const { gainX, gainY, padX, padY } = lb;
  return dets.map((d) => ({
    x1: clamp((d.x1 - padX) / gainX, 0, width),
    y1: clamp((d.y1 - padY) / gainY, 0, height),
    x2: clamp((d.x2 - padX) / gainX, 0, width),
    y2: clamp((d.y2 - padY) / gainY, 0, height),
    confidence: d.confidence,
  }));
}

/** Score above the threshold, strictly, as Ultralytics compares. */
export const above = (dets: Detection[], threshold: number) => dets.filter((d) => d.confidence > threshold);

export interface XYXY {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Detections not already boxed: none overlaps an existing box by more
 * than *threshold* IoU. */
export function unboxed<T extends XYXY>(dets: T[], existing: XYXY[], threshold: number): T[] {
  return dets.filter((d) => existing.every((e) => iou(d, e) <= threshold));
}
