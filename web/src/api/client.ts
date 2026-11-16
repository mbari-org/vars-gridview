import type {
  ActivityPage,
  Box,
  MutationResult,
  QueryLibraryInfo,
  RepairResult,
  SignOff,
  StoredQuery,
} from "@/api/types";
import { makeBackendApi } from "@/backend/api";
import { type Endpoint, M3Error, type VectorConfig } from "@/backend/m3";
import { BackendError } from "@/backend/session";
import { cropMetrics } from "@/backend/tileFx";
import type { NamedBody, QueryBody } from "@/lib/querydoc";

/** Who is signed in, and the M3 services (with keys) Raziel lists for them. */
export interface SessionDetails {
  username: string;
  endpoints: Endpoint[];
  vectors: VectorConfig | null;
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
  signIn: (username: string, password: string) =>
    request<SessionDetails>("POST", "/session", { username, password }),
  signOut: () => request<void>("DELETE", "/session"),

  activity: (filter: { username?: string; action?: string[]; since?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (filter.username) params.set("username", filter.username);
    for (const a of filter.action ?? []) params.append("action", a);
    if (filter.since) params.set("since", filter.since);
    if (filter.limit) params.set("limit", String(filter.limit));
    return request<ActivityPage>("GET", `/activity?${params}`);
  },
  signOffs: (moments: string[]) => request<Record<string, SignOff[]>>("POST", "/coverage/lookup", { moments }),
  setIdentity: (uuids: string[], value: string | null, isNew = false) =>
    request<MutationResult>("POST", "/localizations/identity", { uuids, value, new: isNew }),
  setPopulation: (uuids: string[], value: string | null) =>
    request<MutationResult>("POST", "/localizations/population", { uuids, value }),
  metrics: (uuids: string[]) => browser(cropMetrics)(uuids) as Promise<Record<string, Record<string, number>>>,
  ...wrapAll(
    makeBackendApi({
      signedFor: (concepts) => request("POST", "/coverage/signed", { concepts }),
      counts: () => request("GET", "/coverage/counts"),
      sign: (moments, boxes) => request("PUT", "/coverage/frames", { moments, boxes }),
      reopen: (moments, concepts, boxes) => request("POST", "/coverage/reopen", { moments, concepts, boxes }),
    }),
  ),

  label: (uuids: string[], concept: string | null, part: string | null) =>
    request<MutationResult>("POST", "/localizations/label", {
      uuids,
      concept,
      part,
    }),
  verify: (uuids: string[], verified: boolean) =>
    request<MutationResult>("POST", "/localizations/verify", {
      uuids,
      verified,
    }),
  training: (uuids: string[], training: boolean) =>
    request<MutationResult>("POST", "/localizations/training", {
      uuids,
      training,
    }),
  verifyAndTrain: (uuids: string[]) =>
    request<MutationResult>("POST", "/localizations/verify-train", { uuids }),
  moveBox: (uuid: string, box: Box) =>
    request<MutationResult>("PUT", `/localizations/${uuid}/box`, box),
  deletePlan: (uuids: string[]) =>
    request<{ dangling_observations: number }>(
      "POST",
      "/localizations/delete-plan",
      { uuids },
    ),
  delete: (uuids: string[], deleteDanglingObservations: boolean) =>
    request<MutationResult>("POST", "/localizations/delete", {
      uuids,
      delete_dangling_observations: deleteDanglingObservations,
    }),
  create: (sourceId: string, box: Box, concept: string, part: string | null) =>
    request<MutationResult>("POST", "/localizations", { source_id: sourceId, box, concept, part }),
  repairSkipped: (uuids: string[]) =>
    request<RepairResult>("POST", "/skipped/repair", { uuids }),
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

  undo: (change: string) =>
    request<MutationResult>("POST", `/history/${encodeURIComponent(change)}/undo`),
  redo: (change: string) =>
    request<MutationResult>("POST", `/history/${encodeURIComponent(change)}/redo`),
};
