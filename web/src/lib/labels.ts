import type { Localization } from "@/api/types";

export function labelOf(loc: Pick<Localization, "concept" | "part">): string {
  return loc.part && loc.part !== "self" ? `${loc.concept} ${loc.part}` : loc.concept;
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().replace("T", " ").replace(/\.\d+Z$|Z$/, " UTC");
}

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? word : many}`;
}

/** "just now", "5m ago", "3h ago", "2d ago". */
export function ago(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** What annotators enter for "a bunch, not counted" as a population quantity. */
export const MANY = "999";

/** "a group of 12", or "a group (a bunch)" for 999. */
export function groupOf(population: string): string {
  return population === MANY ? "a group (a bunch)" : `a group of ${population}`;
}

/** Short tile badge for a population quantity. */
export function groupBadge(population: string): string {
  return population === MANY ? "many" : `\u00d7${population}`;
}
