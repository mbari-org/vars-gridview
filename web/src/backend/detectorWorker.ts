// Runs the proposal detector off the main thread: WebGPU when the browser
// has it, WebAssembly otherwise. One model per worker, loaded on first use.
import * as ort from "onnxruntime-web/webgpu";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import { candidates, letterbox, PAD_VALUE, rgbaToChw, type Detection, type Letterbox } from "@/lib/detect";
import { webgpuBlocked } from "@/lib/webgpu";

export interface DetectRequest {
  id: number;
  model: string;
  inputSize: number;
  image: ImageBitmap;
}

export type DetectReply =
  | {
      id: number;
      ok: true;
      candidates: Detection[];
      letterbox: Letterbox;
      backend: string;
      /** Why it ran on the CPU, when it did. */
      fallback: string | null;
      ms: number;
    }
  | { id: number; ok: false; error: string };

ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
// Threads need cross-origin isolation, which the app doesn't have.
ort.env.wasm.numThreads = 1;
// Node placement notes are expected (some ops run on the CPU); not errors.
ort.env.logLevel = "error";

let loaded: { url: string; session: ort.InferenceSession; backend: string; fallback: string | null } | null = null;

async function session(url: string) {
  if (loaded?.url === url) return loaded;
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`Could not load the detector (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // WebGPU when it can be had; say why not when it can't.
  let fallback = webgpuBlocked(self);
  if (!fallback) {
    const gpu = (navigator as Navigator & { gpu: { requestAdapter(): Promise<unknown> } }).gpu;
    if (!(await gpu.requestAdapter().catch(() => null))) fallback = "No GPU adapter is available to WebGPU";
  }
  if (!fallback) {
    try {
      const s = await ort.InferenceSession.create(bytes, { executionProviders: ["webgpu"], graphOptimizationLevel: "all", logSeverityLevel: 3 });
      loaded = { url, session: s, backend: "webgpu", fallback: null };
      return loaded;
    } catch (error) {
      fallback = `WebGPU failed: ${(error as Error).message}`;
    }
  }
  let lastError: unknown;
  try {
    const s = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all", logSeverityLevel: 3 });
    loaded = { url, session: s, backend: "wasm", fallback };
    return loaded;
  } catch (error) {
    lastError = error;
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function detect(req: DetectRequest): Promise<DetectReply> {
  const { session: s, backend, fallback } = await session(req.model);
  const { width, height } = req.image;
  const lb = letterbox(width, height, req.inputSize);
  const canvas = new OffscreenCanvas(lb.inW, lb.inH);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("No 2D canvas in this browser");
  ctx.fillStyle = `rgb(${PAD_VALUE}, ${PAD_VALUE}, ${PAD_VALUE})`;
  ctx.fillRect(0, 0, lb.inW, lb.inH);
  // Bilinear, closest to the cv2.INTER_LINEAR resize the model trained with.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "low";
  ctx.drawImage(req.image, lb.padX, lb.padY, lb.newW, lb.newH);
  req.image.close();
  const rgba = ctx.getImageData(0, 0, lb.inW, lb.inH).data;
  const input = new ort.Tensor("float32", rgbaToChw(rgba, lb.inW, lb.inH), [1, 3, lb.inH, lb.inW]);
  const start = performance.now();
  const outputs = await s.run({ [s.inputNames[0]]: input });
  const ms = performance.now() - start;
  const out = outputs[s.outputNames[0]];
  const [, rows, n] = out.dims as number[];
  const found = candidates(out.data as Float32Array, rows, n);
  input.dispose();
  for (const o of Object.values(outputs)) o.dispose();
  return { id: req.id, ok: true, candidates: found, letterbox: lb, backend, fallback, ms };
}

self.onmessage = async (event: MessageEvent<DetectRequest>) => {
  try {
    self.postMessage(await detect(event.data));
  } catch (error) {
    self.postMessage({ id: event.data.id, ok: false, error: (error as Error).message } satisfies DetectReply);
  }
};
