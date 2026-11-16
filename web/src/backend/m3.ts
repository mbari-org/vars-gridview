// Clients for the M3 services the browser talks to directly. Endpoint URLs
// and keys come from Raziel at sign-in (relayed by the GridView server).

export interface Endpoint {
  name: string;
  url: string;
  secret?: string | null;
}

/** Settings the GridView server adds for vector search. */
export interface VectorConfig {
  qdrant_url: string;
  qdrant_collection: string;
  qdrant_api_key: string | null;
  /** Embedding model server, or a same-origin relay of it. */
  embeddings_url: string;
}

export class M3Error extends Error {
  constructor(
    readonly service: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 60_000;

export async function http(
  service: string,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? TIMEOUT_MS);
  const outer = init.signal;
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", () => controller.abort(), { once: true });
  }
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (outer?.aborted) throw error;
    // A network error from fetch is also what a CORS refusal looks like.
    const why = controller.signal.aborted ? "timed out" : "could not be reached (network or CORS)";
    throw new M3Error(service, 0, `${service} ${why}`);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new M3Error(service, response.status, `${service}: ${response.status} ${text.slice(0, 300)}`.trim());
  }
  return response;
}

const join = (base: string, path: string) => `${base.replace(/\/+$/, "")}${path}`;
const form = (data: Record<string, string | null | undefined>) => {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) if (v != null) body.set(k, v);
  return body;
};

/** Annosaurus query request, as its /query endpoints take it. */
export interface QueryRequest {
  select?: string[];
  distinct?: boolean;
  where?: Record<string, unknown>[];
  orderBy?: string[];
  limit?: number;
  offset?: number;
}

export class Annosaurus {
  private token: string | null = null;
  private authing: Promise<string> | null = null;

  constructor(
    readonly url: string,
    private readonly key: string | null,
  ) {}

  private async jwt(refresh = false): Promise<string> {
    if (this.token && !refresh) return this.token;
    if (!this.key) throw new M3Error("Annosaurus", 0, "Annosaurus has no API key from Raziel");
    this.authing ??= http("Annosaurus", join(this.url, "/auth"), {
      method: "POST",
      headers: { Authorization: `APIKEY ${this.key}` },
    })
      .then((r) => r.json())
      .then((body) => (this.token = body.access_token as string))
      .finally(() => (this.authing = null));
    return this.authing;
  }

  /** A request that needs the JWT; signs in again once if it expired. */
  private async authed(path: string, init: RequestInit): Promise<Response> {
    const send = async (token: string) =>
      http("Annosaurus", join(this.url, path), {
        ...init,
        headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
      });
    try {
      return await send(await this.jwt());
    } catch (error) {
      if (error instanceof M3Error && error.status === 401) return send(await this.jwt(true));
      throw error;
    }
  }

  get(path: string, signal?: AbortSignal): Promise<Response> {
    return http("Annosaurus", join(this.url, path), { signal });
  }

  async json<T>(path: string, signal?: AbortSignal): Promise<T> {
    return (await this.get(path, signal)).json();
  }

  private postJson(path: string, body: unknown, signal?: AbortSignal) {
    return http("Annosaurus", join(this.url, path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  }

  async count(request: QueryRequest, signal?: AbortSignal): Promise<number> {
    const body = await (await this.postJson("/query/count", request, signal)).json();
    return Number(body.count);
  }

  /** The query's rows as TSV. */
  async download(request: QueryRequest, signal?: AbortSignal): Promise<string> {
    return (await this.postJson("/query/download", request, signal)).text();
  }

  observation<T = Record<string, unknown>>(uuid: string): Promise<T> {
    return this.json(`/observations/${uuid}`);
  }

  imagedMoment<T = Record<string, unknown>>(uuid: string): Promise<T> {
    return this.json(`/imagedmoments/${uuid}`);
  }

  imageReference<T = Record<string, unknown>>(uuid: string): Promise<T> {
    return this.json(`/imagereferences/${uuid}`);
  }

  async createAssociation(data: Record<string, string | null | undefined>): Promise<Record<string, unknown>> {
    return (await this.authed("/associations", { method: "POST", body: form(data) })).json();
  }

  async updateAssociation(uuid: string, data: Record<string, string | null | undefined>): Promise<Record<string, unknown>> {
    return (await this.authed(`/associations/${uuid}`, { method: "PUT", body: form(data) })).json();
  }

  async deleteAssociations(uuids: string[]): Promise<void> {
    if (!uuids.length) return;
    await this.authed("/associations/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(uuids),
    });
  }

  async updateObservation(uuid: string, data: Record<string, string | null | undefined>): Promise<Record<string, unknown>> {
    return (await this.authed(`/observations/${uuid}`, { method: "PUT", body: form(data) })).json();
  }

  async deleteObservations(uuids: string[]): Promise<void> {
    if (!uuids.length) return;
    await this.authed("/observations/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(uuids),
    });
  }

  async createAnnotation(data: Record<string, string | null | undefined>): Promise<Record<string, unknown>> {
    return (await this.authed("/annotations", { method: "POST", body: form(data) })).json();
  }

  async createAnnotations(annotations: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
    const response = await this.authed("/annotations/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(annotations),
    });
    return response.json();
  }
}

export class VampireSquid {
  constructor(readonly url: string) {}

  private async json<T>(path: string): Promise<T> {
    return (await http("Vampire Squid", join(this.url, path))).json();
  }

  sequenceNames(): Promise<string[]> {
    return this.json("/videosequences/names");
  }

  sequence<T = Record<string, unknown>>(name: string): Promise<T> {
    return this.json(`/videosequences/name/${encodeURIComponent(name)}`);
  }

  videoReference<T = Record<string, unknown>>(uuid: string): Promise<T> {
    return this.json(`/videos/videoreference/${uuid}`);
  }
}

export class KnowledgeBase {
  constructor(readonly url: string) {}

  private async json<T>(path: string): Promise<T> {
    return (await http("Knowledge base", join(this.url, path))).json();
  }

  concepts(): Promise<string[]> {
    return this.json("/concept");
  }

  concept<T = Record<string, unknown>>(name: string): Promise<T> {
    return this.json(`/concept/${encodeURIComponent(name)}`);
  }

  /** Taxa in the subtree under *concept* (organism parts: "organism part"). */
  taxa(concept: string): Promise<{ name: string; rank?: string }[]> {
    return this.json(`/phylogeny/taxa/${encodeURIComponent(concept)}`);
  }
}

export class Users {
  constructor(readonly url: string) {}

  async all(): Promise<Record<string, unknown>[]> {
    return (await http("Users", join(this.url, "/users"))).json();
  }
}

/** Box crops (ROIs only; full frames come from the image host or Beholder). */
export class Skimmer {
  constructor(readonly url: string) {}

  cropUrl(media: string, left: number, top: number, right: number, bottom: number, ms?: number | null): string {
    const q = new URLSearchParams({
      url: media,
      left: String(left),
      top: String(top),
      right: String(right),
      bottom: String(bottom),
    });
    if (ms != null) q.set("ms", String(ms));
    return `${join(this.url, "/crop")}?${q}`;
  }
}

/** Frames grabbed from video. */
export class Beholder {
  constructor(
    readonly url: string,
    private readonly key: string | null,
  ) {}

  async capture(videoUrl: string, ms: number, signal?: AbortSignal): Promise<Blob> {
    const response = await http("Beholder", join(this.url, "/capture"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(this.key ? { "X-Api-Key": this.key } : {}) },
      body: JSON.stringify({ videoUrl, elapsedTimeMillis: ms }),
      signal,
      timeoutMs: 20_000,
    });
    return response.blob();
  }
}

export interface M3 {
  annosaurus: Annosaurus;
  vampireSquid: VampireSquid;
  kb: KnowledgeBase;
  users: Users;
  skimmer: Skimmer;
  beholder: Beholder;
  vectors: VectorConfig | null;
}

export function connect(endpoints: Endpoint[], vectors: VectorConfig | null): M3 {
  const find = (name: string) => {
    const entry = endpoints.find((e) => e.name === name);
    if (!entry) throw new Error(`Raziel did not list "${name}"`);
    return entry;
  };
  const anno = find("annosaurus");
  const beholder = find("beholder");
  return {
    annosaurus: new Annosaurus(anno.url, anno.secret ?? null),
    vampireSquid: new VampireSquid(find("vampire-squid").url),
    kb: new KnowledgeBase(find("vars-kb-server").url),
    users: new Users(find("vars-user-server").url),
    skimmer: new Skimmer(find("skimmer").url),
    beholder: new Beholder(beholder.url, beholder.secret ?? null),
    vectors,
  };
}
