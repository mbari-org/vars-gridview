// The read-only API the server used to serve, now run in the browser.
// Each returns the shape web/src/api/types.ts has for that endpoint.

import type { AssociationInfo, DiveIdentities, Localization, ObservationInfo } from "@/api/types";
import { loadIdentities } from "./identity";
import { frameBoxes, framesBoxes } from "./results";
import { BackendError, type Session } from "./session";
import { asNumber } from "./values";

/** GET /kb/concepts */
export async function kbConcepts(session: Session): Promise<string[]> {
  return [...(await session.kb.getConcepts()).keys()].sort();
}

/** GET /kb/parts */
export async function kbParts(session: Session): Promise<string[]> {
  return [...(await session.kb.getParts())].sort();
}

/** GET /kb/concepts/{concept}/descendants */
export function kbDescendants(session: Session, concept: string): Promise<string[]> {
  return session.kb.getDescendants(concept);
}

/** GET /video-sequences */
export async function videoSequences(session: Session): Promise<string[]> {
  return [...(await session.kb.getVideoSequenceNames())].sort();
}

/** GET /users: usernames, sorted. */
export async function users(session: Session): Promise<string[]> {
  const names = new Set((await session.m3.users.all()).map((u) => String(u.username ?? "")));
  names.delete("");
  return [...names].sort();
}

interface RawObservation {
  uuid?: string;
  concept?: string;
  observer?: string | null;
  group?: string | null;
  activity?: string | null;
  observation_timestamp?: string | null;
  duration_millis?: number | null;
  associations?: Record<string, unknown>[];
}

const ASSOCIATION_FIELDS = ["uuid", "link_name", "to_concept", "link_value", "mime_type"] as const;

/**
 * GET /localizations/{uuid}/observation: the box's observation as VARS has
 * it now, with its other associations.
 *
 * @throws BackendError(404) if the box is not loaded.
 */
export async function observationInfo(session: Session, uuid: string): Promise<ObservationInfo> {
  const record = session.registry.record(uuid);
  if (!record) throw new BackendError(404, "Not loaded; run the query again");
  const observation = record.association.observation;
  const data = await session.m3.annosaurus.observation<RawObservation>(observation.uuid);
  const associations = data.associations ?? [];
  const pick = (a: Record<string, unknown>) =>
    Object.fromEntries(ASSOCIATION_FIELDS.map((k) => [k, a[k] ?? null])) as unknown as AssociationInfo;
  return {
    uuid: data.uuid || observation.uuid,
    concept: data.concept ?? record.association.concept,
    observer: data.observer ?? null,
    group: data.group ?? null,
    activity: data.activity ?? null,
    observation_timestamp: data.observation_timestamp ?? null,
    duration_millis: data.duration_millis ?? null,
    associations: associations.filter((a) => a.link_name !== "bounding box").map(pick),
    boxes: associations.filter((a) => a.link_name === "bounding box").length,
  };
}

/** GET /identities?sequence=: identity references used in a dive. */
export async function diveIdentities(session: Session, sequence: string): Promise<DiveIdentities> {
  const dive = await loadIdentities(session.m3.annosaurus, sequence);
  const numbers = [...dive.concepts].map(([value, concepts]) => ({ value, concepts: Object.fromEntries(concepts) }));
  // Numbers first, in order; then other values by text.
  numbers.sort((a, b) => {
    const na = asNumber(a.value);
    const nb = asNumber(b.value);
    if ((na === null) !== (nb === null)) return na === null ? 1 : -1;
    if ((na ?? 0) !== (nb ?? 0)) return (na ?? 0) - (nb ?? 0);
    return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
  });
  return {
    sequence,
    by_observation: Object.fromEntries(dive.byObservation),
    numbers,
    next: dive.nextNumber(),
  };
}

/**
 * GET /sources/{id}/boxes: every box on a frame, including ones the query
 * did not return.
 *
 * @throws BackendError(404) if the frame is not loaded.
 */
export async function sourceBoxes(session: Session, sourceId: string): Promise<Localization[]> {
  const boxes = await frameBoxes(session, sourceId);
  if (!boxes) throw new BackendError(404, "Unknown frame; run the query again");
  return boxes;
}

/** POST /frames/boxes: every box on several frames; unknown frames are left out. */
export async function boxesOnFrames(session: Session, sourceIds: string[]): Promise<Record<string, Localization[]>> {
  return Object.fromEntries(await framesBoxes(session, sourceIds));
}
