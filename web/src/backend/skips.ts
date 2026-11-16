// Boxes a query could not show, and safe fixes for bad box data.

import { BOX_KEYS, jsonEqual } from "./association";
import { pyFloat, pyRound } from "./values";

export type SkipStage = "row" | "box" | "frame";

/** One box left out of a result. */
export interface Skip {
  /** Short, user-facing cause; skips are grouped by it. */
  reason: string;
  stage: SkipStage;
  /** The box, when known. */
  associationUuid: string | null;
  /** Specifics, such as the validation error. */
  detail: string;
  /** Column values of an unreadable row. */
  raw: Record<string, string>;
}

export function skip(
  reason: string,
  stage: SkipStage,
  associationUuid: string | null = null,
  detail = "",
  raw: Record<string, string> = {},
): Skip {
  return { reason, stage, associationUuid, detail, raw };
}

/**
 * *linkValue*'s box made valid, or null if it can't be fixed safely.
 * Non-integer coordinates are rounded and a box hanging off the top or left
 * edge is clipped there; other keys are kept. Anything else needs a person.
 */
export function repairBox(linkValue: string | null): Record<string, unknown> | null {
  let data: unknown;
  try {
    data = JSON.parse(linkValue ?? "");
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (BOX_KEYS.some((k) => !(k in d))) return null;
  let x: number, y: number, w: number, h: number;
  try {
    [x, y, w, h] = BOX_KEYS.map((k) => {
      const value = pyFloat(d[k]);
      if (!Number.isFinite(value)) throw new Error("not finite");
      return pyRound(value);
    });
  } catch {
    return null;
  }
  if (x < 0) [w, x] = [w + x, 0];
  if (y < 0) [h, y] = [h + y, 0];
  if (w <= 0 || h <= 0) return null;
  const fixed = { ...d, x, y, width: w, height: h };
  return jsonEqual(fixed, d) ? null : fixed;
}
