// Training consistency of a frame: a detector learns unmarked boxes on a
// training frame as background, so a frame's boxes should agree.

import type { Localization } from "@/api/types";

export type TrainingState = "none" | "all" | "partial";

/** Whether a frame's boxes agree on the training flag. */
export function trainingState(boxes: Localization[]): TrainingState {
  const n = boxes.filter((b) => b.training).length;
  return n === 0 ? "none" : n === boxes.length ? "all" : "partial";
}
