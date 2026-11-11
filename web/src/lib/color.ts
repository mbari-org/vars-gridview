// Same hue as the Qt app (crc32 of the name mod 360), so colors carry over.

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(text: string): number {
  let crc = 0xffffffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const cache = new Map<string, string>();

export function conceptHue(concept: string): number {
  return crc32(concept) % 360;
}

/** Accent color for a concept, tuned to read on the dark background. */
export function conceptColor(concept: string): string {
  let color = cache.get(concept);
  if (!color) {
    color = `hsl(${conceptHue(concept)} 70% 66%)`;
    cache.set(concept, color);
  }
  return color;
}
