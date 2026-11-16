// Sign-off filters in a query: not Annosaurus columns, so they are split
// off and applied with the sign-offs the GridView server keeps.
import type { Constraint, Localization } from "@/api/types";

export const SIGNED_OFF_FOR = "signed_off_for";
export const NOT_SIGNED_OFF_FOR = "not_signed_off_for";

export interface CoverageTerms {
  constraints: Constraint[];
  signed: string[];
  unsigned: string[];
}

export function splitTerms(constraints: Constraint[]): CoverageTerms {
  const rest: Constraint[] = [];
  const signed = new Set<string>();
  const unsigned = new Set<string>();
  for (const c of constraints) {
    const values = c.equals != null ? [c.equals] : (c.in ?? []);
    if (c.column === SIGNED_OFF_FOR) values.forEach((v) => signed.add(v));
    else if (c.column === NOT_SIGNED_OFF_FOR) values.forEach((v) => unsigned.add(v));
    else rest.push(c);
  }
  return { constraints: rest, signed: [...signed].sort(), unsigned: [...unsigned].sort() };
}

/** Signed-off moments, with the boxes recorded for them. */
export type SignedMoments = Record<string, string[]>;

/** Leave out boxes on moments signed off for all *concepts*, unless a box of
 * one of them there was not recorded at sign-off (the frame changed). */
export function dropCovered<T extends Pick<Localization, "uuid" | "imaged_moment_uuid" | "concept">>(
  boxes: T[],
  concepts: string[],
  signed: SignedMoments,
): T[] {
  const wanted = new Set(concepts);
  const recorded = new Map(Object.entries(signed).map(([m, b]) => [m.toLowerCase(), new Set(b.map((u) => u.toLowerCase()))]));
  const changed = new Set<string>();
  for (const b of boxes) {
    const m = b.imaged_moment_uuid.toLowerCase();
    const known = recorded.get(m);
    if (known && wanted.has(b.concept) && !known.has(b.uuid.toLowerCase())) changed.add(m);
  }
  return boxes.filter((b) => {
    const m = b.imaged_moment_uuid.toLowerCase();
    return !recorded.has(m) || changed.has(m);
  });
}
