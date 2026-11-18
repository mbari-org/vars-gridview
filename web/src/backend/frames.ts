// Whole frames for the frame view and frame tiles, loaded in the browser.
import { frameSource, type Framed } from "@/backend/images";
import type { M3 } from "@/backend/m3";
import { measureColor, correctColor } from "@/lib/colorCorrection";

export interface LoadedFrame {
  /** What to show: the frame itself, or a corrected or downsized copy. */
  url: string;
  /** Size in box (source) pixels. */
  w: number;
  h: number;
  /** Color correction was asked for but the image's host forbids reading it. */
  uncorrected: boolean;
}

const cache = new Map<string, Promise<LoadedFrame>>();
const CACHE_LIMIT = 300;
/** Object URLs made here (others belong to the image host or Beholder cache). */
const owned = new Set<string>();

function decode(src: string, cors: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (cors) img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load the frame"));
    img.src = src;
  });
}

async function render(m3: M3, framed: Framed, max: number | null, color: boolean): Promise<LoadedFrame> {
  const source = await frameSource(m3, framed);
  let src: string;
  if (typeof source === "string") src = source;
  else {
    src = URL.createObjectURL(source);
    owned.add(src);
  }
  // Blobs are always readable; a still needs its host to allow CORS (the
  // VARS image host does). If one doesn't, show the frame uncorrected.
  let readable = true;
  let img: HTMLImageElement;
  try {
    img = await decode(src, typeof source === "string");
  } catch (error) {
    if (typeof source !== "string") throw error;
    img = await decode(src, false);
    readable = false;
  }
  const [sx, sy] = framed.scale;
  const size = { w: img.naturalWidth * sx, h: img.naturalHeight * sy };
  const shrink = max ? Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)) : 1;
  if (!readable || (!color && shrink === 1)) {
    return { url: src, ...size, uncorrected: color && !readable };
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * shrink));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * shrink));
  const ctx = canvas.getContext("2d", { willReadFrequently: color });
  if (!ctx) return { url: src, ...size, uncorrected: color };
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  if (color) {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const params = measureColor(data.data);
    if (params) {
      correctColor(data.data, params);
      ctx.putImageData(data, 0, 0);
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  if (!blob) return { url: src, ...size, uncorrected: color };
  if (owned.delete(src)) URL.revokeObjectURL(src);
  const url = URL.createObjectURL(blob);
  owned.add(url);
  return { url, ...size, uncorrected: false };
}

/** A frame, optionally color-corrected and shrunk to *max* pixels. */
export function loadFrame(m3: M3, framed: Framed, max: number | null, color: boolean): Promise<LoadedFrame> {
  const key = `${framed.media_url}|${framed.elapsed_time_millis}|${max}|${color}`;
  let entry = cache.get(key);
  if (!entry) {
    entry = render(m3, framed, max, color);
    entry.catch(() => cache.delete(key));
    cache.set(key, entry);
    while (cache.size > CACHE_LIMIT) {
      const [oldest, promise] = cache.entries().next().value as [string, Promise<LoadedFrame>];
      cache.delete(oldest);
      promise
        .then((f) => {
          if (owned.delete(f.url)) URL.revokeObjectURL(f.url);
        })
        .catch(() => undefined);
    }
  }
  return entry;
}
