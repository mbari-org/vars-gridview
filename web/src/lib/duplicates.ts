// Boxes drawn twice: on the same frame, overlapping almost entirely. Often
// two detector passes, or a person boxing what a model already had.

import type { Box, Localization } from "@/api/types";

export function iou(a: Box, b: Box): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

/** Which copy to keep: verified first, then a person's over a model's, then confidence. */
function rank(l: Localization): number[] {
  return [l.verifier ? 1 : 0, l.generator ? 0 : 1, l.confidence ?? 0, l.training ? 1 : 0];
}

export function better(a: Localization, b: Localization): number {
  const [ra, rb] = [rank(a), rank(b)];
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i] - ra[i];
  return 0;
}

/**
 * Groups of boxes on the same frame overlapping by at least *threshold*
 * (intersection over union), best copy first. Overlap chains join groups.
 */
export function findDuplicates(locs: Localization[], threshold = 0.7): Localization[][] {
  const byFrame = new Map<string, Localization[]>();
  for (const l of locs) {
    const list = byFrame.get(l.source_id) ?? [];
    list.push(l);
    byFrame.set(l.source_id, list);
  }
  const groups: Localization[][] = [];
  for (const boxes of byFrame.values()) {
    if (boxes.length < 2) continue;
    // Union-find over overlapping pairs.
    const parent = boxes.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        if (iou(boxes[i].box, boxes[j].box) >= threshold) parent[find(i)] = find(j);
      }
    }
    const sets = new Map<number, Localization[]>();
    boxes.forEach((b, i) => {
      const root = find(i);
      sets.set(root, [...(sets.get(root) ?? []), b]);
    });
    for (const set of sets.values()) if (set.length > 1) groups.push([...set].sort(better));
  }
  return groups;
}

/** Whether every copy in a group carries the same label. */
export function sameLabel(group: Localization[]): boolean {
  return group.every((l) => l.concept === group[0].concept && l.part === group[0].part);
}

/**
 * Join pairs of near-identical boxes into groups, best copy first. Pairs
 * naming boxes not in *known* are dropped; groups keep the order in which
 * their first box appears in *order*.
 */
export function groupPairs(
  pairs: { a: string; b: string }[],
  known: Record<string, Localization>,
  order: string[] = [],
): Localization[][] {
  const parent = new Map<string, string>();
  const find = (u: string): string => {
    let root = u;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(u, root);
    return root;
  };
  for (const { a, b } of pairs) {
    if (!known[a] || !known[b]) continue;
    for (const u of [a, b]) if (!parent.has(u)) parent.set(u, u);
    parent.set(find(a), find(b));
  }
  const sets = new Map<string, Localization[]>();
  for (const u of parent.keys()) {
    const root = find(u);
    sets.set(root, [...(sets.get(root) ?? []), known[u]]);
  }
  const rank = new Map(order.map((u, i) => [u, i]));
  const first = (g: Localization[]) => Math.min(...g.map((l) => rank.get(l.uuid) ?? Infinity));
  return [...sets.values()]
    .filter((g) => g.length > 1)
    .map((g) => [...g].sort(better))
    .sort((x, y) => first(x) - first(y));
}
