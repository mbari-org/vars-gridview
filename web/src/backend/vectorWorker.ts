// The slow vector math (seconds at a few thousand boxes), off the main thread.
import { arrange, embeddingMap, nearDuplicates, type Hit } from "@/lib/vectorMath";

export type VectorJob =
  | { op: "arrange"; uuids: string[]; vectors: [string, Float32Array][]; concepts: Record<string, string> }
  | { op: "map"; uuids: string[]; vectors: [string, Float32Array][] }
  | {
      op: "duplicates";
      uuids: string[];
      vectors: [string, Float32Array][];
      hits: [string, Hit[]][];
      threshold: number;
    };

export function runJob(job: VectorJob): unknown {
  const vectors = new Map(job.vectors);
  switch (job.op) {
    case "arrange":
      return arrange(job.uuids, vectors, (u) => job.concepts[u] ?? "");
    case "map":
      return embeddingMap(job.uuids, vectors);
    case "duplicates":
      return nearDuplicates(job.uuids, vectors, new Map(job.hits), job.threshold);
  }
}

// In a worker: answer each job by id.
const scope = globalThis as unknown as { onmessage: unknown; postMessage: (m: unknown) => void; document?: unknown };
if (typeof scope.document === "undefined" && typeof scope.postMessage === "function") {
  scope.onmessage = (event: MessageEvent<{ id: number; job: VectorJob }>) => {
    const { id, job } = event.data;
    try {
      scope.postMessage({ id, result: runJob(job) });
    } catch (error) {
      scope.postMessage({ id, error: (error as Error).message });
    }
  };
}
