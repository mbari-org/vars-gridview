// Query filters a user can add, and how each becomes Annosaurus constraints.

import type { Constraint } from "@/api/types";

export type PickSource = "concepts" | "sequences" | "users";

export type FilterInput =
  | { type: "pick"; source: PickSource; multiple: boolean }
  | { type: "text"; placeholder: string }
  | { type: "uuids" }
  | { type: "range"; unit: string }
  | { type: "flag" };

export interface FilterDef {
  kind: string;
  label: string;
  hint: string;
  input: FilterInput;
  column?: string;
  /** Concept filters expand to the concept's descendants when added. */
  expandsDescendants?: boolean;
}

export interface QueryFilter {
  id: string;
  kind: string;
  values: string[];
  min?: number | null;
  max?: number | null;
  /** Resolved descendants for concept-tree filters. */
  expanded?: string[];
}

const pick = (source: PickSource, multiple = true): FilterInput => ({
  type: "pick",
  source,
  multiple,
});
const text = (placeholder: string): FilterInput => ({ type: "text", placeholder });

export const FILTERS: FilterDef[] = [
  { kind: "concept", label: "Concept", hint: "One or more exact concepts", input: pick("concepts"), column: "concept" },
  { kind: "concept-tree", label: "Concept and descendants", hint: "A concept plus everything under it in the knowledge base", input: pick("concepts", false), column: "concept", expandsDescendants: true },
  { kind: "sequence", label: "Video sequence", hint: "Dive or deployment names", input: pick("sequences"), column: "video_sequence_name" },
  { kind: "observer", label: "Observer", hint: "Who made the annotation", input: pick("users"), column: "observer" },
  { kind: "verifier", label: "Verified by", hint: "Boxes verified by a user", input: pick("users", false) },
  { kind: "verified", label: "Verified", hint: "Only boxes someone has verified", input: { type: "flag" } },
  { kind: "unverified", label: "Not verified", hint: "Only boxes nobody has verified", input: { type: "flag" } },
  { kind: "training", label: "Marked for training", hint: "Only boxes tagged for training", input: { type: "flag" } },
  { kind: "not-training", label: "Not marked for training", hint: "Only boxes not tagged for training", input: { type: "flag" } },
  { kind: "signed-off", label: "Signed off for", hint: "Frames checked for every one of these exact concepts", input: pick("concepts"), column: "signed_off_for" },
  { kind: "not-signed-off", label: "Not signed off for", hint: "Frames still to check for these exact concepts, or changed since", input: pick("concepts"), column: "not_signed_off_for" },
  { kind: "generator", label: "Generator", hint: "Model or tool that created the box", input: text("e.g. yolov8") },
  { kind: "depth", label: "Depth", hint: "Depth range in meters", input: { type: "range", unit: "m" }, column: "depth_meters" },
  { kind: "chief_scientist", label: "Chief scientist", hint: "Exact name", input: text("Name"), column: "chief_scientist" },
  { kind: "camera_platform", label: "Platform", hint: "e.g. Doc Ricketts", input: text("Platform"), column: "camera_platform" },
  { kind: "camera_id", label: "Camera ID", hint: "Exact camera ID", input: text("Camera ID"), column: "camera_id" },
  { kind: "activity", label: "Activity", hint: "Exact activity", input: text("Activity"), column: "activity" },
  { kind: "observation_group", label: "Observation group", hint: "Exact group", input: text("Group"), column: "observation_group" },
  { kind: "association_uuid", label: "Association UUIDs", hint: "Paste one per line", input: { type: "uuids" }, column: "association_uuid" },
  { kind: "observation_uuid", label: "Observation UUIDs", hint: "Paste one per line", input: { type: "uuids" }, column: "observation_uuid" },
  { kind: "imaged_moment_uuid", label: "Imaged moment UUIDs", hint: "Paste one per line", input: { type: "uuids" }, column: "imaged_moment_uuid" },
  { kind: "image_reference_uuid", label: "Image reference UUIDs", hint: "Paste one per line", input: { type: "uuids" }, column: "image_reference_uuid" },
  { kind: "video_reference_uuid", label: "Video reference UUIDs", hint: "Paste one per line", input: { type: "uuids" }, column: "video_reference_uuid" },
];

export function filterDef(kind: string): FilterDef {
  const def = FILTERS.find((f) => f.kind === kind);
  if (!def) throw new Error(`Unknown filter ${kind}`);
  return def;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Split pasted text into UUIDs; returns the valid ones and the rejects. */
export function parseUuids(raw: string): { valid: string[]; invalid: string[] } {
  const tokens = raw.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
  const valid = [...new Set(tokens.filter((t) => UUID_RE.test(t)).map((t) => t.toLowerCase()))];
  const invalid = tokens.filter((t) => !UUID_RE.test(t));
  return { valid, invalid };
}

// JSON LIKE patterns; Annosaurus stores box metadata as a JSON string.
const jsonLike = (key: string, value?: string) =>
  value === undefined ? `%"${key}":%` : `%"${key}":%${value}%`;

function equalsOrIn(column: string, values: string[]): Constraint {
  return values.length === 1
    ? { column, equals: values[0] }
    : { column, in: values };
}

export function toConstraints(filter: QueryFilter): Constraint[] {
  const def = filterDef(filter.kind);
  switch (filter.kind) {
    case "verified":
      return [{ column: "link_value", like: jsonLike("verifier") }];
    case "unverified":
      return [{ column: "link_value", notlike: jsonLike("verifier") }];
    case "verifier":
      return [{ column: "link_value", like: jsonLike("verifier", filter.values[0]) }];
    case "training":
      return [{ column: "link_value", like: jsonLike("tags", "training") }];
    case "not-training":
      return [{ column: "link_value", notlike: jsonLike("tags", "training") }];
    case "generator":
      return [{ column: "link_value", like: jsonLike("generator", filter.values[0]) }];
    case "depth": {
      const { min, max } = filter;
      const hasMin = min !== null && min !== undefined;
      const hasMax = max !== null && max !== undefined;
      if (hasMin && hasMax) return [{ column: "depth_meters", minmax: [min, max] }];
      if (hasMin) return [{ column: "depth_meters", min }];
      if (hasMax) return [{ column: "depth_meters", max }];
      return [];
    }
    case "concept-tree":
      return [equalsOrIn("concept", [...new Set([...filter.values, ...(filter.expanded ?? [])])])];
    default:
      return filter.values.length ? [equalsOrIn(def.column!, filter.values)] : [];
  }
}

export function describe(filter: QueryFilter): string {
  const def = filterDef(filter.kind);
  const v = filter.values;
  switch (def.input.type) {
    case "flag":
      return def.label;
    case "range": {
      const { min, max } = filter;
      if (min != null && max != null) return `${def.label} ${min}-${max} m`;
      if (min != null) return `${def.label} >= ${min} m`;
      return `${def.label} <= ${max} m`;
    }
    case "uuids":
      return v.length === 1 ? `${def.label.replace(/s$/, "")} ${v[0].slice(0, 8)}` : `${v.length} ${def.label}`;
    default: {
      if (filter.kind === "concept-tree") {
        const n = filter.expanded?.filter((c) => c !== v[0]).length ?? 0;
        return n ? `${v[0]} + ${n} descendants` : v[0];
      }
      const shown = v.length > 3 ? `${v.slice(0, 2).join(", ")} +${v.length - 2}` : v.join(", ");
      return `${def.label}: ${shown}`;
    }
  }
}

/** True when the filter has enough input to add. */
export function isComplete(filter: QueryFilter): boolean {
  const def = filterDef(filter.kind);
  if (def.input.type === "flag") return true;
  if (def.input.type === "range") return filter.min != null || filter.max != null;
  return filter.values.length > 0;
}
