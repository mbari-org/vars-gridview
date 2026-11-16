// Queries as plain JSON: what the server stores, what files and links carry.
// A body says what to ask VARS; a document adds a name for sharing. Concept
// trees are stored as the concept alone and expanded again when opened, so
// a saved query follows the knowledge base as it grows.

import type { Box } from "@/api/types";
import { newId } from "@/lib/browser";
import { describe, FILTERS, type QueryFilter } from "@/lib/filters";
import { plural } from "@/lib/labels";

export const DOC_FORMAT = "vars-gridview/query";
export const BUNDLE_FORMAT = "vars-gridview/queries";
export const DOC_VERSION = 1;
/** Links longer than this are refused; export a file instead. */
export const MAX_LINK = 8000;

/** Example boxes for a "find similar" search. */
export interface Example {
  uuid: string;
  concept: string;
  source_id?: string | null;
  box?: Box | null;
  /** Skimmer URL of the box's crop, for a thumbnail. */
  crop?: string | null;
}

/** Find by meaning: a description, or boxes like some examples. */
export interface VectorClause {
  model: string;
  text?: string | null;
  examples?: Example[];
}

export interface FilterDoc {
  kind: string;
  values: string[];
  min?: number | null;
  max?: number | null;
}

export interface QueryBody {
  filters: FilterDoc[];
  vector?: VectorClause | null;
  page_size: number;
}

/** A named query as a file or clipboard text. */
export interface QueryDoc extends QueryBody {
  format: typeof DOC_FORMAT;
  version: number;
  name: string;
  description?: string;
}

export interface NamedBody {
  name: string;
  description: string;
  body: QueryBody;
}

export function describeVector(v: VectorClause): string {
  return v.text ? `"${v.text}"` : `Like ${plural(v.examples?.length ?? 0, "box", "boxes")}`;
}

function vectorOf(v: VectorClause | null | undefined): VectorClause | null {
  if (!v?.model) return null;
  if (v.text) return { model: v.model, text: v.text };
  const examples = (v.examples ?? []).map(({ uuid, concept, source_id, box, crop }) => ({
    uuid,
    concept: concept ?? "",
    ...(source_id ? { source_id } : {}),
    ...(box ? { box } : {}),
    ...(crop ? { crop } : {}),
  }));
  return examples.length ? { model: v.model, examples } : null;
}

/** The query being built, as a body. */
export function toBody(filters: QueryFilter[], vector: VectorClause | null, pageSize: number): QueryBody {
  const vec = vectorOf(vector);
  return {
    filters: filters.map(({ kind, values, min, max }) => ({
      kind,
      values: [...values],
      ...(min != null ? { min } : {}),
      ...(max != null ? { max } : {}),
    })),
    ...(vec ? { vector: vec } : {}),
    page_size: pageSize,
  };
}

/** A body as builder state; concept trees still need expanding. */
export function fromBody(body: QueryBody): { filters: QueryFilter[]; vector: VectorClause | null; pageSize: number } {
  return {
    filters: body.filters.map((f) => ({
      id: newId(),
      kind: f.kind,
      values: [...f.values],
      ...(f.min != null ? { min: f.min } : {}),
      ...(f.max != null ? { max: f.max } : {}),
    })),
    vector: vectorOf(body.vector),
    pageSize: body.page_size,
  };
}

/** Whether two bodies ask for the same boxes (page size aside). */
export function sameQuery(a: QueryBody, b: QueryBody): boolean {
  const key = (q: QueryBody) => JSON.stringify(toBody(fromBody(q).filters, q.vector ?? null, 0));
  return key(a) === key(b);
}

/** One line per part of the query, for lists and tooltips. */
export function summarize(body: QueryBody): string[] {
  const vec = vectorOf(body.vector);
  return [
    ...(vec ? [describeVector(vec)] : []),
    ...fromBody(body).filters.map(describe),
  ];
}

export function toDoc(name: string, description: string, body: QueryBody): QueryDoc {
  return {
    format: DOC_FORMAT,
    version: DOC_VERSION,
    name,
    ...(description ? { description } : {}),
    ...toBody(fromBody(body).filters, body.vector ?? null, body.page_size),
  };
}

export function bundle(items: NamedBody[]) {
  return {
    format: BUNDLE_FORMAT,
    version: DOC_VERSION,
    queries: items.map((q) => toDoc(q.name, q.description, q.body)),
  };
}

const KINDS = new Set(FILTERS.map((f) => f.kind));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown) => v == null || (typeof v === "number" && Number.isFinite(v));

/** Check a body from outside (file, link, paste); throws on what can't run. */
export function checkBody(raw: unknown): QueryBody {
  if (!isObject(raw)) throw new Error("Not a query");
  const filters = raw.filters ?? [];
  if (!Array.isArray(filters)) throw new Error("Filters must be a list");
  const out: FilterDoc[] = filters.map((f, i) => {
    if (!isObject(f) || typeof f.kind !== "string") throw new Error(`Filter ${i + 1} has no kind`);
    if (!KINDS.has(f.kind)) throw new Error(`Unknown filter "${f.kind}"`);
    const values = f.values ?? [];
    if (!Array.isArray(values) || values.some((v) => typeof v !== "string")) {
      throw new Error(`Filter ${i + 1} values must be text`);
    }
    if (!isNumber(f.min) || !isNumber(f.max)) throw new Error(`Filter ${i + 1} range must be numbers`);
    return { kind: f.kind, values: values as string[], min: f.min as number | null, max: f.max as number | null };
  });
  let vector: VectorClause | null = null;
  if (raw.vector != null) {
    const v = raw.vector;
    if (!isObject(v) || typeof v.model !== "string") throw new Error("Search by meaning needs a model");
    const examples = Array.isArray(v.examples) ? v.examples.filter((e) => isObject(e) && typeof e.uuid === "string") : [];
    vector = vectorOf({
      model: v.model,
      text: typeof v.text === "string" ? v.text : null,
      examples: examples as unknown as Example[],
    });
  }
  const size = Number(raw.page_size ?? raw.pageSize ?? 2000);
  const page_size = Number.isFinite(size) ? Math.max(1, Math.min(20000, Math.floor(size))) : 2000;
  return toBody(fromBody({ filters: out, vector, page_size }).filters, vector, page_size);
}

/**
 * Queries in some text: one document, a list of them, an exported bundle,
 * or a bare body. *fallbackName* names unnamed ones (e.g. the file name).
 */
export function parseDocs(text: string, fallbackName = "Imported query"): NamedBody[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Not JSON");
  }
  const items = Array.isArray(raw) ? raw : isObject(raw) && Array.isArray(raw.queries) ? raw.queries : [raw];
  if (!items.length) throw new Error("No queries in it");
  return items.map((item, i) => {
    const body = checkBody(item);
    const named = isObject(item) && typeof item.name === "string" && item.name.trim();
    return {
      name: named ? (item.name as string).trim() : items.length > 1 ? `${fallbackName} ${i + 1}` : fallbackName,
      description: isObject(item) && typeof item.description === "string" ? item.description : "",
      body,
    };
  });
}

// base64url of UTF-8, so a query fits in a link's hash.
export function encodeLink(body: QueryBody): string {
  const bytes = new TextEncoder().encode(JSON.stringify(toBody(fromBody(body).filters, body.vector ?? null, body.page_size)));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeLink(code: string): QueryBody {
  const s = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(s, (c) => c.charCodeAt(0));
  return checkBody(JSON.parse(new TextDecoder().decode(bytes)));
}

/** A file name for a query: "Red jellies" -> "red-jellies.gridview.json". */
export function fileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "query"}.gridview.json`;
}
