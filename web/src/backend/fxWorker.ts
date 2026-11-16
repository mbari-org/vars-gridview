// Pixel work for tiles and sort metrics, off the main thread.
import { correctColor, measureColor } from "@/lib/colorCorrection";
import { fixFringes, sharpen } from "@/lib/imageFx";
import { measure, type Metrics } from "@/lib/imageMetrics";

export interface FxJob {
  op: "fx";
  rgba: Uint8ClampedArray;
  w: number;
  h: number;
  color: boolean;
  fringes: boolean;
  /** Sharpen, at this enlargement (1 when shown at its own size); 0 for none. */
  sharpen: number;
}

export interface MeasureJob {
  op: "measure";
  rgba: Uint8ClampedArray;
  w: number;
  h: number;
}

export type PixelJob = FxJob | MeasureJob;

export function runPixelJob(job: PixelJob): Uint8ClampedArray | Metrics {
  if (job.op === "measure") return measure(job.rgba, job.w, job.h);
  let px = job.rgba;
  if (job.color) {
    const params = measureColor(px);
    if (params) correctColor(px, params);
  }
  if (job.fringes) px = fixFringes(px, job.w, job.h);
  if (job.sharpen > 0) px = sharpen(px, job.w, job.h, job.sharpen);
  return px;
}

const scope = globalThis as unknown as { onmessage: unknown; postMessage: (m: unknown, t?: Transferable[]) => void; document?: unknown };
if (typeof scope.document === "undefined" && typeof scope.postMessage === "function") {
  scope.onmessage = (event: MessageEvent<{ id: number; job: PixelJob }>) => {
    const { id, job } = event.data;
    try {
      const result = runPixelJob(job);
      scope.postMessage({ id, result }, result instanceof Uint8ClampedArray ? [result.buffer] : []);
    } catch (error) {
      scope.postMessage({ id, error: (error as Error).message });
    }
  };
}
