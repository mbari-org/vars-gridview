// Value parsing with the same rules as the Python services (UUID, int, float,
// round half to even), so the port keeps or rejects the same data.

const HEX32 = /^[0-9a-f]{32}$/;

/** Canonical lowercase UUID, as Python's UUID() accepts it; throws if invalid. */
export function parseUuid(value: string): string {
  let hex = value.trim().toLowerCase();
  if (hex.startsWith("urn:")) hex = hex.slice(4);
  if (hex.startsWith("uuid:")) hex = hex.slice(5);
  hex = hex.replace(/^\{|\}$/g, "").replace(/-/g, "");
  if (!HEX32.test(hex)) throw new Error(`Invalid UUID: ${value}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The UUID, or null when it is missing or invalid. */
export function uuidOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return parseUuid(value);
  } catch {
    return null;
  }
}

/** An integer from text; throws unless it is a whole decimal number. */
export function parseInteger(value: string): number {
  const text = value.trim();
  if (!/^[+-]?\d+$/.test(text)) throw new Error("Input should be a valid integer");
  return Number(text);
}

const FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$|^[+-]?(inf|infinity|nan)$/i;

/** A number from text, as Python's float() reads it; throws if not one. */
export function parseNumber(value: string): number {
  const text = value.trim();
  if (!FLOAT.test(text)) throw new Error("Input should be a valid number");
  const lower = text.toLowerCase().replace(/^\+/, "");
  if (lower === "nan" || lower === "-nan") return NaN;
  if (lower.startsWith("inf")) return Infinity;
  if (lower.startsWith("-inf")) return -Infinity;
  return Number(text);
}

/** Python's round(): halves go to the even neighbor. */
export function pyRound(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Python's float() on a JSON value; throws on what it would reject. */
export function pyFloat(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") return parseNumber(value);
  throw new TypeError(`float() argument must be a string or a number, not ${value === null ? "None" : typeof value}`);
}

/** Python's int() on text, or null (identity numbers). */
export function asNumber(value: string | null | undefined): number | null {
  if (value == null) return null;
  const text = String(value).trim();
  return /^[+-]?\d+$/.test(text) ? Number(text) : null;
}
