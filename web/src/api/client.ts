import type {
  ActivityPage,
  ConceptBalance,
  Box,
  Constraint,
  DiveIdentities,
  DuplicatesResult,
  Localization,
  MutationResult,
  ObservationInfo,
  QueryLibraryInfo,
  QueryPage,
  RepairResult,
  SignOff,
  StoredQuery,
  Suggestion,
  VectorQuery,
  VectorStatus,
} from "@/api/types";
import type { NamedBody, QueryBody } from "@/lib/querydoc";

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

export const api = {
  session: () => request<{ username: string }>("GET", "/session"),
  signIn: (username: string, password: string) =>
    request<{ username: string }>("POST", "/session", { username, password }),
  signOut: () => request<void>("DELETE", "/session"),

  concepts: () => request<string[]>("GET", "/kb/concepts"),
  parts: () => request<string[]>("GET", "/kb/parts"),
  descendants: (concept: string) =>
    request<string[]>(
      "GET",
      `/kb/concepts/${encodeURIComponent(concept)}/descendants`,
    ),
  videoSequences: () => request<string[]>("GET", "/video-sequences"),
  users: () => request<string[]>("GET", "/users"),

  query: (
    constraints: Constraint[],
    limit: number,
    offset: number,
    previousTotal?: number,
    vector?: VectorQuery | null,
    signal?: AbortSignal,
  ) =>
    request<QueryPage>(
      "POST",
      "/query",
      { constraints, limit, offset, previous_total: previousTotal ?? null, vector: vector ?? null },
      signal,
    ),

  observation: (uuid: string) => request<ObservationInfo>("GET", `/localizations/${uuid}/observation`),
  identities: (sequence: string) =>
    request<DiveIdentities>("GET", `/identities?sequence=${encodeURIComponent(sequence)}`),
  setIdentity: (uuids: string[], value: string | null, isNew = false) =>
    request<MutationResult>("POST", "/localizations/identity", { uuids, value, new: isNew }),
  setPopulation: (uuids: string[], value: string | null) =>
    request<MutationResult>("POST", "/localizations/population", { uuids, value }),
  activity: (filter: { username?: string; action?: string[]; since?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (filter.username) params.set("username", filter.username);
    for (const a of filter.action ?? []) params.append("action", a);
    if (filter.since) params.set("since", filter.since);
    if (filter.limit) params.set("limit", String(filter.limit));
    return request<ActivityPage>("GET", `/activity?${params}`);
  },
  balance: (constraints: Constraint[]) => request<ConceptBalance[]>("POST", "/balance", { constraints }),
  metrics: (uuids: string[]) =>
    request<Record<string, Record<string, number>>>("POST", "/metrics", { uuids }),
  vectorStatus: () => request<VectorStatus>("GET", "/vectors/status"),
  similarity: (uuids: string[], anchors: string[], model: string, text?: string) =>
    request<Record<string, number>>("POST", "/vectors/similarity", {
      uuids,
      anchors,
      model,
      text: text ?? null,
    }),
  classify: (uuids: string[], model: string, k: number, threshold: number) =>
    request<Record<string, Suggestion>>("POST", "/vectors/classify", { uuids, model, k, threshold }),
  arrange: (uuids: string[], model: string) =>
    request<Record<string, { outlier: number | null; order: number; cluster: number }>>(
      "POST",
      "/vectors/arrange",
      { uuids, model },
    ),
  embeddingMap: (uuids: string[], model: string) =>
    request<Record<string, [number, number]>>("POST", "/vectors/map", { uuids, model }),
  nearDuplicates: (uuids: string[], model: string, threshold: number) =>
    request<DuplicatesResult>("POST", "/vectors/duplicates", { uuids, model, threshold }),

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
  frameBoxes: (sourceId: string) => request<Localization[]>("GET", `/sources/${sourceId}/boxes`),
  framesBoxes: (sourceIds: string[]) =>
    request<Record<string, Localization[]>>("POST", "/frames/boxes", { source_ids: sourceIds }),
  signOffs: (moments: string[]) => request<Record<string, SignOff[]>>("POST", "/coverage/lookup", { moments }),
  signOff: (sourceId: string, concepts: string[]) =>
    request<SignOff[]>("PUT", `/coverage/frames/${sourceId}`, { concepts }),
  reopen: (sourceId: string, concepts: string[]) =>
    request<void>(
      "DELETE",
      `/coverage/frames/${sourceId}?${new URLSearchParams(concepts.map((c) => ["concept", c]))}`,
    ),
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

/** Crop URL; *size* is bucketed so the browser cache gets reused. */
export function cropUrl(sourceId: string, box: Box, size: number, fx = ""): string {
  const bucket = size <= 160 ? 160 : size <= 320 ? 320 : 640;
  const q = `x=${box.x}&y=${box.y}&w=${box.width}&h=${box.height}&max=${bucket}`;
  return `/api/sources/${sourceId}/crop?${q}${fx ? `&fx=${fx}` : ""}`;
}

export function frameUrl(sourceId: string, max?: number, fx = ""): string {
  const q = [max ? `max=${max}` : "", fx ? `fx=${fx}` : ""].filter(Boolean).join("&");
  return `/api/sources/${sourceId}/frame${q ? `?${q}` : ""}`;
}
