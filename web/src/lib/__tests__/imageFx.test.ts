// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  alignChannels,
  channel,
  eccTranslation,
  fixFringes,
  fringeEnergy,
  gaussianBlur,
  labToRgb,
  magnitude,
  medianBlur,
  rgbToLab,
  sharpen,
  shiftChannel,
  sobel,
} from "@/lib/imageFx";

// Reference outputs of services/display.py (OpenCV 5.0) on synthetic images
// stored with them. Effects match to a few levels: our Lab to RGB is float
// where OpenCV is fixed point, so ~5% of values differ, almost all by 1.
const fx = JSON.parse(readFileSync(new URL("./fixtures/imageFx.json", import.meta.url), "utf8"));

const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));

/** RGB bytes to RGBA. */
function rgba(b64: string): Uint8ClampedArray {
  const rgb = bytes(b64);
  const out = new Uint8ClampedArray((rgb.length / 3) * 4);
  for (let i = 0, o = 0; i < rgb.length; i += 3, o += 4) out.set([rgb[i], rgb[i + 1], rgb[i + 2], 255], o);
  return out;
}

/** Largest and mean absolute difference over RGB (alpha skipped). */
function diff(got: ArrayLike<number>, want: ArrayLike<number>, stride = 4, channels = 3) {
  let max = 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < got.length; i += stride) {
    for (let c = 0; c < channels; c++) {
      const d = Math.abs(got[i + c] - want[i + c]);
      max = Math.max(max, d);
      sum += d;
      n++;
    }
  }
  return { max, mean: sum / n };
}

const { w, h } = fx.scene;
const scene = rgba(fx.scene.rgb);
const F = fx.fringed;
const fringed = rgba(F.rgb);

/** Standardized gradient magnitude, as display._gradient_magnitude. */
function gradientMagnitude(px: Uint8ClampedArray, w: number, h: number, c: number): Float32Array {
  const m = magnitude(...sobel(gaussianBlur(channel(px, w, h, c), w, h, 0.7), w, h));
  let mean = 0;
  for (const v of m) mean += v / m.length;
  let sd = 0;
  for (const v of m) sd += (v - mean) ** 2 / m.length;
  sd = Math.sqrt(sd) + 1e-6;
  return m.map((v) => (v - mean) / sd);
}

describe("OpenCV building blocks", () => {
  it("converts RGB to 8-bit Lab as cv2 does", () => {
    const lab = rgbToLab(scene, w, h);
    const want = bytes(fx.lab);
    const got = new Uint8Array(want.length);
    for (let i = 0; i < w * h; i++) got.set([lab.L[i], lab.a[i], lab.b[i]], i * 3);
    // Exhaustively, 99.997% of colors match exactly and the rest by 1.
    expect(diff(got, want, 3).max).toBeLessThanOrEqual(1);
  });

  it("converts 8-bit Lab back to RGB as cv2 does, within 2", () => {
    const want = bytes(fx.lab);
    const lab = { L: new Uint8Array(w * h), a: new Uint8Array(w * h), b: new Uint8Array(w * h) };
    for (let i = 0; i < w * h; i++) {
      lab.L[i] = want[i * 3];
      lab.a[i] = want[i * 3 + 1];
      lab.b[i] = want[i * 3 + 2];
    }
    const d = diff(labToRgb(lab, w, h), rgba(fx.labToRgb));
    expect(d.max).toBeLessThanOrEqual(2);
    expect(d.mean).toBeLessThan(0.1);
  });

  it("median-filters exactly as cv2.medianBlur", () => {
    const a = rgbToLab(scene, w, h).a;
    expect(Array.from(medianBlur(a, w, h, 7))).toEqual(Array.from(bytes(fx.median7)));
  });

  it("shifts a channel as cv2.warpAffine, within rounding", () => {
    const red = channel(scene, w, h, 0);
    for (const [key, want] of Object.entries(fx.shifts) as [string, string][]) {
      const [dx, dy] = key.split(",").map(Number);
      expect(diff(shiftChannel(red, w, h, dx, dy), bytes(want), 1, 1).max).toBeLessThanOrEqual(1);
    }
  });
});

describe("fringe fix", () => {
  it("measures fringe energy as display.fringe_energy", () => {
    expect(fringeEnergy(scene, w, h)).toBeCloseTo(fx.energy, 4);
    expect(fringeEnergy(fringed, F.w, F.h)).toBeCloseTo(F.energy, 4);
  });

  it("estimates the channel shifts as cv2.findTransformECC", () => {
    const green = gradientMagnitude(fringed, F.w, F.h, 1);
    const red = eccTranslation(green, gradientMagnitude(fringed, F.w, F.h, 0), F.w, F.h)!;
    const blue = eccTranslation(green, gradientMagnitude(fringed, F.w, F.h, 2), F.w, F.h)!;
    // Red was moved by (2.5, 1) and blue by (-1.5, 0).
    red.forEach((v, i) => expect(Math.abs(v - F.eccRed[i])).toBeLessThan(0.01));
    blue.forEach((v, i) => expect(Math.abs(v - F.eccBlue[i])).toBeLessThan(0.01));
  });

  it("realigns red and blue onto green", () => {
    const aligned = alignChannels(fringed, F.w, F.h)!;
    expect(aligned).not.toBeNull();
    expect(diff(aligned, rgba(F.aligned)).max).toBeLessThanOrEqual(1);
    expect(fringeEnergy(aligned, F.w, F.h)).toBeLessThan(F.energy * 0.7);
  });

  it("fixes fringes as display.fix_fringes", () => {
    const fixed = fixFringes(fringed, F.w, F.h);
    const d = diff(fixed, rgba(F.fixed));
    expect(d.max).toBeLessThanOrEqual(3);
    expect(d.mean).toBeLessThan(0.1);
    expect(fringeEnergy(fixed, F.w, F.h)).toBeCloseTo(F.fixedEnergy, 2);
    expect(fixed[3]).toBe(255);
    expect(fringed).toEqual(rgba(F.rgb)); // input untouched
  });

  it("leaves aligned channels alone and only smooths chroma", () => {
    expect(fx.cleanAlignedUnchanged).toBe(true);
    const clean = rgba(F.clean);
    expect(alignChannels(clean, F.w, F.h)).toBeNull();
    const d = diff(fixFringes(clean, F.w, F.h), rgba(fx.cleanFixed));
    expect(d.max).toBeLessThanOrEqual(3);
    expect(d.mean).toBeLessThan(0.1);
  });

  it("returns small crops unchanged", () => {
    const px = new Uint8ClampedArray(20 * 30 * 4).fill(90);
    expect(fixFringes(px, 20, 30)).toBe(px);
  });
});

describe("sharpen", () => {
  it.each(["1.0", "2.5"])("sharpens as display.sharpen at scale %s", (scale) => {
    const got = sharpen(scene, w, h, Number(scale));
    const d = diff(got, rgba(fx.sharpen[scale]));
    expect(d.max).toBeLessThanOrEqual(2);
    expect(d.mean).toBeLessThan(0.1);
    // It does change things.
    expect(diff(got, scene).mean).toBeGreaterThan(1);
  });

  it("returns an empty buffer unchanged", () => {
    const px = new Uint8ClampedArray(0);
    expect(sharpen(px, 0, 0)).toBe(px);
  });
});
