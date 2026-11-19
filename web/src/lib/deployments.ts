// What the sign-in page remembers per VARS deployment (Raziel URL): the
// vector services chosen for it, when they differ from the server's.

import type { VectorChoice } from "@/api/client";

/** Remembered choices by deployment key. */
export type Remembered = Record<string, VectorChoice>;

/** A Raziel URL as a key: trimmed, lowercase, no trailing slash. */
export function deploymentKey(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

const tidy = (v: VectorChoice): VectorChoice => ({
  qdrant_url: v.qdrant_url.trim().replace(/\/+$/, ""),
  qdrant_collection: v.qdrant_collection.trim(),
  embeddings_url: v.embeddings_url.trim().replace(/\/+$/, ""),
});

export function sameVectors(a: VectorChoice, b: VectorChoice): boolean {
  const x = tidy(a);
  const y = tidy(b);
  return x.qdrant_url === y.qdrant_url && x.qdrant_collection === y.qdrant_collection && x.embeddings_url === y.embeddings_url;
}

/** The choice to start from for a deployment: remembered, else the server's. */
export function vectorsFor(remembered: Remembered, url: string, defaults: VectorChoice): VectorChoice {
  return { ...(remembered[deploymentKey(url)] ?? defaults) };
}

/** Remember a choice for a deployment; one matching the server's is forgotten,
 * so later changes to the server's defaults reach it. */
export function remember(remembered: Remembered, url: string, choice: VectorChoice, defaults: VectorChoice): Remembered {
  const out = { ...remembered };
  const key = deploymentKey(url);
  if (sameVectors(choice, defaults)) delete out[key];
  else out[key] = tidy(choice);
  return out;
}
