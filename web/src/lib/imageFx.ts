// Display-only image effects on RGBA pixels: fringe fix and sharpen.
// A port of fix_fringes / sharpen in services/display.py (keep the two in
// step), with the OpenCV pieces they use (Gaussian blur, Sobel, median,
// 8-bit Lab, bilinear shift, ECC translation). Pure functions on RGBA
// Uint8ClampedArray buffers with no DOM, so they run in a worker too.
//
// Effects never modify their input. They return a new buffer, or the input
// itself when there is nothing to do (too small, empty). Alpha is copied.

export type Border = "reflect101" | "reflect" | "replicate";

// Fringe fix (mbari-ml gui/fringes.py)
export const MIN_SIDE_PX = 24;
export const MAX_SHIFT_PX = 12.0;
export const MAX_SHIFT_FRACTION = 1 / 8;
export const ACCEPT_GAIN = 0.02;
const CHROMA_MEDIAN_PX = 7;
const ECC_ITERATIONS = 60;
const ECC_EPS = 1e-4;

// Sharpen (mbari-ml gui/rect_widget.py)
export const SHARPEN_AMOUNT = 1.5;

// ---------------------------------------------------------------- borders

/** cv::borderInterpolate for the modes used here. */
export function borderIndex(p: number, n: number, border: Border): number {
  if (p >= 0 && p < n) return p;
  if (n === 1) return 0;
  if (border === "replicate") return p < 0 ? 0 : n - 1;
  const delta = border === "reflect101" ? 1 : 0;
  do {
    p = p < 0 ? -p - 1 + delta : n - 1 - (p - n) - delta;
  } while (p < 0 || p >= n);
  return p;
}

/** Source index for each padded position -r .. n-1+r. */
export function padIndex(n: number, r: number, border: Border): Int32Array {
  const t = new Int32Array(n + 2 * r);
  for (let i = 0; i < t.length; i++) t[i] = borderIndex(i - r, n, border);
  return t;
}

// ---------------------------------------------------------------- filters

/**
 * Separable correlation (cv::sepFilter2D): *kx* along rows, then *ky* along
 * columns, reflect-101 border. Kernels have odd length.
 */
export function sepFilter(
  src: ArrayLike<number>,
  w: number,
  h: number,
  kernelX: ArrayLike<number>,
  kernelY: ArrayLike<number>,
): Float32Array {
  const kx = Float64Array.from(kernelX);
  const ky = Float64Array.from(kernelY);
  const rx = kx.length >> 1;
  const ry = ky.length >> 1;
  const nx = kx.length;
  const tmp = new Float32Array(w * h);
  const xi = padIndex(w, rx, "reflect101");
  const row = new Float64Array(w + 2 * rx);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let i = 0; i < row.length; i++) row[i] = src[o + xi[i]];
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = 0; k < nx; k++) s += kx[k] * row[x + k];
      tmp[o + x] = s;
    }
  }
  const out = new Float32Array(w * h);
  const yi = padIndex(h, ry, "reflect101");
  const acc = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    acc.fill(0);
    for (let k = 0; k < ky.length; k++) {
      const c = ky[k];
      if (c === 0) continue;
      const o = yi[y + k] * w;
      for (let x = 0; x < w; x++) acc[x] += c * tmp[o + x];
    }
    out.set(acc, y * w);
  }
  return out;
}

/** cv::getGaussianKernel; ksize 0 picks OpenCV's size for float images. */
export function gaussianKernel(sigma: number, ksize = 0): Float32Array {
  if (ksize <= 0) ksize = Math.round(sigma * 8 + 1) | 1;
  const k = new Float32Array(ksize);
  if (sigma <= 0 && ksize <= 7) {
    const small: Record<number, number[]> = {
      1: [1],
      3: [0.25, 0.5, 0.25],
      5: [0.0625, 0.25, 0.375, 0.25, 0.0625],
      7: [0.03125, 0.109375, 0.21875, 0.28125, 0.21875, 0.109375, 0.03125],
    };
    k.set(small[ksize]);
    return k;
  }
  const s = sigma > 0 ? sigma : ((ksize - 1) * 0.5 - 1) * 0.3 + 0.8;
  const scale = -0.5 / (s * s);
  const t = new Float64Array(ksize);
  let sum = 0;
  for (let i = 0; i < ksize; i++) {
    const x = i - (ksize - 1) * 0.5;
    t[i] = Math.exp(scale * x * x);
    sum += t[i];
  }
  for (let i = 0; i < ksize; i++) k[i] = t[i] / sum;
  return k;
}

/** cv2.GaussianBlur(src, (0, 0), sigma) on a float image. */
export function gaussianBlur(src: ArrayLike<number>, w: number, h: number, sigma: number): Float32Array {
  const k = gaussianKernel(sigma);
  return sepFilter(src, w, h, k, k);
}

/** 3x3 Sobel x and y derivatives (cv2.Sobel, ksize 3, reflect-101). */
export function sobel(src: ArrayLike<number>, w: number, h: number): [Float32Array, Float32Array] {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const xi = padIndex(w, 1, "reflect101");
  for (let y = 0; y < h; y++) {
    const a = borderIndex(y - 1, h, "reflect101") * w;
    const b = y * w;
    const c = borderIndex(y + 1, h, "reflect101") * w;
    for (let x = 0; x < w; x++) {
      const l = xi[x];
      const r = xi[x + 2];
      gx[b + x] = src[a + r] - src[a + l] + 2 * (src[b + r] - src[b + l]) + src[c + r] - src[c + l];
      gy[b + x] = src[c + l] + 2 * src[c + x] + src[c + r] - (src[a + l] + 2 * src[a + x] + src[a + r]);
    }
  }
  return [gx, gy];
}

/** cv2.magnitude. */
export function magnitude(gx: Float32Array, gy: Float32Array): Float32Array {
  const m = new Float32Array(gx.length);
  for (let i = 0; i < m.length; i++) m[i] = Math.sqrt(gx[i] * gx[i] + gy[i] * gy[i]);
  return m;
}

/** cv2.medianBlur on one 8-bit channel (replicate border), sliding histogram. */
export function medianBlur(src: Uint8Array, w: number, h: number, ksize: number): Uint8Array {
  const r = ksize >> 1;
  const t = (ksize * ksize) >> 1; // rank of the median
  const xi = padIndex(w, r, "replicate");
  const yi = padIndex(h, r, "replicate");
  const out = new Uint8Array(w * h);
  const hist = new Int32Array(256);
  const rows = new Int32Array(ksize);
  for (let y = 0; y < h; y++) {
    hist.fill(0);
    for (let k = 0; k < ksize; k++) rows[k] = yi[y + k] * w;
    for (let k = 0; k < ksize; k++) for (let i = 0; i < ksize; i++) hist[src[rows[k] + xi[i]]]++;
    // med is the median; lt counts window values below it.
    let med = 0;
    let lt = 0;
    while (lt + hist[med] <= t) lt += hist[med++];
    out[y * w] = med;
    for (let x = 1; x < w; x++) {
      const gone = xi[x - 1];
      const come = xi[x + 2 * r];
      for (let k = 0; k < ksize; k++) {
        let v = src[rows[k] + gone];
        hist[v]--;
        if (v < med) lt--;
        v = src[rows[k] + come];
        hist[v]++;
        if (v < med) lt++;
      }
      while (lt > t) lt -= hist[--med];
      while (lt + hist[med] <= t) lt += hist[med++];
      out[y * w + x] = med;
    }
  }
  return out;
}

/** In-place selection: a[k] becomes the k-th smallest (std::nth_element). */
function select(a: Float32Array, k: number): number {
  let lo = 0;
  let hi = a.length - 1;
  while (hi > lo) {
    const mid = (lo + hi) >> 1;
    // Median of three as the pivot.
    if (a[mid] < a[lo]) swap(a, mid, lo);
    if (a[hi] < a[lo]) swap(a, hi, lo);
    if (a[hi] < a[mid]) swap(a, hi, mid);
    const pivot = a[mid];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) swap(a, i++, j--);
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return a[k];
}

function swap(a: Float32Array, i: number, j: number): void {
  const t = a[i];
  a[i] = a[j];
  a[j] = t;
}

/** numpy.percentile (linear). Reorders *values*; pass a copy to keep them. */
export function percentile(values: Float32Array, p: number): number {
  const n = values.length;
  if (!n) return NaN;
  const at = (p / 100) * (n - 1);
  const i = Math.floor(at);
  const lo = select(values, i);
  if (i + 1 >= n || at === i) return lo;
  let hi = Infinity;
  for (let k = i + 1; k < n; k++) if (values[k] < hi) hi = values[k];
  return lo + (hi - lo) * (at - i);
}

// ---------------------------------------------------------------- color

const LAB_SHIFT = 12;
const GAMMA_SHIFT = 3;
const LAB_SHIFT2 = LAB_SHIFT + GAMMA_SHIFT;
const LAB_CBRT_TAB_SIZE_B = 256 * 3 * (1 << GAMMA_SHIFT) / 2;
const SRGB2XYZ = [0.412453, 0.35758, 0.180423, 0.212671, 0.71516, 0.072169, 0.019334, 0.119193, 0.950227];
const XYZ2SRGB = [3.240479, -1.53715, -0.498535, -0.969256, 1.875991, 0.041556, 0.055648, -0.204043, 1.057311];
const D65 = [0.950456, 1.0, 1.088754];

const toLinear = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

interface LabTables {
  gamma: Uint16Array; // sRGB byte -> linear, scaled by 255 * 8
  cbrt: Uint16Array; // Lab f(t), scaled by 2^15
  coeffs: Int32Array; // RGB -> XYZ / white, scaled by 2^12
  yOfL: Float64Array; // L byte -> Y
  fyOfL: Float64Array; // L byte -> f(Y)
  toByte: Float64Array; // linear thresholds for each sRGB byte
  guess: Uint8Array; // byte at the start of each of GUESS_STEPS linear bins
}

const GUESS_STEPS = 4096;

let tables: LabTables | null = null;

function labTables(): LabTables {
  if (tables) return tables;
  const gamma = new Uint16Array(256);
  for (let i = 0; i < 256; i++) gamma[i] = Math.round(255 * (1 << GAMMA_SHIFT) * toLinear(i / 255));
  const cbrt = new Uint16Array(LAB_CBRT_TAB_SIZE_B);
  const thresh = 216 / 24389;
  for (let i = 0; i < cbrt.length; i++) {
    const x = i / (255 * (1 << GAMMA_SHIFT));
    cbrt[i] = Math.round((1 << LAB_SHIFT2) * (x < thresh ? x * (841 / 108) + 16 / 116 : Math.cbrt(x)));
  }
  const coeffs = new Int32Array(9);
  for (let i = 0; i < 9; i++) coeffs[i] = Math.round(((1 << LAB_SHIFT) * SRGB2XYZ[i]) / D65[Math.floor(i / 3)]);
  const yOfL = new Float64Array(256);
  const fyOfL = new Float64Array(256);
  for (let v = 0; v < 256; v++) {
    const l = (v * 100) / 255;
    if (l <= 903.3 * 0.008856) {
      yOfL[v] = l / 903.3;
      fyOfL[v] = 7.787 * yOfL[v] + 16 / 116;
    } else {
      fyOfL[v] = (l + 16) / 116;
      yOfL[v] = fyOfL[v] ** 3;
    }
  }
  // Byte k is the result when the linear value is in [toByte[k-1], toByte[k]).
  const toByte = new Float64Array(256);
  for (let k = 0; k < 255; k++) toByte[k] = toLinear((k + 0.5) / 255);
  toByte[255] = Infinity;
  const guess = new Uint8Array(GUESS_STEPS);
  for (let i = 0, k = 0; i < GUESS_STEPS; i++) {
    while (i / GUESS_STEPS >= toByte[k]) k++;
    guess[i] = k;
  }
  tables = { gamma, cbrt, coeffs, yOfL, fyOfL, toByte, guess };
  return tables;
}

export interface Lab {
  L: Uint8Array;
  a: Uint8Array;
  b: Uint8Array;
}

/** cv2.COLOR_RGB2LAB for 8-bit pixels (OpenCV's fixed-point path). */
export function rgbToLab(rgba: ArrayLike<number>, w: number, h: number): Lab {
  const { gamma, cbrt, coeffs: c } = labTables();
  const n = w * h;
  const L = new Uint8Array(n);
  const a = new Uint8Array(n);
  const b = new Uint8Array(n);
  const half = 1 << (LAB_SHIFT - 1);
  const half2 = 1 << (LAB_SHIFT2 - 1);
  const lScale = Math.floor((116 * 255 + 50) / 100);
  const lShift = -Math.floor((16 * 255 * (1 << LAB_SHIFT2) + 50) / 100);
  const ab = 128 * (1 << LAB_SHIFT2);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const R = gamma[rgba[o]];
    const G = gamma[rgba[o + 1]];
    const B = gamma[rgba[o + 2]];
    const fX = cbrt[(R * c[0] + G * c[1] + B * c[2] + half) >> LAB_SHIFT];
    const fY = cbrt[(R * c[3] + G * c[4] + B * c[5] + half) >> LAB_SHIFT];
    const fZ = cbrt[(R * c[6] + G * c[7] + B * c[8] + half) >> LAB_SHIFT];
    L[i] = clampByte((lScale * fY + lShift + half2) >> LAB_SHIFT2);
    a[i] = clampByte((500 * (fX - fY) + ab + half2) >> LAB_SHIFT2);
    b[i] = clampByte((200 * (fY - fZ) + ab + half2) >> LAB_SHIFT2);
  }
  return { L, a, b };
}

const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Byte for a linear-light value, i.e. round(255 * sRGB(clip(x, 0, 1))). */
function linearToByte(x: number, t: Float64Array, guess: Uint8Array): number {
  if (!(x > 0)) return 0;
  if (x >= 1) return 255;
  let k = guess[Math.floor(x * GUESS_STEPS)];
  while (x >= t[k]) k++;
  return k;
}

/**
 * cv2.COLOR_LAB2RGB for 8-bit Lab, as RGBA. Alpha comes from *alpha* (an
 * RGBA buffer of the same size) or is 255.
 */
export function labToRgb(lab: Lab, w: number, h: number, alpha?: ArrayLike<number>): Uint8ClampedArray {
  const { yOfL, fyOfL, toByte, guess } = labTables();
  const n = w * h;
  const out = new Uint8ClampedArray(n * 4);
  const m = XYZ2SRGB;
  const fThresh = 7.787 * 0.008856 + 16 / 116;
  const inv = (f: number) => (f <= fThresh ? (f - 16 / 116) / 7.787 : f * f * f);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const Lv = lab.L[i];
    const y = yOfL[Lv];
    const fy = fyOfL[Lv];
    const x = inv((lab.a[i] - 128) / 500 + fy) * D65[0];
    const z = inv(fy - (lab.b[i] - 128) / 200) * D65[2];
    out[o] = linearToByte(m[0] * x + m[1] * y + m[2] * z, toByte, guess);
    out[o + 1] = linearToByte(m[3] * x + m[4] * y + m[5] * z, toByte, guess);
    out[o + 2] = linearToByte(m[6] * x + m[7] * y + m[8] * z, toByte, guess);
    out[o + 3] = alpha ? alpha[o + 3] : 255;
  }
  return out;
}

/** One channel (0 R, 1 G, 2 B) of RGBA pixels. */
export function channel(rgba: ArrayLike<number>, w: number, h: number, c: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let i = 0, o = c; i < out.length; i++, o += 4) out[i] = rgba[o];
  return out;
}

// ---------------------------------------------------------------- shifts

/**
 * dst(x, y) = src(x + dx, y + dy), bilinear with reflect border, for one
 * 8-bit channel (cv2.warpAffine by a translation, BORDER_REFLECT).
 */
export function shiftChannel(src: Uint8Array, w: number, h: number, dx: number, dy: number): Uint8Array {
  const ix = Math.floor(dx);
  const iy = Math.floor(dy);
  const ax = dx - ix;
  const ay = dy - iy;
  const xi = new Int32Array(w + 1);
  for (let x = 0; x <= w; x++) xi[x] = borderIndex(x + ix, w, "reflect");
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const r0 = borderIndex(y + iy, h, "reflect") * w;
    const r1 = borderIndex(y + iy + 1, h, "reflect") * w;
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const c0 = xi[x];
      const c1 = xi[x + 1];
      const top = src[r0 + c0] + (src[r0 + c1] - src[r0 + c0]) * ax;
      const bottom = src[r1 + c0] + (src[r1 + c1] - src[r1 + c0]) * ax;
      out[o + x] = Math.round(top + (bottom - top) * ay);
    }
  }
  return out;
}

/** Bilinear translation of a float image with a zero border (ECC's warp). */
function shiftZero(src: Float32Array, w: number, h: number, dx: number, dy: number, out: Float32Array): void {
  const ix = Math.floor(dx);
  const iy = Math.floor(dy);
  const ax = dx - ix;
  const ay = dy - iy;
  const w00 = (1 - ax) * (1 - ay);
  const w01 = ax * (1 - ay);
  const w10 = (1 - ax) * ay;
  const w11 = ax * ay;
  // Columns whose two source pixels are both inside the image.
  const xa = Math.max(0, -ix);
  const xb = Math.max(xa, Math.min(w, w - 1 - ix));
  for (let y = 0; y < h; y++) {
    const y0 = y + iy;
    const r0 = y0 >= 0 && y0 < h ? y0 * w : -1;
    const r1 = y0 + 1 >= 0 && y0 + 1 < h ? (y0 + 1) * w : -1;
    const o = y * w;
    let skip = w; // first column already done by the fast path
    if (r0 >= 0 && r1 >= 0) {
      for (let x = xa, p = r0 + xa + ix, q = r1 + xa + ix; x < xb; x++, p++, q++) {
        out[o + x] = src[p] * w00 + src[p + 1] * w01 + src[q] * w10 + src[q + 1] * w11;
      }
      skip = xa;
    }
    for (let x = 0; x < w; x++) {
      if (x === skip) x = xb;
      if (x >= w) break;
      const c0 = x + ix;
      const in0 = c0 >= 0 && c0 < w;
      const in1 = c0 + 1 >= 0 && c0 + 1 < w;
      let top = 0;
      let bottom = 0;
      if (r0 >= 0) top = (in0 ? src[r0 + c0] * (1 - ax) : 0) + (in1 ? src[r0 + c0 + 1] * ax : 0);
      if (r1 >= 0) bottom = (in0 ? src[r1 + c0] * (1 - ax) : 0) + (in1 ? src[r1 + c0 + 1] * ax : 0);
      out[o + x] = top * (1 - ay) + bottom * ay;
    }
  }
}

/**
 * Translation (dx, dy) with input(x + dx, y + dy) ~ template(x, y), by
 * enhanced correlation coefficient maximization: a port of
 * cv2.findTransformECC(..., MOTION_TRANSLATION, (EPS | COUNT, 60, 1e-4),
 * None, 3). Null where OpenCV raises (no convergence, flat image).
 */
export function eccTranslation(
  template: Float32Array,
  input: Float32Array,
  w: number,
  h: number,
  maxIterations = ECC_ITERATIONS,
  eps = ECC_EPS,
): [number, number] | null {
  const g3 = gaussianKernel(0, 3);
  const T = sepFilter(template, w, h, g3, g3);
  const I = sepFilter(input, w, h, g3, g3);
  const d = [-0.5, 0, 0.5];
  const gx = sepFilter(I, w, h, d, [1]);
  const gy = sepFilter(I, w, h, [1], d);
  const n = w * h;
  const iw = new Float32Array(n);
  const gxw = new Float32Array(n);
  const gyw = new Float32Array(n);
  let px = 0;
  let py = 0;
  let rho = -1;
  let last = -eps;
  for (let it = 1; it <= maxIterations && Math.abs(rho - last) >= eps; it++) {
    shiftZero(I, w, h, px, py, iw);
    shiftZero(gx, w, h, px, py, gxw);
    shiftZero(gy, w, h, px, py, gyw);
    // The mask is where the nearest source pixel is inside the image.
    const x0 = Math.max(0, -Math.round(px));
    const x1 = Math.min(w, w - Math.round(px));
    const y0 = Math.max(0, -Math.round(py));
    const y1 = Math.min(h, h - Math.round(py));
    const count = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    let si = 0;
    let sii = 0;
    let st = 0;
    let stt = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0, o = y * w + x0; x < x1; x++, o++) {
        si += iw[o];
        sii += iw[o] * iw[o];
        st += T[o];
        stt += T[o] * T[o];
      }
    }
    const iMean = si / count;
    const tMean = st / count;
    const iNorm = Math.sqrt(count * Math.max(0, sii / count - iMean * iMean));
    const tNorm = Math.sqrt(count * Math.max(0, stt / count - tMean * tMean));
    // Jacobian sums. Outside the mask the warped image is not zero-meaned
    // and the template counts as zero, as in OpenCV.
    let h00 = 0;
    let h01 = 0;
    let h11 = 0;
    let ip0 = 0;
    let ip1 = 0;
    let tp0 = 0;
    let tp1 = 0;
    let corr = 0;
    for (let y = 0; y < h; y++) {
      const inY = y >= y0 && y < y1;
      for (let x = 0, o = y * w; x < w; x++, o++) {
        const a = gxw[o];
        const b = gyw[o];
        h00 += a * a;
        h01 += a * b;
        h11 += b * b;
        if (inY && x >= x0 && x < x1) {
          const v = iw[o] - iMean;
          const t = T[o] - tMean;
          ip0 += a * v;
          ip1 += b * v;
          tp0 += a * t;
          tp1 += b * t;
          corr += t * v;
        } else {
          ip0 += a * iw[o];
          ip1 += b * iw[o];
        }
      }
    }
    // Inverse Hessian; OpenCV's LU inverse is zero when singular.
    const det = h00 * h11 - h01 * h01;
    const k = det !== 0 ? 1 / det : 0;
    const i00 = h11 * k;
    const i01 = -h01 * k;
    const i11 = h00 * k;
    last = rho;
    rho = corr / (iNorm * tNorm);
    if (Number.isNaN(rho)) return null;
    const q0 = i00 * ip0 + i01 * ip1;
    const q1 = i01 * ip0 + i11 * ip1;
    const lambdaN = iNorm * iNorm - (ip0 * q0 + ip1 * q1);
    const lambdaD = corr - (tp0 * q0 + tp1 * q1);
    if (lambdaD <= 0) return null;
    const lambda = lambdaN / lambdaD;
    // J^T (lambda * template - image), then the step.
    const e0 = lambda * tp0 - ip0;
    const e1 = lambda * tp1 - ip1;
    px = Math.fround(px + i00 * e0 + i01 * e1);
    py = Math.fround(py + i01 * e0 + i11 * e1);
  }
  return [px, py];
}

// ---------------------------------------------------------------- fringes

type Gradients = [Float32Array, Float32Array];

/** display._gradients: Sobel of a lightly blurred channel. */
function gradients(chan: ArrayLike<number>, w: number, h: number): Gradients {
  return sobel(gaussianBlur(chan, w, h, 0.7), w, h);
}

/** Gradient magnitude, standardized to zero mean and unit spread. */
function standardizedMagnitude([gx, gy]: Gradients): Float32Array {
  const m = magnitude(gx, gy);
  let s = 0;
  for (let i = 0; i < m.length; i++) s += m[i];
  const mean = s / m.length;
  let v = 0;
  for (let i = 0; i < m.length; i++) v += (m[i] - mean) ** 2;
  const spread = Math.sqrt(v / m.length) + 1e-6;
  for (let i = 0; i < m.length; i++) m[i] = (m[i] - mean) / spread;
  return m;
}

/** fringe_energy from per-channel gradients [R, G, B]. */
function energyOf(grads: Gradients[], w: number, h: number, border: number): number {
  const x0 = border;
  const x1 = w - border;
  const y0 = border;
  const y1 = h - border;
  const count = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (!count) return NaN;
  const spread = grads.map(([gx, gy]) => {
    let s = 0;
    let ss = 0;
    for (let y = y0; y < y1; y++) {
      for (let o = y * w + x0, e = y * w + x1; o < e; o++) {
        const m = Math.sqrt(gx[o] * gx[o] + gy[o] * gy[o]);
        s += m;
        ss += m * m;
      }
    }
    const mean = s / count;
    return Math.sqrt(Math.max(0, ss / count - mean * mean)) + 1e-6;
  });
  const [[rx, ry], [gx, gy], [bx, by]] = grads;
  const [sr, sg, sb] = spread;
  let red = 0;
  let blue = 0;
  for (let y = y0; y < y1; y++) {
    for (let o = y * w + x0, e = y * w + x1; o < e; o++) {
      const gxn = gx[o] / sg;
      const gyn = gy[o] / sg;
      const ex = rx[o] / sr - gxn;
      const ey = ry[o] / sr - gyn;
      const fx = bx[o] / sb - gxn;
      const fy = by[o] / sb - gyn;
      red += Math.sqrt(ex * ex + ey * ey);
      blue += Math.sqrt(fx * fx + fy * fy);
    }
  }
  return (red + blue) / count;
}

/** How much red's and blue's edges disagree with green's (fringe_energy). */
export function fringeEnergy(rgba: ArrayLike<number>, w: number, h: number, border = 8): number {
  const grads = [0, 1, 2].map((c) => gradients(channel(rgba, w, h, c), w, h));
  return energyOf(grads, w, h, border);
}

/**
 * display._aligned: red and blue shifted onto green, or null when that is
 * not kept (no estimate, too far, or fringes not reduced by ACCEPT_GAIN).
 */
export function alignChannels(rgba: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray | null {
  const limit = Math.min(MAX_SHIFT_PX, MAX_SHIFT_FRACTION * Math.min(w, h));
  const chans = [0, 1, 2].map((c) => channel(rgba, w, h, c));
  const grads = chans.map((c) => gradients(c, w, h));
  const green = standardizedMagnitude(grads[1]);
  const after = grads.slice();
  const shifted: (Uint8Array | null)[] = [null, null, null];
  for (const c of [2, 0]) {
    const shift = eccTranslation(green, standardizedMagnitude(grads[c]), w, h);
    if (!shift || Math.hypot(shift[0], shift[1]) > limit) continue;
    shifted[c] = shiftChannel(chans[c], w, h, shift[0], shift[1]);
    after[c] = gradients(shifted[c]!, w, h);
  }
  if (!shifted[0] && !shifted[2]) return null;
  if (energyOf(after, w, h, 8) > energyOf(grads, w, h, 8) * (1 - ACCEPT_GAIN)) return null;
  const out = Uint8ClampedArray.from(rgba);
  for (const c of [0, 2]) {
    const s = shifted[c];
    if (s) for (let i = 0, o = c; i < s.length; i++, o += 4) out[o] = s[i];
  }
  return out;
}

/** display._edge_chroma_median: median-smoothed color along edges. */
function edgeChromaMedian(rgba: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const lab = rgbToLab(rgba, w, h);
  const n = w * h;
  const m = magnitude(...gradients(lab.L, w, h));
  const p90 = percentile(Float32Array.from(m), 90) + 1e-6;
  for (let i = 0; i < n; i++) m[i] = Math.min(1, Math.max(0, m[i] / p90));
  const weight = gaussianBlur(m, w, h, 2);
  const medA = medianBlur(lab.a, w, h, CHROMA_MEDIAN_PX);
  const medB = medianBlur(lab.b, w, h, CHROMA_MEDIAN_PX);
  const a = new Uint8Array(n);
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const k = weight[i];
    // clip then truncate, as numpy's astype(uint8)
    a[i] = Math.min(255, Math.max(0, lab.a[i] * (1 - k) + medA[i] * k + 0.5));
    b[i] = Math.min(255, Math.max(0, lab.b[i] * (1 - k) + medB[i] * k + 0.5));
  }
  return labToRgb({ L: lab.L, a, b }, w, h, rgba);
}

/**
 * Color fringes reduced (display.fix_fringes): red and blue realigned onto
 * green when that helps, then chroma median-smoothed along edges. Returns
 * *rgba* itself when either side is under MIN_SIDE_PX.
 */
export function fixFringes(rgba: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  if (Math.min(w, h) < MIN_SIDE_PX) return rgba;
  return edgeChromaMedian(alignChannels(rgba, w, h) ?? rgba, w, h);
}

// ---------------------------------------------------------------- sharpen

/**
 * Adaptive unsharp mask on Lab lightness (display.sharpen). *scale* is how
 * much the pixels are enlarged for display; pass the buffer at its shown
 * size. Returns *rgba* itself when empty.
 */
export function sharpen(rgba: Uint8ClampedArray, w: number, h: number, scale = 1): Uint8ClampedArray {
  const n = w * h;
  if (!n) return rgba;
  const lab = rgbToLab(rgba, w, h);
  const sigma = Math.max(1, 0.8 * scale);
  const k = gaussianKernel(sigma);
  const blurred = sepFilter(lab.L, w, h, k, k);
  const detail = new Float32Array(n);
  for (let i = 0; i < n; i++) detail[i] = lab.L[i] - blurred[i];

  // Noise from the median absolute deviation of every third pixel.
  const sw = Math.ceil(w / 3);
  const sh = Math.ceil(h / 3);
  const sample = new Float32Array(sw * sh);
  for (let y = 0, i = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) sample[i++] = detail[y * w + x];
  const med = percentile(sample, 50);
  for (let i = 0; i < sample.length; i++) sample[i] = Math.abs(sample[i] - med);
  const noise = 1.4826 * percentile(sample, 50) + 1e-3;

  for (let i = 0; i < n; i++) blurred[i] = Math.abs(detail[i]);
  const strength = sepFilter(blurred, w, h, k, k);
  const L = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const weight = Math.min(1, Math.max(0, (strength[i] - 1.5 * noise) / (2 * noise)));
    L[i] = Math.min(255, Math.max(0, lab.L[i] + SHARPEN_AMOUNT * weight * detail[i] + 0.5));
  }
  return labToRgb({ L, a: lab.a, b: lab.b }, w, h, rgba);
}
