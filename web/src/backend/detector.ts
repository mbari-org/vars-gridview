// Object proposals on a whole frame: the frame's pixels go to the detector
// worker, and come back as candidates the caller thresholds as it likes.
import type { DetectorInfo } from "@/api/client";
import { frameSource, type Framed } from "@/backend/images";
import type { M3 } from "@/backend/m3";
import type { DetectReply } from "@/backend/detectorWorker";
import type { Detection, Letterbox } from "@/lib/detect";

export interface FrameDetections {
  /** Best first, in letterboxed pixels, down to the candidate floor. */
  candidates: Detection[];
  letterbox: Letterbox;
  /** The frame image's size in pixels (a proxy video's, for video). */
  width: number;
  height: number;
  backend: string;
  /** Why it ran on the CPU, when it did. */
  fallback: string | null;
  ms: number;
}

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, (reply: DetectReply) => void>();

function detector(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./detectorWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<DetectReply>) => {
      waiting.get(event.data.id)?.(event.data);
      waiting.delete(event.data.id);
    };
  }
  return worker;
}

async function framePixels(m3: M3, framed: Framed): Promise<ImageBitmap> {
  const source = await frameSource(m3, framed);
  let blob: Blob;
  if (typeof source === "string") {
    const response = await fetch(source, { mode: "cors" }).catch(() => null);
    if (!response?.ok) throw new Error("Could not read this frame's image (its host may not allow it)");
    blob = await response.blob();
  } else blob = source;
  return createImageBitmap(blob);
}

/** Run the detector on a box's whole frame. */
export async function detectFrame(m3: M3, info: DetectorInfo, framed: Framed): Promise<FrameDetections> {
  const image = await framePixels(m3, framed);
  const { width, height } = image;
  const id = ++seq;
  const reply = await new Promise<DetectReply>((resolve) => {
    waiting.set(id, resolve);
    detector().postMessage({ id, model: info.url, inputSize: info.input_size, image }, [image]);
  });
  if (!reply.ok) throw new Error(reply.error);
  return { candidates: reply.candidates, letterbox: reply.letterbox, width, height, backend: reply.backend, fallback: reply.fallback, ms: reply.ms };
}
