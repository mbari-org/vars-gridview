// Whether a frame is fully boxed (signed off) and consistent for training.

import type { Localization, SignOff } from "@/api/types";

export type FrameState = "open" | "done" | "changed";

export interface FrameStatus {
  state: FrameState;
  signoff: SignOff | null;
  /** Boxes on the frame now that were not there at sign-off. */
  added: number;
  /** Boxes there at sign-off that are gone (only known for whole frames). */
  removed: number;
}

/**
 * A frame's sign-off status from the boxes known on it. *whole* says every
 * box on the frame is loaded; otherwise boxes missing since sign-off can't
 * be told from boxes the query didn't return.
 */
export function frameStatus(
  boxes: Localization[],
  signoffs: Readonly<Record<string, SignOff>>,
  whole: boolean,
): FrameStatus {
  const moments = new Set(boxes.map((b) => b.imaged_moment_uuid));
  const found = [...moments].map((m) => signoffs[m]).filter((s): s is SignOff => !!s);
  if (!found.length) return { state: "open", signoff: null, added: 0, removed: 0 };
  const signoff = found.reduce((a, b) => (a.signed_at >= b.signed_at ? a : b));
  const recorded = new Set(found.flatMap((s) => s.boxes));
  const here = new Set(boxes.map((b) => b.uuid));
  const added = [...here].filter((u) => !recorded.has(u)).length;
  const removed = whole ? [...recorded].filter((u) => !here.has(u)).length : 0;
  return { state: added || removed ? "changed" : "done", signoff, added, removed };
}

export type TrainingState = "none" | "all" | "partial";

/** Whether a frame's boxes agree on the training flag. */
export function trainingState(boxes: Localization[]): TrainingState {
  const n = boxes.filter((b) => b.training).length;
  return n === 0 ? "none" : n === boxes.length ? "all" : "partial";
}
