// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canny, grayOf, hueOf, measure, METRICS } from "@/lib/imageMetrics";

// Reference outputs of services/image_metrics.measure (OpenCV, numpy) on
// synthetic images: a 64 x 48 scene and an odd-sized 37 x 29 one.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/imageMetrics.json", import.meta.url), "utf8"));

function rgba(b64: string): Uint8ClampedArray {
  const rgb = new Uint8Array(Buffer.from(b64, "base64"));
  const out = new Uint8ClampedArray((rgb.length / 3) * 4);
  for (let i = 0, o = 0; i < rgb.length; i += 3, o += 4) out.set([rgb[i], rgb[i + 1], rgb[i + 2], 255], o);
  return out;
}

describe("measure", () => {
  it.each(Object.keys(fixtures))("matches image_metrics.measure on %s", (name) => {
    const { w, h, rgb, measure: want } = fixtures[name];
    const got = measure(rgba(rgb), w, h);
    expect(Object.keys(got).sort()).toEqual([...METRICS].sort());
    for (const key of METRICS) {
      // Relative 1e-9: every metric is exact up to float summation order.
      expect(Math.abs(got[key] - want[key])).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(want[key])));
    }
  });

  it("ignores alpha", () => {
    const { w, h, rgb } = fixtures.scene;
    const px = rgba(rgb);
    const before = measure(px, w, h);
    for (let o = 3; o < px.length; o += 4) px[o] = 7;
    expect(measure(px, w, h)).toEqual(before);
  });
});

describe("conversions", () => {
  it("computes gray and hue with OpenCV's fixed point", () => {
    // Exhaustively checked against cv2 for all 2^24 colors; spot checks here.
    const px = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 200, 90, 255, 128, 128, 128, 255]);
    expect(Array.from(grayOf(px, 5))).toEqual([76, 150, 29, 131, 128]);
    expect(Array.from(hueOf(px, 5))).toEqual([0, 60, 120, 73, 0]);
  });

  it("finds no edges in a flat image and a closed outline around a square", () => {
    const w = 20;
    const gray = new Uint8Array(w * w);
    expect(canny(gray, w, w, 100, 200).some((v) => v)).toBe(false);
    for (let y = 5; y < 15; y++) gray.fill(200, y * w + 5, y * w + 15);
    const edges = canny(gray, w, w, 100, 200);
    expect(edges[10 * w + 10]).toBe(0); // interior
    expect(edges[10 * w + 4] || edges[10 * w + 5]).toBe(1); // left side
    expect(edges[4 * w + 10] || edges[5 * w + 10]).toBe(1); // top side
  });
});
