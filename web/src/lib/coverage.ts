// Per-class coverage of a frame (LVIS style), and training consistency.
// Concepts match exactly; the taxonomy is never consulted.

import type { Localization, SignOff } from "@/api/types";

export type FrameState = "open" | "done" | "changed";

/** Sign-offs on loaded moments: moment, then concept. */
export type SignOffs = Readonly<Record<string, Readonly<Record<string, SignOff>>>>;

export interface ClassStatus {
  concept: string;
  state: FrameState;
  signoff: SignOff | null;
  /** Boxes of the class on the frame now. */
  count: number;
  /** Boxes of the class now that were not there at sign-off. */
  added: number;
  /** Boxes there at sign-off that are gone or relabeled. */
  removed: number;
}

export interface FrameStatus {
  /** Over the classes asked about; open when none are. */
  state: FrameState;
  classes: ClassStatus[];
  /** Sign-offs on the frame for other classes. */
  others: SignOff[];
}

/** The frame's sign-offs by concept, newest first across its moments. */
export function frameSignOffs(boxes: Localization[], signoffs: SignOffs): Map<string, SignOff[]> {
  const out = new Map<string, SignOff[]>();
  for (const m of new Set(boxes.map((b) => b.imaged_moment_uuid))) {
    for (const s of Object.values(signoffs[m] ?? {})) out.set(s.concept, [...(out.get(s.concept) ?? []), s]);
  }
  for (const list of out.values()) list.sort((a, b) => b.signed_at.localeCompare(a.signed_at));
  return out;
}

/**
 * One class on a frame from the boxes known on it. *whole* says every box
 * on the frame is loaded; otherwise a box missing since sign-off can't be
 * told from one the query didn't return. A box relabeled away is known.
 */
export function classStatus(concept: string, boxes: Localization[], found: SignOff[], whole: boolean): ClassStatus {
  const here = new Set(boxes.filter((b) => b.concept === concept).map((b) => b.uuid));
  if (!found.length) return { concept, state: "open", signoff: null, count: here.size, added: 0, removed: 0 };
  const known = new Set(boxes.map((b) => b.uuid));
  const recorded = new Set(found.flatMap((s) => s.boxes));
  const added = [...here].filter((u) => !recorded.has(u)).length;
  const removed = [...recorded].filter((u) => !here.has(u) && (whole || known.has(u))).length;
  return { concept, state: added || removed ? "changed" : "done", signoff: found[0], count: here.size, added, removed };
}

/** A frame's coverage for *classes*, plus what else was checked on it. */
export function frameStatus(
  boxes: Localization[],
  signoffs: SignOffs,
  classes: readonly string[],
  whole: boolean,
): FrameStatus {
  const byConcept = frameSignOffs(boxes, signoffs);
  const statuses = classes.map((c) => classStatus(c, boxes, byConcept.get(c) ?? [], whole));
  const others = [...byConcept.entries()]
    .filter(([c]) => !classes.includes(c))
    .map(([, list]) => list[0])
    .sort((a, b) => a.concept.localeCompare(b.concept));
  const state: FrameState = !statuses.length
    ? "open"
    : statuses.some((s) => s.state === "changed")
      ? "changed"
      : statuses.some((s) => s.state === "open")
        ? "open"
        : "done";
  return { state, classes: statuses, others };
}

export type TrainingState = "none" | "all" | "partial";

/** Whether a frame's boxes agree on the training flag. */
export function trainingState(boxes: Localization[]): TrainingState {
  const n = boxes.filter((b) => b.training).length;
  return n === 0 ? "none" : n === boxes.length ? "all" : "partial";
}
