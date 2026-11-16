// One picture boxes are drawn on: a still image URL, or a video URL plus an
// elapsed time. Boxes are in source-video pixels; a proxy video's frame is
// 1/scale that size.

/** cyrb53: a fast 53-bit string hash (not cryptographic). */
function cyrb53(text: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A stable 28-hex-digit id for *text* (two seeded cyrb53 hashes). */
export function stableId(text: string): string {
  return [1, 2].map((seed) => cyrb53(text, seed).toString(16).padStart(14, "0")).join("");
}

export class FrameSource {
  readonly id: string;

  constructor(
    readonly url: string,
    readonly elapsedTimeMillis: number | null,
    readonly scaleX = 1,
    readonly scaleY = 1,
  ) {
    this.id = stableId(`${url}|${elapsedTimeMillis}`);
  }

  get isVideo(): boolean {
    return this.elapsedTimeMillis !== null;
  }
}
