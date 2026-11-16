import { describe, expect, it } from "vitest";
import { correctColor, measureColor } from "@/lib/colorCorrection";

// The same synthetic 64 x 64 image as a check against display.py.
function image(): Uint8ClampedArray {
  const px = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++) {
    px.set([(i * 37) % 120, ((i * 53) % 200) + 40, ((i * 91) % 220) + 20, 255], i * 4);
  }
  return px;
}

describe("color correction", () => {
  it("measures what display.py measures", () => {
    const p = measureColor(image())!;
    // From measure_color: [k, gain_b, gain_g, gain_r, lo, scale, gamma].
    expect(p.k).toBeCloseTo(0.31376, 4);
    expect(p.gains[2]).toBeCloseTo(0.86625, 4);
    expect(p.gains[1]).toBeCloseTo(0.88413, 4);
    expect(p.gains[0]).toBeCloseTo(1.29771, 4);
    expect(p.lo).toBeCloseTo(0.1636, 4);
    expect(p.scale).toBeCloseTo(1.5114, 3);
    expect(p.gamma).toBe(1);
  });

  it("corrects pixels as display.py does, within rounding", () => {
    const px = image();
    correctColor(px, measureColor(px)!);
    const expected: [number, number[]][] = [
      [0, [0, 0, 0]],
      [1, [54, 58, 82]],
      [100, [185, 113, 50]],
      [2000, [111, 0, 40]],
    ];
    for (const [i, rgb] of expected) {
      const got = Array.from(px.slice(i * 4, i * 4 + 3));
      got.forEach((v, c) => expect(Math.abs(v - rgb[c])).toBeLessThanOrEqual(2));
    }
  });

  it("returns nothing for an empty image", () => {
    expect(measureColor(new Uint8ClampedArray(0))).toBeNull();
  });
});
