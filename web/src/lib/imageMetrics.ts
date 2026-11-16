// Measurements of a box's crop for sorting: sharpness, brightness, hue.
// A port of measure() in services/image_metrics.py (keep the two in step),
// which follows the Qt app's sort methods. Pure functions on RGBA pixels.

import { borderIndex, padIndex, sepFilter, sobel } from "@/lib/imageFx";

export const METRICS = [
  "sharpness",
  "sharpness_log",
  "sharpness_sobel",
  "sharpness_canny",
  "sharpness_fft",
  "intensity_mean",
  "intensity_var",
  "hue_mean",
  "hue_var",
  "hue_center",
] as const;

export type Metric = (typeof METRICS)[number];
export type Metrics = Record<Metric, number>;

/** Population variance (numpy var), two-pass. */
function variance(a: ArrayLike<number>): number {
  const n = a.length;
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i];
  const mean = s / n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (a[i] - mean) ** 2;
  return v / n;
}

function mean(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}

/** cv2.COLOR_RGB2GRAY for 8-bit pixels (fixed point, exact). */
export function grayOf(rgba: ArrayLike<number>, n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    out[i] = (rgba[o] * 9798 + rgba[o + 1] * 19235 + rgba[o + 2] * 3735 + 16384) >> 15;
  }
  return out;
}

let hueDiv: Int32Array | null = null;

/** Hue of cv2.COLOR_RGB2HSV for 8-bit pixels, 0..180 (fixed point, exact). */
export function hueOf(rgba: ArrayLike<number>, n: number): Uint8Array {
  if (!hueDiv) {
    hueDiv = new Int32Array(256);
    for (let i = 1; i < 256; i++) hueDiv[i] = Math.round((180 << 12) / (6 * i));
  }
  const div = hueDiv;
  const out = new Uint8Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const v = Math.max(r, g, b);
    const diff = v - Math.min(r, g, b);
    let h = v === r ? g - b : v === g ? b - r + 2 * diff : r - g + 4 * diff;
    h = (h * div[diff] + (1 << 11)) >> 12;
    out[i] = h < 0 ? h + 180 : h;
  }
  return out;
}

/** cv2.Laplacian (ksize 1), reflect-101 border. */
function laplacian(src: Uint8Array, w: number, h: number): Float64Array {
  const out = new Float64Array(w * h);
  const xi = padIndex(w, 1, "reflect101");
  for (let y = 0; y < h; y++) {
    const a = borderIndex(y - 1, h, "reflect101") * w;
    const b = y * w;
    const c = borderIndex(y + 1, h, "reflect101") * w;
    for (let x = 0; x < w; x++) {
      out[b + x] = src[a + x] + src[c + x] + src[b + xi[x]] + src[b + xi[x + 2]] - 4 * src[b + x];
    }
  }
  return out;
}

/** cv2.GaussianBlur(gray, (5, 5), 0) on 8 bits: kernel (1 4 6 4 1) / 16, rounded. */
function blur5(gray: Uint8Array, w: number, h: number): Uint8Array {
  const k = [1, 4, 6, 4, 1];
  const sum = sepFilter(gray, w, h, k, k); // exact integers
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = (sum[i] + 128) >> 8;
  return out;
}

/** cv2.Canny(gray, low, high) with a 3x3 aperture and the L1 norm; 1 marks an edge. */
export function canny(gray: Uint8Array, w: number, h: number, low: number, high: number): Uint8Array {
  // 16-bit Sobel, replicate border; magnitude |dx| + |dy|, zero outside.
  const dx = new Int32Array(w * h);
  const dy = new Int32Array(w * h);
  const mag = new Int32Array((w + 2) * (h + 2));
  const mw = w + 2;
  for (let y = 0; y < h; y++) {
    const r0 = borderIndex(y - 1, h, "replicate") * w;
    const r1 = y * w;
    const r2 = borderIndex(y + 1, h, "replicate") * w;
    for (let x = 0; x < w; x++) {
      const c0 = borderIndex(x - 1, w, "replicate");
      const c2 = borderIndex(x + 1, w, "replicate");
      const gx =
        gray[r0 + c2] - gray[r0 + c0] + 2 * (gray[r1 + c2] - gray[r1 + c0]) + gray[r2 + c2] - gray[r2 + c0];
      const gy =
        gray[r2 + c0] - gray[r0 + c0] + 2 * (gray[r2 + x] - gray[r0 + x]) + gray[r2 + c2] - gray[r0 + c2];
      dx[r1 + x] = gx;
      dy[r1 + x] = gy;
      mag[(y + 1) * mw + x + 1] = Math.abs(gx) + Math.abs(gy);
    }
  }
  const lo = Math.floor(Math.min(low, high));
  const hi = Math.floor(Math.max(low, high));
  const TG22 = Math.round(0.4142135623730950488 * (1 << 15));
  // 0 not an edge, 1 weak candidate, 2 edge.
  const map = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const j = (y + 1) * mw + x + 1;
      const m = mag[j];
      if (m <= lo) continue;
      const xs = dx[y * w + x];
      const ys = dy[y * w + x];
      const ax = Math.abs(xs);
      const ay = Math.abs(ys) * (1 << 15);
      const tg22x = ax * TG22;
      let keep: boolean;
      if (ay < tg22x) {
        keep = m > mag[j - 1] && m >= mag[j + 1];
      } else if (ay > tg22x + ax * (1 << 16)) {
        keep = m > mag[j - mw] && m >= mag[j + mw];
      } else {
        const s = (xs ^ ys) < 0 ? -1 : 1;
        keep = m > mag[j - mw - s] && m > mag[j + mw + s];
      }
      if (!keep) continue;
      if (m > hi) {
        map[y * w + x] = 2;
        stack.push(y * w + x);
      } else {
        map[y * w + x] = 1;
      }
    }
  }
  // Hysteresis: weak candidates 8-connected to an edge become edges.
  while (stack.length) {
    const p = stack.pop()!;
    const px = p % w;
    const py = (p - px) / w;
    for (let ny = Math.max(0, py - 1); ny <= Math.min(h - 1, py + 1); ny++) {
      for (let nx = Math.max(0, px - 1); nx <= Math.min(w - 1, px + 1); nx++) {
        const q = ny * w + nx;
        if (map[q] === 1) {
          map[q] = 2;
          stack.push(q);
        }
      }
    }
  }
  for (let i = 0; i < map.length; i++) map[i] = map[i] === 2 ? 1 : 0;
  return map;
}

// ---------------------------------------------------------------- FFT

const twiddles = new Map<number, [Float64Array, Float64Array]>();

/** cos and sin of -2 pi k / n for k < n / 2, cached per size. */
function twiddle(n: number): [Float64Array, Float64Array] {
  let t = twiddles.get(n);
  if (!t) {
    t = [new Float64Array(n >> 1), new Float64Array(n >> 1)];
    for (let k = 0; k < n >> 1; k++) {
      t[0][k] = Math.cos((-2 * Math.PI * k) / n);
      t[1][k] = Math.sin((-2 * Math.PI * k) / n);
    }
    twiddles.set(n, t);
  }
  return t;
}

/** In-place radix-2 FFT; n is a power of two. */
function fft2(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  const [cos, sin] = twiddle(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let k = 0; k < half; k++) {
      const wr = cos[k * step];
      const wi = sin[k * step];
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const xr = re[j] * wr - im[j] * wi;
        const xi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - xr;
        im[j] = im[i] - xi;
        re[i] += xr;
        im[i] += xi;
      }
    }
  }
}

/** A DFT of any length n: radix-2 when n is a power of two, else Bluestein. */
function dft(n: number): (re: Float64Array, im: Float64Array) => void {
  if ((n & (n - 1)) === 0) return fft2;
  let m = 1;
  while (m < 2 * n - 1) m <<= 1;
  const cr = new Float64Array(n);
  const ci = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const a = (Math.PI * ((k * k) % (2 * n))) / n;
    cr[k] = Math.cos(a);
    ci[k] = -Math.sin(a);
  }
  const br = new Float64Array(m);
  const bi = new Float64Array(m);
  for (let k = 0; k < n; k++) {
    br[k] = cr[k];
    bi[k] = -ci[k];
    if (k) {
      br[m - k] = cr[k];
      bi[m - k] = -ci[k];
    }
  }
  fft2(br, bi);
  const ar = new Float64Array(m);
  const ai = new Float64Array(m);
  return (re, im) => {
    ar.fill(0);
    ai.fill(0);
    for (let k = 0; k < n; k++) {
      ar[k] = re[k] * cr[k] - im[k] * ci[k];
      ai[k] = re[k] * ci[k] + im[k] * cr[k];
    }
    fft2(ar, ai);
    // Multiply by B, then inverse FFT via conjugation.
    for (let k = 0; k < m; k++) {
      const r = ar[k] * br[k] - ai[k] * bi[k];
      const i = ar[k] * bi[k] + ai[k] * br[k];
      ar[k] = r;
      ai[k] = -i;
    }
    fft2(ar, ai);
    for (let k = 0; k < n; k++) {
      const r = ar[k] / m;
      const i = -ai[k] / m;
      re[k] = r * cr[k] - i * ci[k];
      im[k] = r * ci[k] + i * cr[k];
    }
  };
}

/** Variance of 20 ln(|FFT2(gray)| + 1e-10), as sharpness_fft. */
function spectrumVariance(gray: Uint8Array, w: number, h: number): number {
  const re = new Float64Array(w * h);
  const im = new Float64Array(w * h);
  const rowDft = dft(w);
  const rr = new Float64Array(w);
  const ri = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) rr[x] = gray[y * w + x];
    ri.fill(0);
    rowDft(rr, ri);
    re.set(rr, y * w);
    im.set(ri, y * w);
  }
  const colDft = dft(h);
  const cr = new Float64Array(h);
  const ci = new Float64Array(h);
  const logs = new Float64Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      cr[y] = re[y * w + x];
      ci[y] = im[y * w + x];
    }
    colDft(cr, ci);
    for (let y = 0; y < h; y++) logs[y * w + x] = 20 * Math.log(Math.hypot(cr[y], ci[y]) + 1e-10);
  }
  return variance(logs);
}

// ---------------------------------------------------------------- measure

/** Every metric for an RGBA crop (alpha ignored), as image_metrics.measure. */
export function measure(rgba: ArrayLike<number>, w: number, h: number): Metrics {
  const n = w * h;
  const gray = grayOf(rgba, n);
  const hue = hueOf(rgba, n);

  const cy0 = Math.floor(h / 3);
  const cy1 = Math.max(Math.floor((h * 2) / 3), cy0 + 1);
  const cx0 = Math.floor(w / 3);
  const cx1 = Math.max(Math.floor((w * 2) / 3), cx0 + 1);
  let centerSum = 0;
  let centerCount = 0;
  for (let y = cy0; y < Math.min(cy1, h); y++) {
    for (let x = cx0; x < Math.min(cx1, w); x++) {
      centerSum += hue[y * w + x];
      centerCount++;
    }
  }

  const [gx, gy] = sobel(gray, w, h);
  const energy = new Float64Array(n);
  for (let i = 0; i < n; i++) energy[i] = gx[i] * gx[i] + gy[i] * gy[i];

  // Color statistics over R, G and B together.
  let s = 0;
  for (let o = 0; o < n * 4; o += 4) s += rgba[o] + rgba[o + 1] + rgba[o + 2];
  const intensityMean = s / (3 * n);
  let v = 0;
  for (let o = 0; o < n * 4; o += 4) {
    v += (rgba[o] - intensityMean) ** 2 + (rgba[o + 1] - intensityMean) ** 2 + (rgba[o + 2] - intensityMean) ** 2;
  }

  return {
    sharpness: variance(laplacian(gray, w, h)),
    sharpness_log: variance(laplacian(blur5(gray, w, h), w, h)),
    sharpness_sobel: variance(energy),
    sharpness_canny: 255 * 255 * variance(canny(gray, w, h, 100, 200)),
    sharpness_fft: spectrumVariance(gray, w, h),
    intensity_mean: intensityMean,
    intensity_var: v / (3 * n),
    hue_mean: mean(hue),
    hue_var: variance(hue),
    hue_center: centerSum / centerCount,
  };
}
