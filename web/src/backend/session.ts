// Per sign-in state the query pipeline shares: M3 clients, what queries
// loaded, and the video sequences fetched so far.

import { KnowledgeBaseService } from "./knowledgeBase";
import type { VideoSequence } from "./loader";
import type { M3 } from "./m3";
import { ResultRegistry } from "./registry";

/** Records one change in the shared activity log (actions as in server/activity.py). */
export type Reporter = (action: string, boxes: string[], detail: string) => void | Promise<void>;

export interface Session {
  m3: M3;
  registry: ResultRegistry;
  /** Video sequences by name, kept across queries (failures are not cached). */
  videoSequences: Map<string, VideoSequence | null>;
  /** Cached knowledge-base and video-sequence lists. */
  kb: KnowledgeBaseService;
  /** Who is signed in: the observer and verifier edits record. */
  username: string;
  /** Where edits report what they changed; failures here never fail an edit. */
  report?: Reporter;
}

export function createSession(m3: M3, registry = new ResultRegistry(), username = ""): Session {
  return { m3, registry, videoSequences: new Map(), kb: new KnowledgeBaseService(m3), username };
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
