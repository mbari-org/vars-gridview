// Timestamps as integer microseconds since the epoch (UTC), the precision
// Python's datetime keeps, so elapsed times round the same way.

import { pyRound } from "./values";

/** Microseconds since 1970-01-01T00:00:00Z. */
export type Micros = number;

const ISO =
  /^(\d{4})-?(\d{2})-?(\d{2})(?:[T ](\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d+))?)?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/** Parse ISO 8601 as the iso8601 package does (no zone means UTC); throws if invalid. */
export function parseIso(text: string): Micros {
  const m = ISO.exec(text.trim());
  if (!m) throw new Error(`Invalid ISO 8601 timestamp: ${text}`);
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map((v) => Number(v ?? 0));
  const fraction = Number(((m[7] ?? "") + "000000").slice(0, 6));
  const base = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(base);
  if (
    month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59 ||
    check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid ISO 8601 timestamp: ${text}`);
  }
  let offsetMinutes = 0;
  const zone = m[8];
  if (zone && zone.toUpperCase() !== "Z") {
    const digits = zone.slice(1).replace(":", "");
    const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0);
    offsetMinutes = zone[0] === "-" ? -minutes : minutes;
  }
  return (base - offsetMinutes * 60_000) * 1000 + fraction;
}

/** ISO 8601 in UTC, as the server sent it: seconds, microseconds only when set, "Z". */
export function formatIso(micros: Micros): string {
  const seconds = Math.floor(micros / 1_000_000);
  const fraction = micros - seconds * 1_000_000;
  const whole = new Date(seconds * 1000).toISOString().slice(0, 19);
  return fraction ? `${whole}.${String(fraction).padStart(6, "0")}Z` : `${whole}Z`;
}

/** Milliseconds from *start* to *end*, rounded as Python does. */
export function elapsedMillis(start: Micros, end: Micros): number {
  return pyRound((end - start) / 1000);
}

/**
 * The best timestamp for a moment: recorded, else video start plus elapsed
 * time or timecode. Null when none can be worked out (including a timecode
 * that is not HH:MM:SS:FF, where Python would raise).
 */
export function getTimestamp(
  videoStart: Micros | null,
  recorded: Micros | null = null,
  elapsedMillisValue: number | null = null,
  timecode: string | null = null,
): Micros | null {
  if (recorded != null) return recorded;
  if (videoStart == null) return null;
  if (elapsedMillisValue != null) return videoStart + Math.trunc(elapsedMillisValue) * 1000;
  if (timecode != null) {
    const parts = timecode.split(":");
    if (parts.length !== 4 || !parts.every((p) => /^\s*[+-]?\d+\s*$/.test(p))) return null;
    const [h, m, s] = parts.map(Number);
    return videoStart + ((h * 60 + m) * 60 + s) * 1_000_000;
  }
  return null;
}
