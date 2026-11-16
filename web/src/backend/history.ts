// Per-session record of edits, so they can be undone and redone (port of
// server/history.py). It keeps the before and after states (and deleted
// records) itself, so undo only restores what this session changed. Callers
// hold the change ids and decide the order.

import { IDENTITY_LINK } from "./links";
import type { Deletion, EditStep } from "./operations";
import type { LocalizationRecord } from "./records";

/** edit changes boxes; delete and create remove and add them (each one's undo is the other's redo). */
export type ChangeKind = "edit" | "delete" | "create" | "identity";

/** One edit request, as far as it got. */
export interface Change {
  kind: ChangeKind;
  /** Localizations involved, by their current UUID. */
  records: Map<string, LocalizationRecord>;
  /** Before and after state of each edited box. */
  steps: EditStep[];
  /** For deletes, what was removed. */
  deletion: Deletion | null;
  /** Whether the delete took emptied observations too. */
  deleteDangling: boolean;
  /** identity: [observation, before, after] for each observation, of *link*. */
  identities: [string, string | null, string | null][];
  link: string;
  /** Whether the change is currently undone. */
  undone: boolean;
}

export function newChange(kind: ChangeKind, fields: Partial<Omit<Change, "kind">> = {}): Change {
  return {
    kind,
    records: new Map(),
    steps: [],
    deletion: null,
    deleteDangling: false,
    identities: [],
    link: IDENTITY_LINK,
    undone: false,
    ...fields,
  };
}

/** Like Python's secrets.token_urlsafe(9): 12 URL-safe characters. */
function token(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

/** The most recent changes of one session, by id. */
export class History {
  private readonly changes = new Map<string, Change>();

  constructor(private readonly limit = 200) {}

  add(change: Change): string {
    const id = token();
    this.changes.set(id, change);
    while (this.changes.size > this.limit) this.changes.delete(this.changes.keys().next().value!);
    return id;
  }

  get(id: string): Change | null {
    return this.changes.get(id) ?? null;
  }

  get size(): number {
    return this.changes.size;
  }
}
