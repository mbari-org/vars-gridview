// Concept colours. The hue is the Qt app's (sum of the name's code points,
// shifted, mapped the way it fed QColor.setHsl), so a concept looks the same
// in both; lightness is tuned for the dark background.

const cache = new Map<string, string>();

export function conceptHue(concept: string): number {
  let sum = 0;
  for (const ch of concept) sum += ch.codePointAt(0)!;
  // Python: round(((sum << 5) % 360) / 360 * 255), used as degrees by Qt.
  return roundHalfEven((((sum * 32) % 360) / 360) * 255);
}

/** Python's round(): ties go to the even neighbour. */
function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (Math.abs(diff - 0.5) > 1e-9) return Math.round(x);
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Accent color for a concept, tuned to read on the dark background. */
export function conceptColor(concept: string): string {
  let color = cache.get(concept);
  if (!color) {
    color = `hsl(${conceptHue(concept)} 72% 66%)`;
    cache.set(concept, color);
  }
  return color;
}
