"""Display-only image enhancement: color correction, fringe fix, sharpen.

Ported from mbari-ml's review GUI (mbari-org/mbari-ml, MIT license,
copyright MBARI; ``gui/colour.py``, ``gui/fringes.py`` and the sharpen in
``gui/rect_widget.py``), where the measurements behind every constant are
written up. Nothing here touches stored data: labels, boxes and embeddings
always use the original pixels.

- Color correction rebuilds weak red from green (Ancuti et al. 2018),
  white-balances toward a slightly warm gray at 0.85 strength, and stretches
  contrast on luminance only, capped at 3x. It is measured on the whole
  frame, so a crop keeps its color relative to its surroundings.
- Fringe fix shifts red and blue back onto green where they have pulled
  apart into rainbow edges (kept only if it reduces the fringe), then
  smooths color, not brightness, along edges.
- Sharpen is an adaptive unsharp mask on lightness whose radius follows how
  much the crop is enlarged, backing off where detail is no stronger than
  the crop's noise.
"""

from __future__ import annotations

import cv2
import numpy as np

# Color correction (mbari-ml gui/color.py)

WB_STRENGTH = 0.85
WARM = np.array([0.92, 1.0, 1.04], np.float32)  # BGR gains on top of gray-world
TOP = 0.92  # where the brightest 0.5% lands after the contrast stretch
MAX_CONTRAST_GAIN = 3.0
SATURATION = 1.15
_LUMA = np.array([0.114, 0.587, 0.299], np.float32)  # BGR


def _compensate_red(red: np.ndarray, green: np.ndarray, k: float) -> np.ndarray:
    return red + k * (1.0 - red) * green


def measure_color(bgr: np.ndarray) -> np.ndarray:
    """Per-image correction [k, gain_b, gain_g, gain_r, lo, scale, gamma]."""
    scale = 256 / max(bgr.shape[:2])
    small = (
        cv2.resize(bgr, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        if scale < 1
        else bgr
    )
    f = small.reshape(-1, 3).astype(np.float32) / 255.0
    keep = (f.max(1) < 0.98) & (f.mean(1) > 0.02)  # clipped and black pixels don't vote
    if keep.sum() > 100:
        f = f[keep]
    mean = f.mean(0)
    k = max(0.0, float(mean[1] - mean[2]))
    f[:, 2] = _compensate_red(f[:, 2], f[:, 1], k)
    m = f.mean(0)
    gains = np.clip((m.mean() / np.maximum(m, 1e-4)) ** WB_STRENGTH, 0.5, 3.0) * WARM
    lum = (f * gains) @ _LUMA
    lo, hi = np.percentile(lum, [0.5, 99.5])
    scale = min(TOP / max(hi - lo, 1e-3), MAX_CONTRAST_GAIN)
    lo = max(lo - (TOP / scale - (hi - lo)) / 2, 0.0)  # capped: center the window
    mid = np.clip((np.median(lum) - lo) * scale, 0.02, 0.98)
    gamma = float(np.clip(np.log(0.45) / np.log(mid), 0.6, 1.0))
    return np.array([k, *gains, lo, scale, gamma], np.float32)


def _tone(x: np.ndarray, lo: float, scale: float, gamma: float) -> np.ndarray:
    return (np.clip((x - lo) * scale, 0.0, 1.0) ** gamma * 255.0 + 0.5).astype(np.uint8)


def correct_color(bgr: np.ndarray, params: np.ndarray) -> np.ndarray:
    """Apply a correction measured with :func:`measure_color`."""
    if bgr is None or bgr.size == 0:
        return bgr
    k, gb, gg, gr, lo, scale, gamma = (float(v) for v in params)
    x = np.arange(256, dtype=np.float32) / 255.0
    lut_b, lut_g = _tone(x * gb, lo, scale, gamma), _tone(x * gg, lo, scale, gamma)
    lut_r = _tone(
        _compensate_red(x[:, None], x[None, :], k) * gr, lo, scale, gamma
    ).reshape(-1)
    b, g, r = cv2.split(bgr)
    red = np.take(lut_r, (r.astype(np.intp) << 8) | g)
    out = cv2.merge([cv2.LUT(b, lut_b), cv2.LUT(g, lut_g), red])
    hsv = cv2.cvtColor(out, cv2.COLOR_BGR2HSV)
    hsv[..., 1] = cv2.convertScaleAbs(hsv[..., 1], alpha=SATURATION)
    return cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)


# Fringe fix (mbari-ml gui/fringes.py)

MIN_SIDE_PX = 24
MAX_SHIFT_PX = 12.0
MAX_SHIFT_FRACTION = 1 / 8
ACCEPT_GAIN = 0.02
CHROMA_MEDIAN_PX = 7
ECC_CRITERIA = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 60, 1e-4)


def _gradients(channel: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    channel = cv2.GaussianBlur(channel.astype(np.float32), (0, 0), 0.7)
    return cv2.Sobel(channel, cv2.CV_32F, 1, 0), cv2.Sobel(channel, cv2.CV_32F, 0, 1)


def _gradient_magnitude(channel: np.ndarray) -> np.ndarray:
    m = cv2.magnitude(*_gradients(channel))
    return (m - m.mean()) / (m.std() + 1e-6)


def fringe_energy(bgr: np.ndarray, border: int = 8) -> float:
    """How much red's and blue's edges disagree with green's."""
    inner = (slice(border, -border), slice(border, -border))

    def normalized(channel):
        gx, gy = _gradients(channel)
        spread = cv2.magnitude(gx, gy)[inner].std() + 1e-6
        return gx[inner] / spread, gy[inner] / spread

    b, g, r = (normalized(bgr[:, :, k]) for k in range(3))
    return float(
        np.mean(np.hypot(r[0] - g[0], r[1] - g[1]))
        + np.mean(np.hypot(b[0] - g[0], b[1] - g[1]))
    )


def _shift(channel: np.ndarray, dx: float, dy: float) -> np.ndarray:
    return cv2.warpAffine(
        channel,
        np.float32([[1, 0, -dx], [0, 1, -dy]]),
        channel.shape[::-1],
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REFLECT,
    )


def _aligned(bgr: np.ndarray) -> np.ndarray:
    limit = min(MAX_SHIFT_PX, MAX_SHIFT_FRACTION * min(bgr.shape[:2]))
    green = _gradient_magnitude(bgr[:, :, 1])
    channels = list(cv2.split(bgr))
    for k in (0, 2):
        warp = np.eye(2, 3, dtype=np.float32)
        try:
            _, warp = cv2.findTransformECC(
                green,
                _gradient_magnitude(bgr[:, :, k]),
                warp,
                cv2.MOTION_TRANSLATION,
                ECC_CRITERIA,
                None,
                3,
            )
        except cv2.error:  # flat or featureless crop: didn't converge
            continue
        dx, dy = float(warp[0, 2]), float(warp[1, 2])
        if np.hypot(dx, dy) <= limit:
            channels[k] = _shift(channels[k], dx, dy)
    out = cv2.merge(channels)
    return out if fringe_energy(out) <= fringe_energy(bgr) * (1 - ACCEPT_GAIN) else bgr


def _edge_chroma_median(bgr: np.ndarray) -> np.ndarray:
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    light, a, b = cv2.split(lab)
    weight = cv2.magnitude(*_gradients(light))
    weight = np.clip(weight / (np.percentile(weight, 90) + 1e-6), 0, 1)
    weight = cv2.GaussianBlur(weight, (0, 0), 2)[:, :, None]
    ab = np.dstack([a, b]).astype(np.float32)
    ab_median = np.dstack(
        [cv2.medianBlur(a, CHROMA_MEDIAN_PX), cv2.medianBlur(b, CHROMA_MEDIAN_PX)]
    ).astype(np.float32)
    ab = np.clip(ab * (1 - weight) + ab_median * weight + 0.5, 0, 255).astype(np.uint8)
    return cv2.cvtColor(cv2.merge([light, ab[:, :, 0], ab[:, :, 1]]), cv2.COLOR_LAB2BGR)


def fix_fringes(bgr: np.ndarray) -> np.ndarray:
    """*bgr* with color fringes reduced; ~20 ms for a typical crop."""
    if bgr is None or bgr.ndim != 3 or min(bgr.shape[:2]) < MIN_SIDE_PX:
        return bgr
    return _edge_chroma_median(_aligned(bgr))


# Sharpen (mbari-ml gui/rect_widget.py)

SHARPEN_AMOUNT = 1.5


def sharpen(bgr: np.ndarray, scale: float = 1.0) -> np.ndarray:
    """Adaptive unsharp mask on lightness; *scale* is how much it is enlarged."""
    if bgr is None or bgr.size == 0:
        return bgr
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    light = lab[:, :, 0].astype(np.float32)
    sigma = max(1.0, 0.8 * scale)
    detail = light - cv2.GaussianBlur(light, (0, 0), sigma)
    sample = detail[::3, ::3]
    noise = 1.4826 * float(np.median(np.abs(sample - np.median(sample)))) + 1e-3
    strength = cv2.GaussianBlur(np.abs(detail), (0, 0), sigma)
    weight = np.clip((strength - 1.5 * noise) / (2.0 * noise), 0.0, 1.0)
    lab[:, :, 0] = np.clip(
        light + SHARPEN_AMOUNT * weight * detail + 0.5, 0, 255
    ).astype(np.uint8)
    return cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)


EFFECTS = ("color", "fringes", "sharpen")


def parse_effects(value: str | None) -> tuple[str, ...]:
    """``"color,sharpen"`` -> the known effects, in a fixed order."""
    asked = {v.strip() for v in (value or "").split(",") if v.strip()}
    if "colour" in asked:  # The old spelling, from pages loaded before the rename.
        asked.add("color")
    return tuple(e for e in EFFECTS if e in asked)


__all__ = [
    "EFFECTS",
    "correct_color",
    "fix_fringes",
    "fringe_energy",
    "measure_color",
    "parse_effects",
    "sharpen",
]
