// Per sign-in state the query pipeline shares: M3 clients, what queries
// loaded, and the video sequences fetched so far.

import { KnowledgeBaseService } from "./knowledgeBase";
import type { VideoSequence } from "./loader";
import type { M3 } from "./m3";
import { ResultRegistry } from "./registry";

export interface Session {
  m3: M3;
  registry: ResultRegistry;
  /** Video sequences by name, kept across queries (failures are not cached). */
  videoSequences: Map<string, VideoSequence | null>;
  /** Cached knowledge-base and video-sequence lists. */
  kb: KnowledgeBaseService;
}

export function createSession(m3: M3, registry = new ResultRegistry()): Session {
  return { m3, registry, videoSequences: new Map(), kb: new KnowledgeBaseService(m3) };
}

/** A request the backend refuses, with the HTTP status the server used. */
export class BackendError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
