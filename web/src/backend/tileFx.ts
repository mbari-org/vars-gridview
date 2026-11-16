// Display effects on tiles (color, fringes, sharpen) and the sort metrics,
// computed from Skimmer crops in a small pool of workers.
import type { Localization } from "@/api/types";
import { backend } from "@/backend/connection";
import { runPixelJob, type PixelJob } from "@/backend/fxWorker";
import { cropUrl, loadImage } from "@/backend/images";
import { mapLimit } from "@/backend/pool";
import type { Metrics } from "@/lib/imageMetrics";

const POOL = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1));
const workers: Worker[] = [];
const busy: number[] = [];
let nextId = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; worker: number }>();

function run<T>(job: PixelJob): Promise<T> {
  if (typeof Worker === "undefined") return Promise.resolve(runPixelJob(job) as T);
  if (!workers.length) {
    for (let i = 0; i < POOL; i++) {
      const worker = new Worker(new URL("./fxWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
        const entry = waiting.get(event.data.id);
        waiting.delete(event.data.id);
        if (!entry) return;
        busy[entry.worker]--;
        if (event.data.error !== undefined) entry.reject(new Error(event.data.error));
        else entry.resolve(event.data.result);
      };
      workers.push(worker);
      busy.push(0);
    }
  }
  // The least busy worker takes it.
  const w = busy.indexOf(Math.min(...busy));
  busy[w]++;
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, worker: w });
    workers[w].postMessage({ id, job }, [job.rgba.buffer]);
  });
}

export interface TileFx {
  color: boolean;
  fringes: boolean;
  sharpen: boolean;
}

export const anyFx = (fx: TileFx) => fx.color || fx.fringes || fx.sharpen;

/** Draw *img* onto *canvas* with the effects, at most *target* pixels on its
 * longest side; sharpening works at the size the tile shows it. Returns
 * false if the canvas could not be used. */
export async function paintTile(img: HTMLImageElement, canvas: HTMLCanvasElement, fx: TileFx, target: number): Promise<boolean> {
  const { naturalWidth: nw, naturalHeight: nh } = img;
  if (!nw || !nh) return false;
  const longest = Math.max(nw, nh);
  // Shrink big crops first; enlarge small ones only to sharpen them as shown.
  const factor = longest > target ? target / longest : fx.sharpen ? target / longest : 1;
  const w = Math.max(1, Math.round(nw * factor));
  const h = Math.max(1, Math.round(nh * factor));
  const work = document.createElement("canvas");
  work.width = w;
  work.height = h;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  const out = await run<Uint8ClampedArray>({
    op: "fx",
    rgba: data.data,
    w,
    h,
    color: fx.color,
    fringes: fx.fringes,
    sharpen: fx.sharpen ? Math.max(1, factor) : 0,
  });
  canvas.width = w;
  canvas.height = h;
  const target2d = canvas.getContext("2d");
  if (!target2d) return false;
  target2d.putImageData(new ImageData(new Uint8ClampedArray(out), w, h), 0, 0);
  return true;
}

const METRIC_SIDE = 512;

/** Sharpness, brightness and hue of each loaded box's crop (the sorts). */
export async function cropMetrics(uuids: string[]): Promise<Record<string, Metrics>> {
  const session = backend();
  const boxes: Localization[] = session.registry.records(uuids).found.map((r) => r.toLocalization());
  const out: Record<string, Metrics> = {};
  await mapLimit(boxes, 8, async (box) => {
    const url = cropUrl(session.m3, box, box.box);
    if (!url) return;
    try {
      const img = await loadImage(url);
      const scale = Math.min(1, METRIC_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      out[box.uuid] = await run<Metrics>({ op: "measure", rgba: data.data, w: canvas.width, h: canvas.height });
    } catch {
      // A crop Skimmer can't make is left unsorted, as before.
    }
  });
  return out;
}
