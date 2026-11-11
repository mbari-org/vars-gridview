// What an edit will do to a localization, applied before the server answers
// so the grid responds at once. The server's reply replaces these guesses.

import type { Box, Localization } from "@/api/types";

export type Predict = (loc: Localization) => Localization;

export function labeled(concept: string | null, part: string | null, user: string): Predict {
  return (loc) => ({
    ...loc,
    concept: concept ?? loc.concept,
    part: part ?? loc.part,
    verifier: user,
    observer: concept && concept !== loc.concept ? user : loc.observer,
  });
}

/** Siblings share the observation, so they take its new concept too. */
export function relabeled(concept: string): Predict {
  return (loc) => ({ ...loc, concept });
}

export function verified(value: boolean, user: string): Predict {
  return (loc) => ({ ...loc, verifier: value ? user : null });
}

export function trained(value: boolean): Predict {
  return (loc) => ({ ...loc, training: value });
}

export function accepted(user: string): Predict {
  return (loc) => ({ ...loc, verifier: user, training: true });
}

export function moved(box: Box): Predict {
  return (loc) => ({ ...loc, box: { ...box } });
}

/** Restore saved copies (undo/redo of an edit). */
export function restoredFrom(copies: Localization[]): Predict {
  const byUuid = new Map(copies.map((c) => [c.uuid, c]));
  return (loc) => byUuid.get(loc.uuid) ?? loc;
}

/** Apply each overlay in order to the boxes it covers. */
export function overlay(
  loc: Localization,
  overlays: readonly { uuids: ReadonlySet<string>; predict: Predict }[],
): Localization {
  return overlays.reduce((l, o) => (o.uuids.has(l.uuid) ? o.predict(l) : l), loc);
}
