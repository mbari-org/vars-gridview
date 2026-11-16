// Class balance: training boxes per concept, counted from two narrow
// distinct downloads (Annosaurus can't group).
import type { Constraint } from "@/api/types";
import type { Annosaurus } from "@/backend/m3";
import { mergeConstraints, toWire } from "@/backend/query";
import { parseTsv } from "@/backend/tsv";

// link_value patterns, as the web app's filters write them.
const TRAINING = '%"tags":%training%';
const VERIFIED = '%"verifier":%';
// More training boxes than this is not a page, it is an archive dump.
const ROW_LIMIT = 5_000_000;

export interface TrainingCount {
  concept: string;
  training: number;
  verified: number;
}

async function count(annosaurus: Annosaurus, base: Constraint[], likes: string[]): Promise<Map<string, number>> {
  const where = [
    toWire({ column: "link_name", equals: "bounding box" }),
    ...mergeConstraints([...base, ...likes.map((like) => ({ column: "link_value", like }))].map(toWire)),
  ];
  const text = await annosaurus.download({
    select: ["association_uuid", "concept"],
    distinct: true,
    where,
    limit: ROW_LIMIT,
    offset: 0,
  });
  const { header, rows } = parseTsv(text);
  const u = header.indexOf("association_uuid");
  const c = header.indexOf("concept");
  if (!rows.length || u < 0 || c < 0) return new Map();
  // A box spans one row per image on its moment.
  const boxes = new Map<string, string>();
  for (const r of rows) if (r.length > Math.max(u, c)) boxes.set(r[u], r[c]);
  const out = new Map<string, number>();
  for (const concept of boxes.values()) out.set(concept, (out.get(concept) ?? 0) + 1);
  return out;
}

/** Training boxes per concept (and how many are verified), most first. */
export async function trainingBalance(annosaurus: Annosaurus, constraints: Constraint[]): Promise<TrainingCount[]> {
  const [training, verified] = await Promise.all([
    count(annosaurus, constraints, [TRAINING]),
    count(annosaurus, constraints, [TRAINING, VERIFIED]),
  ]);
  return [...training]
    .map(([concept, n]) => ({ concept, training: n, verified: verified.get(concept) ?? 0 }))
    .sort((a, b) => b.training - a.training || (a.concept < b.concept ? -1 : a.concept > b.concept ? 1 : 0));
}
