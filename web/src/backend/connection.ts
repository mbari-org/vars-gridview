// The signed-in user's M3 connection and query state, set at sign-in.
import { connect, type Endpoint, type M3, type VectorConfig } from "@/backend/m3";
import { createSession, type Reporter, type Session } from "@/backend/session";
import { VectorStore } from "@/backend/vectorStore";

let current: { m3: M3; vectors: VectorStore; session: Session } | null = null;

export function setConnection(
  endpoints: Endpoint[] | null,
  vectors: VectorConfig | null = null,
  username = "",
  report?: Reporter,
) {
  if (!endpoints) {
    current = null;
    return;
  }
  const m3 = connect(endpoints, vectors);
  const session = createSession(m3, undefined, username);
  session.report = report;
  current = { m3, vectors: new VectorStore(m3, vectors), session };
}

function need() {
  if (!current) throw new Error("Not signed in to VARS");
  return current;
}

/** The M3 services; throws before sign-in. */
export const m3 = (): M3 => need().m3;
export const vectorStore = (): VectorStore => need().vectors;
/** What this user's queries loaded, and their caches. */
export const backend = (): Session => need().session;
export const connected = () => current !== null;
