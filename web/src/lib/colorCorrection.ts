// Display-only color correction, run in the browser on a crop's pixels.
// A port of measure_color / correct_color in services/display.py (keep the
// two in step). Measured on the crop itself, so a subject that fills its box
// pulls the white balance toward its own color.

const WB_STRENGTH = 0.85;
const WARM = [1.04, 1.0, 0.92]; // RGB gains on top of gray-world
const TOP = 0.92;
const MAX_CONTRAST_GAIN = 3.0;
const SATURATION = 1.15;
const LUMA = [0.299, 0.587, 0.114]; // RGB
/** Pixels sampled when measuring (about 256 x 256). */
const SAMPLE = 256 * 256;

export interface ColorParams {
  k: number;
  gains: [number, number, number]; // RGB
  lo: number;
  scale: number;
  gamma: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const compensateRed = (r: number, g: number, k: number) => r + k * (1 - r) * g;

function percentile(sorted: Float32Array, p: number): number {
  // Linear interpolation, as numpy's default.
  const at = (p / 100) * (sorted.length - 1);
  const i = Math.floor(at);
  const j = Math.min(i + 1, sorted.length - 1);
  return sorted[i] + (sorted[j] - sorted[i]) * (at - i);
}

/** Measure a correction from RGBA pixels (alpha ignored). */
export function measureColor(rgba: Uint8ClampedArray): ColorParams | null {
  const total = rgba.length >> 2;
  if (!total) return null;
  const step = Math.max(1, Math.floor(total / SAMPLE));
  const all: number[] = [];
  const kept: number[] = [];
  for (let p = 0; p < total; p += step) {
    const o = p << 2;
    const r = rgba[o] / 255;
    const g = rgba[o + 1] / 255;
    const b = rgba[o + 2] / 255;
    all.push(r, g, b);
    // Clipped and black pixels don't vote.
    if (Math.max(r, g, b) < 0.98 && (r + g + b) / 3 > 0.02) kept.push(r, g, b);
  }
  const f = Float32Array.from(kept.length / 3 > 100 ? kept : all);
  const n = f.length / 3;

  const mean = [0, 0, 0];
  for (let i = 0; i < f.length; i += 3) for (let c = 0; c < 3; c++) mean[c] += f[i + c];
  const k = Math.max(0, (mean[1] - mean[0]) / n);
  for (let i = 0; i < f.length; i += 3) f[i] = compensateRed(f[i], f[i + 1], k);

  const m = [0, 0, 0];
  for (let i = 0; i < f.length; i += 3) for (let c = 0; c < 3; c++) m[c] += f[i + c] / n;
  const gray = (m[0] + m[1] + m[2]) / 3;
  const gains = m.map((v, c) => clamp((gray / Math.max(v, 1e-4)) ** WB_STRENGTH, 0.5, 3) * WARM[c]) as [
    number,
    number,
    number,
  ];

  const lum = new Float32Array(n);
  for (let i = 0, p = 0; p < n; i += 3, p++) {
    lum[p] = f[i] * gains[0] * LUMA[0] + f[i + 1] * gains[1] * LUMA[1] + f[i + 2] * gains[2] * LUMA[2];
  }
  lum.sort();
  const lo0 = percentile(lum, 0.5);
  const hi = percentile(lum, 99.5);
  const scale = Math.min(TOP / Math.max(hi - lo0, 1e-3), MAX_CONTRAST_GAIN);
  const lo = Math.max(lo0 - (TOP / scale - (hi - lo0)) / 2, 0); // capped: center the window
  const mid = clamp((percentile(lum, 50) - lo) * scale, 0.02, 0.98);
  const gamma = clamp(Math.log(0.45) / Math.log(mid), 0.6, 1.0);
  return { k, gains, lo, scale, gamma };
}

/** Apply a measured correction to RGBA pixels, in place. */
export function correctColor(rgba: Uint8ClampedArray, params: ColorParams): void {
  const { k, gains, lo, scale, gamma } = params;
  const tone = (x: number) => Math.floor(clamp((x - lo) * scale, 0, 1) ** gamma * 255 + 0.5);
  const lutG = new Uint8Array(256);
  const lutB = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    lutG[v] = tone((v / 255) * gains[1]);
    lutB[v] = tone((v / 255) * gains[2]);
  }
  // Red depends on green too: indexed by (r << 8) | g.
  const lutR = new Uint8Array(65536);
  for (let r = 0; r < 256; r++) {
    for (let g = 0; g < 256; g++) lutR[(r << 8) | g] = tone(compensateRed(r / 255, g / 255, k) * gains[0]);
  }

  for (let o = 0; o < rgba.length; o += 4) {
    let r = lutR[(rgba[o] << 8) | rgba[o + 1]];
    let g = lutG[rgba[o + 1]];
    let b = lutB[rgba[o + 2]];
    // Saturation boost, keeping hue and value.
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max > min) {
      const lowest = max - Math.min((max - min) * SATURATION, max);
      const stretch = (max - lowest) / (max - min);
      r = lowest + (r - min) * stretch;
      g = lowest + (g - min) * stretch;
      b = lowest + (b - min) * stretch;
    }
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
  }
}

/** Paint *img*, color-corrected, onto *canvas* at the image's own size. */
export function paintCorrected(img: HTMLImageElement, canvas: HTMLCanvasElement): boolean {
  const { naturalWidth: w, naturalHeight: h } = img;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!w || !h || !ctx) return false;
  canvas.width = w;
  canvas.height = h;
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, w, h);
  const params = measureColor(data.data);
  if (!params) return false;
  correctColor(data.data, params);
  ctx.putImageData(data, 0, 0);
  return true;
}
