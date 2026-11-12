// How to show an observation's associations. A survey of real dives found
// a handful of shapes: free text (comment), numbers (population-quantity),
// descriptors on the animal itself (surface-color | self | red), relations
// to another concept (upon | rock | nil, eating | Euphausiacea | nil),
// behaviours with no value (swimming | nil | nil), and samples. Each is
// rendered by its shape, so names never seen in the survey still read well.

import type { AssociationInfo } from "@/api/types";

export type AssociationKind = "identity" | "certainty" | "text" | "count" | "sample" | "relation" | "descriptor" | "behavior";

export interface ShownAssociation {
  kind: AssociationKind;
  /** The link name in words: "surface color", "part of". */
  name: string;
  /** The other concept, for relations. */
  target: string | null;
  value: string | null;
  raw: AssociationInfo;
}

const TEXT = new Set(["comment", "observation notes", "remark", "notes", "note"]);
const COUNT = new Set(["population-quantity", "population-density", "population-aggregation", "count"]);
const SAMPLE = new Set(["sample-reference", "sampled-by", "retrieved-by", "sample-id"]);
/** Placeholders VARS uses for "no value". */
const EMPTY = new Set(["", "nil", "null", "none"]);

function clean(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return EMPTY.has(v.toLowerCase()) ? null : v;
}

export function words(linkName: string): string {
  return linkName.replace(/[-_]+/g, " ").trim();
}

export function describeAssociation(a: AssociationInfo): ShownAssociation | null {
  const name = a.link_name.trim().toLowerCase();
  const value = clean(a.link_value);
  const toConcept = clean(a.to_concept);
  const target = toConcept && toConcept.toLowerCase() !== "self" ? toConcept : null;
  const base = { name: words(a.link_name), target, value, raw: a };
  if (name === "identity-reference") return { ...base, kind: "identity" };
  if (name === "identity-certainty") return { ...base, kind: "certainty" };
  // A placeholder with nothing in it (e.g. "alternate timecode | self | NULL").
  if (!value && !target && toConcept?.toLowerCase() === "self") return null;
  if (TEXT.has(name)) return value ? { ...base, kind: "text" } : null;
  if (COUNT.has(name)) return { ...base, kind: "count" };
  if (SAMPLE.has(name)) return { ...base, kind: "sample" };
  if (target) return { ...base, kind: "relation" };
  if (value) return { ...base, kind: "descriptor" };
  return { ...base, kind: "behavior" };
}

/** Kinds in the order they are shown. */
export const ORDER: AssociationKind[] = ["identity", "certainty", "text", "relation", "descriptor", "behavior", "count", "sample"];
