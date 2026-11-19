import type {
  ActivityPage,
  Box,
  QueryLibraryInfo,
  StoredQuery,
} from "@/api/types";
import { makeBackendApi } from "@/backend/api";
import { backend } from "@/backend/connection";
import * as edits from "@/backend/edits";
import { type Endpoint, M3Error, type VectorConfig } from "@/backend/m3";
import { BackendError } from "@/backend/session";
import { cropMetrics } from "@/backend/tileFx";
import type { NamedBody, QueryBody } from "@/lib/querydoc";

/** An ONNX object detector for proposals, run in the browser. */
export interface DetectorInfo {
  /** Recorded as each accepted proposal's generator. */
  name: string;
  url: string;
  input_size: number;
}

/** Who is signed in, and the M3 services (with keys) Raziel lists for them. */
export interface SessionDetails {
  username: string;
  /** The Raziel URL signed in through: which VARS deployment. */
  raziel_url: string;
  endpoints: Endpoint[];
  vectors: VectorConfig | null;
  detector?: DetectorInfo | null;
}

/** Where the browser finds embeddings; an empty Qdrant URL turns them off. */
export interface VectorChoice {
  qdrant_url: string;
  qdrant_collection: string;
  embeddings_url: string;
}

export interface SignInOptions {
  default_url: string;
  /** Offered at sign-in, the default first. */
  urls: string[];
  /** Whether a URL not listed is accepted. */
  any_url: boolean;
  /** This server's vector services. */
  vectors: VectorChoice;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

/** Called whenever the server says the session is gone. */
export function onUnauthorized(listener: Listener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

function detailOf(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail.length) {
      return detail.map((d) => d?.msg ?? String(d)).join("; ");
    }
  }
  return fallback;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    credentials: "same-origin",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "X-GridView": "1" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && path !== "/session") {
      unauthorizedListeners.forEach((listener) => listener());
    }
    throw new ApiError(
      response.status,
      detailOf(payload, `${response.status} ${response.statusText}`),
    );
  }
  return payload as T;
}

/** Errors from the browser's own M3 work, as the app expects them. */
function asApiError(error: unknown): unknown {
  if (error instanceof ApiError || (error instanceof DOMException && error.name === "AbortError")) return error;
  if (error instanceof BackendError) return new ApiError(error.status, error.message);
  if (error instanceof M3Error) return new ApiError(error.status === 404 ? 404 : 502, error.message);
  return new ApiError(502, (error as Error)?.message ?? String(error));
}

function browser<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (error) {
      throw asApiError(error);
    }
  };
}

function wrapAll<T extends Record<string, (...args: never[]) => Promise<unknown>>>(fns: T): T {
  return Object.fromEntries(Object.entries(fns).map(([k, f]) => [k, browser(f as (...a: unknown[]) => Promise<unknown>)])) as unknown as T;
}

export const api = {
  session: () => request<SessionDetails>("GET", "/session"),
  /** VARS deployments (Raziel URLs) this server signs in to. */
  signInOptions: () => request<SignInOptions>("GET", "/sign-in"),
  signIn: (username: string, password: string, razielUrl?: string, vectors?: VectorChoice | null) =>
    request<SessionDetails>("POST", "/session", {
      username,
      password,
      raziel_url: razielUrl || null,
      vectors: vectors ?? null,
    }),
  signOut: () => request<void>("DELETE", "/session"),

  activity: (filter: { username?: string; action?: string[]; since?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (filter.username) params.set("username", filter.username);
    for (const a of filter.action ?? []) params.append("action", a);
    if (filter.since) params.set("since", filter.since);
    if (filter.limit) params.set("limit", String(filter.limit));
    return request<ActivityPage>("GET", `/activity?${params}`);
  },
  /** Tell the server's activity log about a change made in VARS. */
  recordActivity: (action: string, boxes: string[], detail: string) =>
    request<void>("POST", "/activity", { action, boxes, detail }),
  metrics: (uuids: string[]) => browser(cropMetrics)(uuids) as Promise<Record<string, Record<string, number>>>,
  ...wrapAll(makeBackendApi()),

  ...wrapAll({
    label: (uuids: string[], concept: string | null, part: string | null) =>
      edits.label(backend(), { uuids, concept, part }),
    verify: (uuids: string[], verified: boolean) => edits.verify(backend(), { uuids, verified }),
    training: (uuids: string[], training: boolean) => edits.training(backend(), { uuids, training }),
    verifyAndTrain: (uuids: string[]) => edits.verifyTrain(backend(), { uuids }),
    moveBox: (uuid: string, box: Box) => edits.moveBox(backend(), uuid, box),
    deletePlan: (uuids: string[]) => edits.deletePlan(backend(), { uuids }),
    delete: (uuids: string[], deleteDanglingObservations: boolean) =>
      edits.deleteBoxes(backend(), { uuids, delete_dangling_observations: deleteDanglingObservations }),
    create: (sourceId: string, box: Box, concept: string, part: string | null) =>
      edits.createBox(backend(), { source_id: sourceId, box, concept, part }),
    createProposals: (sourceId: string, generator: string, boxes: { box: Box; concept: string; confidence: number }[]) =>
      edits.createProposals(backend(), { source_id: sourceId, generator, boxes }),
    repairSkipped: (uuids: string[]) => edits.repairSkipped(backend(), { uuids }),
    setIdentity: (uuids: string[], value: string | null, isNew = false) =>
      edits.setIdentity(backend(), { uuids, value, new: isNew }),
    setPopulation: (uuids: string[], value: string | null) => edits.setPopulation(backend(), { uuids, value }),
    undo: (change: string) => edits.undo(backend(), change),
    redo: (change: string) => edits.redo(backend(), change),
  }),
  library: () => request<QueryLibraryInfo>("GET", "/me/queries"),
  saveQuery: (q: NamedBody) => request<StoredQuery>("POST", "/me/queries", q),
  importQueries: (queries: NamedBody[]) => request<StoredQuery[]>("POST", "/me/queries/import", { queries }),
  updateQuery: (id: string, patch: Partial<NamedBody>) =>
    request<StoredQuery>("PATCH", `/me/queries/${encodeURIComponent(id)}`, patch),
  deleteQuery: (id: string) => request<void>("DELETE", `/me/queries/${encodeURIComponent(id)}`),
  orderQueries: (ids: string[]) => request<void>("POST", "/me/queries/order", { ids }),
  recordRun: (body: QueryBody) => request<StoredQuery>("POST", "/me/queries/runs", body),
  clearRecent: () => request<void>("DELETE", "/me/queries/recent"),
  prefs: () => request<Record<string, unknown>>("GET", "/me/prefs"),
  setPrefs: (values: Record<string, unknown>) => request<Record<string, unknown>>("PATCH", "/me/prefs", { values }),

};
