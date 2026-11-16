// Where the browser gets pixels: box crops from Skimmer, full frames from
// the image host (stills) or Beholder (video). Never full frames from Skimmer.
import type { Box, Localization } from "@/api/types";
import type { M3 } from "@/backend/m3";

/** What a box is drawn on; enough to crop it or load its frame. */
export type Framed = Pick<Localization, "media_url" | "elapsed_time_millis" | "scale" | "source_kind">;

/** A box in source pixels as (left, top, right, bottom) in frame pixels.
 * A proxy video's frame is 1/scale the source size. Null when it has no area. */
export function frameBox(scale: [number, number], box: Box): [number, number, number, number] | null {
  const [sx, sy] = scale;
  const left = Math.max(Math.round(box.x / sx), 0);
  const top = Math.max(Math.round(box.y / sy), 0);
  const right = Math.round((box.x + box.width) / sx);
  const bottom = Math.round((box.y + box.height) / sy);
  return right <= left || bottom <= top ? null : [left, top, right, bottom];
}

const msOf = (f: Framed) => (f.source_kind === "video" ? (f.elapsed_time_millis ?? 0) : null);

/** Skimmer URL for a box's crop, or null if it has no media or area. */
export function cropUrl(m3: M3, framed: Framed, box: Box): string | null {
  const edges = framed.media_url ? frameBox(framed.scale, box) : null;
  if (!edges || !framed.media_url) return null;
  return m3.skimmer.cropUrl(framed.media_url, ...edges, msOf(framed));
}

/** The whole frame: a still's URL on the image host, or a video frame
 * grabbed by Beholder (as a Blob). Callers cache. */
export async function frameSource(m3: M3, framed: Framed): Promise<string | Blob> {
  const url = framed.media_url;
  if (!url) throw new Error("This box has no image or video");
  if (framed.source_kind === "image") return url;
  return m3.beholder.capture(url, framed.elapsed_time_millis ?? 0);
}

/** Whether the browser may read the frame's pixels (color correction).
 * Stills come from an image host that sends no CORS headers. */
export const frameReadable = (framed: Framed) => framed.source_kind === "video";

/** A decoded image from a URL that allows reading its pixels. */
export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

/** A box's crop as PNG bytes, at most *maxSide* on its longest side
 * (what the embedding server takes). Null if Skimmer has none. */
export async function cropPng(m3: M3, framed: Framed, box: Box, maxSide = 1024): Promise<Blob | null> {
  const url = cropUrl(m3, framed, box);
  if (!url) return null;
  try {
    const img = await loadImage(url);
    const factor = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * factor));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * factor));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  } catch {
    return null;
  }
}
