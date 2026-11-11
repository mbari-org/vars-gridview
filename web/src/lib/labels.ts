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
