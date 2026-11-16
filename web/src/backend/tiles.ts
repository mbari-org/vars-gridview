// Tile images: a box's crop straight from Skimmer.
import type { Localization } from "@/api/types";
import { connected, m3 } from "@/backend/connection";
import { cropUrl } from "@/backend/images";

/** Skimmer URL of a box's crop; null before sign-in or without media. */
export function tileUrl(loc: Localization): string | null {
  return connected() ? cropUrl(m3(), loc, loc.box) : null;
}
