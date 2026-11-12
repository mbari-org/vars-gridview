// Client-side filtering and sorting of the loaded page.

import type { Localization } from "@/api/types";
import { labelOf } from "@/lib/labels";

/** Either way, only with, or only without. */
export type Tri = "any" | "yes" | "no";

export interface ViewFilters {
  verified: Tri;
  training: Tri;
  text: string;
  /** When set, only these boxes (e.g. ones whose label neighbours doubt). */
  only?: ReadonlySet<string> | null;
  /** Detector confidence range, 0..1; boxes without one show only at [0, 1]. */
  confidence?: [number, number];
}

/** Confidence on a 0..1 scale (some generators store percentages). */
export function confidence01(loc: Localization): number | null {
  const c = loc.confidence;
  if (c === null || c === undefined) return null;
  return c > 1 ? c / 100 : c;
}

function tri(value: boolean, want: Tri): boolean {
  return want === "any" || value === (want === "yes");
}

export function matchesFilters(loc: Localization, f: ViewFilters): boolean {
  if (!tri(!!loc.verifier, f.verified) || !tri(loc.training, f.training)) return false;
  if (f.only && !f.only.has(loc.uuid)) return false;
  if (f.confidence && (f.confidence[0] > 0 || f.confidence[1] < 1)) {
    const c = confidence01(loc);
    if (c === null || c < f.confidence[0] || c > f.confidence[1]) return false;
  }
  const text = f.text.trim().toLowerCase();
  if (text) {
    const haystack = [labelOf(loc), loc.observer, loc.verifier ?? "", loc.generator ?? "", loc.uuid]
      .join(" ")
      .toLowerCase();
    if (!text.split(/\s+/).every((term) => haystack.includes(term))) {
      return false;
    }
  }
  return true;
}

type Key = string | number | null;

/** What sorts can look up besides the box itself. */
export interface SortContext {
  /** Similarity to chosen boxes, or match to a search. */
  score: (loc: Localization) => number | null;
  /** How much neighbours agree with the label (0..1), once suggested. */
  agreement: (loc: Localization) => number | null;
  /** The suggested label, once suggested. */
  suggestion: (loc: Localization) => string | null;
  /** An image measurement (sharpness etc.), once computed. */
  metric: (loc: Localization, name: string) => number | null;
  /** Distance from its label's typical look, once arranged. */
  outlier: (loc: Localization) => number | null;
  /** Place in a look-alikes-together order, once arranged. */
  order: (loc: Localization) => number | null;
  /** Place in an opened list. */
  listIndex: (loc: Localization) => number | null;
}

export interface SortOption {
  id: string;
  label: string;
  group: string;
  key: (loc: Localization, ctx: SortContext) => Key;
  /** Highest first unless the user flips it (scores, measurements). */
  descendingByDefault?: boolean;
  /** Needs an image measurement computed on the server first. */
  metric?: string;
  /** Needs the embedding arrangement (outliers, clusters) first. */
  arrange?: boolean;
}

const area = (l: Localization) => l.box.width * l.box.height;
const metric = (id: string, label: string): SortOption => ({
  id: `metric:${id}`,
  label,
  group: "Image",
  metric: id,
  key: (l, ctx) => ctx.metric(l, id),
  descendingByDefault: true,
});

export const SORT_OPTIONS: SortOption[] = [
  { id: "query", label: "Query order", group: "Box", key: () => null },
  { id: "label", label: "Label", group: "Box", key: (l) => labelOf(l).toLowerCase() },
  { id: "time", label: "Recorded time", group: "Box", key: (l) => l.recorded_timestamp },
  { id: "area", label: "Box area", group: "Box", key: area },
  { id: "width", label: "Box width", group: "Box", key: (l) => l.box.width },
  { id: "height", label: "Box height", group: "Box", key: (l) => l.box.height },
  { id: "aspect", label: "Aspect ratio", group: "Box", key: (l) => l.box.width / l.box.height },
  {
    id: "depth",
    label: "Depth",
    group: "Box",
    key: (l) => {
      const d = l.ancillary.depth_meters;
      return typeof d === "number" ? d : null;
    },
  },
  { id: "confidence", label: "Confidence", group: "Box", key: (l) => l.confidence },
  { id: "observer", label: "Observer", group: "Box", key: (l) => l.observer.toLowerCase() },
  { id: "verifier", label: "Verifier", group: "Box", key: (l) => l.verifier?.toLowerCase() ?? null },
  { id: "generator", label: "Generator", group: "Box", key: (l) => l.generator?.toLowerCase() ?? null },
  { id: "frame", label: "Frame", group: "Box", key: (l) => l.source_id },
  {
    id: "similarity",
    label: "Similarity",
    group: "Analysis",
    key: (l, ctx) => ctx.score(l),
    descendingByDefault: true,
  },
  {
    id: "doubt",
    label: "Label doubt (neighbours disagree)",
    group: "Analysis",
    // Least agreement first; boxes not yet checked go last.
    key: (l, ctx) => ctx.agreement(l),
  },
  { id: "suggested", label: "Suggested label", group: "Analysis", key: (l, ctx) => ctx.suggestion(l) },
  {
    id: "outliers",
    label: "Outliers in label (least typical first)",
    group: "Analysis",
    arrange: true,
    // Label by label, the furthest from the label's usual look first.
    key: (l, ctx) => {
      const o = ctx.outlier(l);
      return `${labelOf(l).toLowerCase()}\u0001${o === null ? "9" : (1 - o).toFixed(6)}`;
    },
  },
  {
    id: "clusters",
    label: "Visual clusters (look-alikes together)",
    group: "Analysis",
    arrange: true,
    key: (l, ctx) => ctx.order(l),
  },
  { id: "list", label: "List order", group: "Analysis", key: (l, ctx) => ctx.listIndex(l) },
  metric("sharpness", "Sharpness (Laplacian)"),
  metric("sharpness_log", "Sharpness (Laplacian of Gaussian)"),
  metric("sharpness_sobel", "Sharpness (Sobel)"),
  metric("sharpness_canny", "Sharpness (Canny edges)"),
  metric("sharpness_fft", "Sharpness (frequency)"),
  metric("intensity_mean", "Brightness"),
  metric("intensity_var", "Contrast (intensity variance)"),
  metric("hue_mean", "Hue"),
  metric("hue_var", "Hue variance"),
  metric("hue_center", "Hue at the center"),
  { id: "association", label: "Association UUID", group: "Identifiers", key: (l) => l.uuid },
  { id: "observation", label: "Observation UUID", group: "Identifiers", key: (l) => l.observation_uuid },
  {
    id: "image_reference",
    label: "Image reference UUID",
    group: "Identifiers",
    key: (l) => l.image_reference_uuid,
  },
];

export const NO_CONTEXT: SortContext = {
  score: (l) => l.score ?? null,
  agreement: () => null,
  suggestion: () => null,
  metric: () => null,
  outlier: () => null,
  order: () => null,
  listIndex: () => null,
};

function compareKeys(a: Key, b: Key): number {
  // Missing values sort last whatever the direction.
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

export interface SortKey {
  id: string;
  descending: boolean;
}

/** Stable sort by one or more keys; ties keep query order. */
export function sortLocalizations(
  locs: Localization[],
  keys: SortKey[] | string,
  descending = false,
  ctx: SortContext = NO_CONTEXT,
): Localization[] {
  const list: SortKey[] = typeof keys === "string" ? [{ id: keys, descending }] : keys;
  const options = list
    .map((k) => ({ ...k, option: SORT_OPTIONS.find((o) => o.id === k.id) }))
    .filter((k) => k.option && k.option.id !== "query");
  if (!options.length) {
    return list[0]?.descending ? [...locs].reverse() : locs;
  }
  const keyed = locs.map((loc, index) => ({
    loc,
    index,
    keys: options.map((k) => k.option!.key(loc, ctx)),
  }));
  keyed.sort((a, b) => {
    for (let i = 0; i < options.length; i++) {
      const [x, y] = [a.keys[i], b.keys[i]];
      let c = compareKeys(x, y);
      if (options[i].descending && x !== null && y !== null) c = -c;
      if (c) return c;
    }
    return a.index - b.index;
  });
  return keyed.map((k) => k.loc);
}
