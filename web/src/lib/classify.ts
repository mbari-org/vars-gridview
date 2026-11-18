// Hierarchical label suggestions from a box's nearest neighbors, ported
// from services/classify.py.
//
// Each neighbor votes for its concept and for its taxon at every rank, with
// a weight that grows steeply with similarity (a softmax over scores), so a
// few close matches outweigh many loose ones. The suggestion is the concept
// if the vote is decisive, otherwise the deepest rank that is. Neighbor
// labels come from Qdrant, which can lag VARS: a hint, not a label.

import type { RankVote, Suggestion, Vote } from "@/api/types";
import { getPath, type Hit } from "@/lib/vectorMath";

export const TAXONOMY_RANKS = ["kingdom", "phylum", "class", "order", "family", "genus", "species"] as const;
// Coarser than order says little ("Animalia"); never offered.
export const SUGGESTED_RANKS: readonly string[] = ["order", "family", "genus", "species"];
/** Payload fields a classify search must return. */
export const CLASSIFY_PAYLOAD = ["observation.concept", "taxonomy"];

export type Relation = Suggestion["relation"];

/** Python's round(x, digits): correctly rounded, exact ties to even. */
export function pyRound(x: number, digits: number): number {
  const fixed = x.toFixed(digits);
  // toFixed rounds exact ties away from zero; Python rounds them to even.
  const exact = Math.abs(x).toFixed(100);
  const tail = exact.slice(exact.indexOf(".") + 1 + digits);
  if (/^50*$/.test(tail)) {
    const last = Number(fixed[fixed.length - 1]);
    if (last % 2 === 1) return Number((Math.sign(x) * (Math.abs(Number(fixed)) - 10 ** -digits)).toFixed(digits));
  }
  return Number(fixed);
}

/** How a suggested label relates to the current one, by the concept tree. */
export function relate(
  suggestion: string | null | undefined,
  current: string,
  descendants: (name: string) => Iterable<string>,
): Relation {
  if (!suggestion) return "none";
  if (suggestion === current) return "same";
  try {
    if (new Set(descendants(current)).has(suggestion)) return "refines";
    if (new Set(descendants(suggestion)).has(current)) return "contains";
  } catch {
    // The tree only refines the verdict; without it, call it a difference.
  }
  return "differs";
}

function weights(scores: readonly number[], temperature: number): number[] {
  const top = Math.max(...scores);
  const raw = scores.map((s) => Math.exp((s - top) / temperature));
  const total = raw.reduce((a, b) => a + b, 0);
  return raw.map((w) => w / total);
}

function add(votes: Map<string, number>, name: string, w: number): void {
  votes.set(name, (votes.get(name) ?? 0) + w);
}

export interface ClassifyOptions {
  /** The box's present concept, for the agreement score. */
  current?: string | null;
  threshold?: number;
  temperature?: number;
  /** Rules out taxa that are not applicable labels; a coarser rank is used. */
  isConcept?: (name: string) => boolean;
}

/**
 * Vote over *hits* (payloads with `observation.concept`, `taxonomy`).
 * `relation` is left "none"; set it with `relate`, which needs the tree.
 */
export function classify(hits: readonly Hit[], options: ClassifyOptions = {}): Suggestion {
  const { current = null, threshold = 0.6, temperature = 0.02, isConcept } = options;
  const result: Suggestion = {
    concepts: [],
    ranks: [],
    suggestion: null,
    suggestion_rank: null,
    agreement: 0,
    neighbors: hits.length,
    relation: "none",
  };
  if (!hits.length) return result;
  const w = weights(
    hits.map((h) => h.score),
    temperature,
  );

  const concepts = new Map<string, number>();
  const ranks = new Map<string, Map<string, number>>(TAXONOMY_RANKS.map((r) => [r, new Map()]));
  hits.forEach((hit, i) => {
    const concept = getPath(hit.payload, "observation.concept");
    if (typeof concept === "string" && concept) add(concepts, concept, w[i]);
    const taxonomy = getPath(hit.payload, "taxonomy");
    if (taxonomy && typeof taxonomy === "object") {
      for (const rank of TAXONOMY_RANKS) {
        const name = (taxonomy as Record<string, unknown>)[rank];
        if (typeof name === "string" && name) add(ranks.get(rank)!, name, w[i]);
      }
    }
  });

  result.concepts = [...concepts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, p]): Vote => ({ name, p: pyRound(p, 4) }));
  for (const rank of TAXONOMY_RANKS) {
    let best: [string, number] | null = null;
    for (const entry of ranks.get(rank)!) if (!best || entry[1] > best[1]) best = entry;
    if (best) result.ranks.push({ rank, name: best[0], p: pyRound(best[1], 4) });
  }

  if (result.concepts.length && result.concepts[0].p >= threshold) {
    result.suggestion = result.concepts[0];
    result.suggestion_rank = "concept";
  } else {
    for (const vote of [...result.ranks].reverse() as RankVote[]) {
      if (!SUGGESTED_RANKS.includes(vote.rank)) continue;
      if (isConcept && !isConcept(vote.name)) continue;
      if (vote.p >= threshold) {
        result.suggestion = { name: vote.name, p: vote.p };
        result.suggestion_rank = vote.rank;
        break;
      }
    }
  }

  if (current) {
    result.agreement = pyRound(concepts.get(current) ?? 0, 4);
    // A coarser label than the neighbors' (a genus next to species): credit
    // the vote for that taxon, so it does not read as wrong.
    if (!result.agreement) {
      for (const rank of [...TAXONOMY_RANKS].reverse()) {
        const p = ranks.get(rank)!.get(current);
        if (p) {
          result.agreement = pyRound(p, 4);
          break;
        }
      }
    }
  }
  return result;
}

/** Labels to offer for a new box, best first: the suggestion (which may be
 * a taxon above species), then the concepts with the most votes. */
export function topLabels(s: Suggestion | null, n = 4): Vote[] {
  if (!s) return [];
  const out: Vote[] = s.suggestion ? [s.suggestion] : [];
  for (const v of s.concepts) if (!out.some((o) => o.name === v.name)) out.push(v);
  return out.slice(0, n);
}

/** The label to use when one must be picked: the suggestion, else the
 * concept with the most votes, marked weak. Null with no neighbors. */
export function bestGuess(s: Suggestion | null): (Vote & { weak: boolean }) | null {
  if (s?.suggestion) return { ...s.suggestion, weak: false };
  const top = s?.concepts[0];
  return top ? { ...top, weak: true } : null;
}
