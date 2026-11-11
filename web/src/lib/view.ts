// Client-side filtering and sorting of the loaded page.

import type { Localization } from "@/api/types";
import { labelOf } from "@/lib/labels";

export type StatusFilter = "all" | "unverified" | "verified" | "training" | "not-training";

export interface ViewFilters {
  status: StatusFilter;
  text: string;
}

export function matchesStatus(loc: Localization, status: StatusFilter): boolean {
  switch (status) {
    case "unverified":
      return !loc.verifier;
    case "verified":
      return !!loc.verifier;
    case "training":
      return loc.training;
    case "not-training":
      return !loc.training;
    default:
      return true;
  }
}

export function matchesFilters(loc: Localization, f: ViewFilters): boolean {
  if (!matchesStatus(loc, f.status)) return false;
  const text = f.text.trim().toLowerCase();
  if (text) {
    const haystack = [labelOf(loc), loc.observer, loc.verifier ?? "", loc.uuid]
      .join(" ")
      .toLowerCase();
    if (!text.split(/\s+/).every((term) => haystack.includes(term))) {
      return false;
    }
  }
  return true;
}

type Key = string | number | null;

export interface SortOption {
  id: string;
  label: string;
  key: (loc: Localization) => Key;
}

const area = (l: Localization) => l.box.width * l.box.height;

export const SORT_OPTIONS: SortOption[] = [
  { id: "query", label: "Query order", key: () => null },
  { id: "label", label: "Label", key: (l) => labelOf(l).toLowerCase() },
  { id: "time", label: "Recorded time", key: (l) => l.recorded_timestamp },
  { id: "area", label: "Box area", key: area },
  { id: "width", label: "Box width", key: (l) => l.box.width },
  { id: "height", label: "Box height", key: (l) => l.box.height },
  { id: "aspect", label: "Aspect ratio", key: (l) => l.box.width / l.box.height },
  {
    id: "depth",
    label: "Depth",
    key: (l) => {
      const d = l.ancillary.depth_meters;
      return typeof d === "number" ? d : null;
    },
  },
  { id: "confidence", label: "Confidence", key: (l) => l.confidence },
  { id: "observer", label: "Observer", key: (l) => l.observer.toLowerCase() },
  { id: "verifier", label: "Verifier", key: (l) => l.verifier?.toLowerCase() ?? null },
  { id: "frame", label: "Frame", key: (l) => l.source_id },
];

function compareKeys(a: Key, b: Key): number {
  // Missing values sort last whatever the direction.
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

/** Stable sort; ties keep query order. */
export function sortLocalizations(
  locs: Localization[],
  sortId: string,
  descending: boolean,
): Localization[] {
  const option = SORT_OPTIONS.find((o) => o.id === sortId);
  if (!option || option.id === "query") {
    return descending ? [...locs].reverse() : locs;
  }
  const keyed = locs.map((loc, index) => ({ loc, index, key: option.key(loc) }));
  keyed.sort((a, b) => {
    let c = compareKeys(a.key, b.key);
    if (descending && a.key !== null && b.key !== null) c = -c;
    return c || a.index - b.index;
  });
  return keyed.map((k) => k.loc);
}
