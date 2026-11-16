// Box embeddings for the browser: stored vectors from Qdrant, and the
// embedding model server (through the GridView relay) for boxes Qdrant does
// not hold as they are now. Vectors are cached per model by box geometry,
// so moving a box naturally invalidates its vector.
import type { Constraint, Localization, VectorStatus } from "@/api/types";
import { cropPng } from "@/backend/images";
import { http, type M3, type VectorConfig } from "@/backend/m3";
import { getPath, type Hit, normalize } from "@/lib/vectorMath";

export type { Hit };

export interface ModelFamily {
  key: string;
  label: string;
  imageModel: string;
  vectorName: string;
  textModel: string | null;
  blurb: string;
}

/** Models with vectors in Qdrant (as services/vectors.py lists them). */
export const MODELS: ModelFamily[] = [
  {
    key: "dinov3",
    label: "DINOv3",
    imageModel: "dinov3",
    vectorName: "dinov3",
    textModel: null,
    blurb: "Visual likeness: shape, texture, pose. Best for finding look-alikes.",
  },
  {
    key: "bioclip2",
    label: "BioCLIP 2",
    imageModel: "bioclip2-image",
    vectorName: "bioclip2-image",
    textModel: "bioclip2-text",
    blurb: "Trained on the tree of life. Best for taxonomy; text search by taxon names.",
  },
  {
    key: "siglip2",
    label: "SigLIP 2",
    imageModel: "siglip2-image",
    vectorName: "siglip2-image",
    textModel: "siglip2-text",
    blurb: "General vision-language. Best for describing what you want in words.",
  },
];

export class VectorError extends Error {}

export function family(key: string): ModelFamily {
  const found = MODELS.find((m) => m.key === key);
  if (!found) throw new VectorError(`Unknown model '${key}'`);
  return found;
}

/** A search: a vector, or a stored point by its id. */
export type SearchQuery = Float32Array | string;

const BOX_PAYLOAD = ["box.x", "box.y", "box.width", "box.height"];
const CACHE_ENTRIES = 50_000;
const EMBED_BATCH = 64;
const SEARCH_BATCH = 64;
const POINTS_BATCH = 500;

const geometry = (loc: Localization) => `${loc.box.x},${loc.box.y},${loc.box.width},${loc.box.height}`;

function sameBox(payload: Record<string, unknown>, loc: Localization): boolean {
  const stored = ["x", "y", "width", "height"].map((k) => getPath(payload, `box.${k}`));
  if (stored.some((v) => v == null)) return true; // Nothing to compare; trust it.
  const mine = [loc.box.x, loc.box.y, loc.box.width, loc.box.height];
  return stored.every((v, i) => Math.round(Number(v)) === mine[i]);
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export class VectorStore {
  private cache = new Map<string, Map<string, Float32Array>>();

  constructor(
    private readonly m3: M3,
    private readonly config: VectorConfig | null,
  ) {}

  private need(): VectorConfig {
    if (!this.config?.qdrant_url) throw new VectorError("Qdrant is not configured on this server");
    return this.config;
  }

  private async qdrant<T>(method: string, path: string, body?: unknown): Promise<T> {
    const config = this.need();
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (config.qdrant_api_key) headers["api-key"] = config.qdrant_api_key;
    const url = `${config.qdrant_url.replace(/\/+$/, "")}/collections/${config.qdrant_collection}${path}`;
    const response = await http("Qdrant", url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await response.json()).result as T;
  }

  private async embedder<T>(path: string, init: RequestInit = {}): Promise<T> {
    const base = this.config?.embeddings_url;
    if (!base) throw new VectorError("The embedding server is not configured");
    const headers: Record<string, string> =
      init.method && init.method !== "GET" && base.startsWith("/api/") ? { "X-GridView": "1" } : {};
    const response = await http("Embedding server", `${base.replace(/\/+$/, "")}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string>) },
      credentials: "same-origin",
    });
    return response.json();
  }

  async status(): Promise<VectorStatus> {
    const out: VectorStatus = {
      models: MODELS.map((m) => ({ key: m.key, label: m.label, blurb: m.blurb, text: !!m.textModel })),
      embeddings: null,
      qdrant: null,
    };
    const config = this.config;
    if (config?.embeddings_url) {
      try {
        const health = await this.embedder<{ status?: string; ready?: Record<string, boolean> }>("/health");
        out.embeddings = { url: config.embeddings_url, ok: health.status === "healthy", ready: health.ready ?? {} };
      } catch (error) {
        out.embeddings = { url: config.embeddings_url, ok: false, error: (error as Error).message };
      }
    }
    if (config?.qdrant_url) {
      try {
        const info = await this.qdrant<{
          status?: string;
          points_count?: number;
          config?: { params?: { vectors?: Record<string, unknown> } };
        }>("GET", "");
        out.qdrant = {
          url: config.qdrant_url,
          collection: config.qdrant_collection,
          ok: info.status === "green",
          points: info.points_count,
          vectors: Object.keys(info.config?.params?.vectors ?? {}).sort(),
        };
      } catch (error) {
        out.qdrant = { url: config.qdrant_url, ok: false, error: (error as Error).message };
      }
    }
    return out;
  }

  private cached(model: string, key: string): Float32Array | undefined {
    const cache = this.cache.get(model);
    const hit = cache?.get(key);
    if (hit && cache) {
      cache.delete(key);
      cache.set(key, hit);
    }
    return hit;
  }

  private remember(model: string, key: string, vector: Float32Array) {
    let cache = this.cache.get(model);
    if (!cache) this.cache.set(model, (cache = new Map()));
    cache.set(key, vector);
    while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
  }

  /** Stored vectors and chosen payload fields, by point id. */
  async points(ids: string[], vectorName: string, payload: string[] = []) {
    const found = new Map<string, { vector: Float32Array; payload: Record<string, unknown> }>();
    for (const batch of chunks(ids, POINTS_BATCH)) {
      const points = await this.qdrant<{ id: string; vector?: Record<string, number[]>; payload?: Record<string, unknown> }[]>(
        "POST",
        "/points",
        { ids: batch, with_vector: [vectorName], with_payload: payload.length ? payload : false },
      );
      for (const p of points) {
        const v = p.vector?.[vectorName];
        if (v?.length) found.set(String(p.id), { vector: normalize(v), payload: p.payload ?? {} });
      }
    }
    return found;
  }

  /** Vectors by box uuid, and which boxes Qdrant holds as they are now.
   * Boxes with no crop to embed are left out. */
  async vectors(locs: Localization[], model: string): Promise<{ vectors: Map<string, Float32Array>; stored: Set<string> }> {
    const m = family(model);
    const vectors = new Map<string, Float32Array>();
    const stored = new Set<string>();
    let todo: Localization[] = [];
    for (const loc of locs) {
      const hit = this.cached(model, `${loc.uuid}|${geometry(loc)}`);
      if (hit) vectors.set(loc.uuid, hit);
      else todo.push(loc);
    }
    if (todo.length && this.config?.qdrant_url) {
      let hits = new Map<string, { vector: Float32Array; payload: Record<string, unknown> }>();
      try {
        hits = await this.points(todo.map((l) => l.uuid), m.vectorName, BOX_PAYLOAD);
      } catch (error) {
        console.warn("Qdrant lookup failed, embedding instead", error);
      }
      const rest: Localization[] = [];
      for (const loc of todo) {
        const hit = hits.get(loc.uuid);
        if (hit && sameBox(hit.payload, loc)) {
          vectors.set(loc.uuid, hit.vector);
          stored.add(loc.uuid);
          this.remember(model, `${loc.uuid}|${geometry(loc)}`, hit.vector);
        } else rest.push(loc);
      }
      todo = rest;
    }
    if (todo.length) {
      const crops = await Promise.all(todo.map((loc) => cropPng(this.m3, loc, loc.box)));
      const ready = todo.map((loc, i) => [loc, crops[i]] as const).filter(([, c]) => c);
      for (const batch of chunks(ready, EMBED_BATCH)) {
        const body = new FormData();
        batch.forEach(([, crop], i) => body.append("files", crop as Blob, `roi_${i}.png`));
        const reply = await this.embedder<{ embeddings: number[][] }>(`/embed/image/${m.imageModel}`, {
          method: "POST",
          body,
        });
        batch.forEach(([loc], i) => {
          const v = normalize(reply.embeddings[i]);
          vectors.set(loc.uuid, v);
          this.remember(model, `${loc.uuid}|${geometry(loc)}`, v);
        });
      }
    }
    return { vectors, stored };
  }

  async textVector(text: string, model: string): Promise<Float32Array> {
    const m = family(model);
    if (!m.textModel) throw new VectorError(`${m.label} can't search by text; pick another model`);
    const reply = await this.embedder<{ embeddings: number[][] }>(`/embed/text/${m.textModel}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texts: [text] }),
    });
    return normalize(reply.embeddings[0]);
  }

  /** Many searches in few requests; one filter, or one per query. */
  async searchMany(
    model: string,
    queries: SearchQuery[],
    limit: number,
    filter: Record<string, unknown> | (Record<string, unknown> | null)[] | null = null,
    payload: string[] | boolean = true,
  ): Promise<Hit[][]> {
    const name = family(model).vectorName;
    const filters = Array.isArray(filter) ? filter : queries.map(() => filter);
    const out: Hit[][] = [];
    for (let start = 0; start < queries.length; start += SEARCH_BATCH) {
      const searches = queries.slice(start, start + SEARCH_BATCH).map((q, i) => {
        const f = filters[start + i];
        return {
          query: typeof q === "string" ? q : Array.from(q),
          using: name,
          limit,
          with_payload: payload,
          ...(f ? { filter: f } : {}),
        };
      });
      const body = await this.qdrant<{ points?: { id: string; score: number; payload?: Record<string, unknown> }[] }[]>(
        "POST",
        "/points/query/batch",
        { searches },
      );
      for (const r of body) {
        out.push((r.points ?? []).map((p) => ({ id: String(p.id), score: Number(p.score), payload: p.payload ?? {} })));
      }
    }
    return out;
  }

  async search(model: string, query: SearchQuery, limit: number, filter: Record<string, unknown> | null) {
    return (await this.searchMany(model, [query], limit, filter, false))[0];
  }
}

/** Qdrant filter for the query constraints that map onto its payload; the
 * rest still apply afterwards, in the VARS query. */
export function payloadFilter(constraints: Constraint[]): Record<string, unknown> | null {
  const keys: Record<string, string> = {
    concept: "observation.concept",
    video_sequence_name: "media.video_sequence_name",
    observer: "observation.observer",
    observation_group: "observation.group",
    imaged_moment_uuid: "imaged_moment.uuid",
    observation_uuid: "observation.uuid",
  };
  const must: Record<string, unknown>[] = [];
  for (const c of constraints) {
    const values = c.equals != null ? [c.equals] : [...(c.in ?? [])];
    const key = keys[c.column];
    if (key && values.length) must.push({ key, match: { any: values } });
    else if (c.column === "depth_meters" && (c.min != null || c.max != null || c.minmax)) {
      const lo = c.minmax ? c.minmax[0] : c.min;
      const hi = c.minmax ? c.minmax[1] : c.max;
      const range: Record<string, number> = {};
      if (lo != null) range.gte = lo;
      if (hi != null) range.lte = hi;
      must.push({ key: "ancillary.depth", range });
    }
  }
  return must.length ? { must } : null;
}
