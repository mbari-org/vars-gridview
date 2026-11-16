// Annosaurus query requests: constraint wire format, merging, and the
// localization query GridView runs.

import type { Constraint } from "@/api/types";
import type { QueryRequest } from "./m3";
import { QUERY_SELECT_COLUMNS } from "./rows";

/** One constraint as Annosaurus takes it; unset keys are left out. */
export type QueryConstraint = {
  column: string;
  between?: string[];
  contains?: string;
  equals?: string;
  in?: string[];
  isnull?: boolean;
  like?: string;
  notlike?: string;
  max?: number;
  min?: number;
  minmax?: number[];
};

type Loose = { [K in keyof QueryConstraint]?: QueryConstraint[K] | null };

const KEYS = ["between", "contains", "equals", "in", "isnull", "like", "notlike", "max", "min", "minmax"] as const;

/** The wire form of a constraint: known keys only, nulls dropped. */
export function toWire(constraint: Loose & { column: string }): QueryConstraint {
  const out: Record<string, unknown> = { column: constraint.column };
  for (const key of KEYS) {
    const value = constraint[key];
    if (value != null) out[key] = value;
  }
  return out as QueryConstraint;
}

/**
 * Merge equals/in constraints on the same column into one (equals for one
 * value, in for several). Other kinds are kept as they are.
 */
export function mergeConstraints(constraints: QueryConstraint[]): QueryConstraint[] {
  const grouped = new Map<string, QueryConstraint[]>();
  for (const c of constraints) {
    const group = grouped.get(c.column);
    if (group) group.push(c);
    else grouped.set(c.column, [c]);
  }
  const merged: QueryConstraint[] = [];
  for (const [column, group] of grouped) {
    const values = new Set<string>();
    for (const c of group) {
      if (c.equals != null) values.add(c.equals);
      else if (c.in != null) c.in.forEach((v) => values.add(v));
      else merged.push(c);
    }
    if (values.size === 1) merged.push({ column, equals: [...values][0] });
    else if (values.size > 1) merged.push({ column, in: [...values] });
  }
  return merged;
}

/** The localization query: bounding boxes matching *constraints*, by time. */
export function buildRequest(constraints: Constraint[], limit: number, offset: number): QueryRequest {
  return {
    select: [...QUERY_SELECT_COLUMNS],
    where: [
      { column: "link_name", equals: "bounding box" },
      ...mergeConstraints(constraints.map((c) => toWire(c))),
    ],
    orderBy: ["index_recorded_timestamp"],
    limit,
    offset,
  };
}
