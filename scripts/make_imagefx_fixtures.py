"""Reference values for web/src/lib/imageFx.ts and imageMetrics.ts.

Run from the repo root: uv run python <this file> <out dir>
"""

import base64
import json
import sys
from pathlib import Path

import cv2
import numpy as np

from vars_gridview.services import display
from vars_gridview.services.image_metrics import measure

out_dir = Path(sys.argv[1])


def scene(w: int, h: int, seed: int) -> np.ndarray:
    """A deterministic BGR test image: shading, shapes with hard edges, noise."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    img = np.zeros((h, w, 3), np.float32)
    img[..., 0] = 60 + 40 * np.sin(x / 9.0) * np.cos(y / 7.0)  # B
    img[..., 1] = 90 + 50 * (x / w)  # G
    img[..., 2] = 50 + 30 * (y / h)  # R
    for _ in range(6):
        cx, cy = rng.uniform(0, w), rng.uniform(0, h)
        r = rng.uniform(4, min(w, h) / 3)
        color = rng.uniform(20, 235, 3)
        mask = (x - cx) ** 2 + (y - cy) ** 2 < r * r
        img[mask] = color
    x0, y0 = int(w * 0.55), int(h * 0.2)
    img[y0 : y0 + h // 3, x0 : x0 + w // 4] = (220, 230, 240)
    img += rng.normal(0, 4, img.shape)
    return np.clip(img + 0.5, 0, 255).astype(np.uint8)


def shift(channel: np.ndarray, dx: float, dy: float) -> np.ndarray:
    return display._shift(channel, dx, dy)


def b64(bgr: np.ndarray) -> str:
    """RGB bytes, row-major."""
    return base64.b64encode(np.ascontiguousarray(bgr[..., ::-1]).tobytes()).decode()


def b64gray(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()


def ecc(bgr: np.ndarray, k: int):
    green = display._gradient_magnitude(bgr[:, :, 1])
    try:
        _, warp = cv2.findTransformECC(
            green,
            display._gradient_magnitude(bgr[:, :, k]),
            np.eye(2, 3, dtype=np.float32),
            cv2.MOTION_TRANSLATION,
            display.ECC_CRITERIA,
            None,
            3,
        )
    except cv2.error:
        return None
    return [float(warp[0, 2]), float(warp[1, 2])]


fx: dict = {}

# Building blocks.
base = scene(64, 48, 1)
lab = cv2.cvtColor(base, cv2.COLOR_BGR2LAB)
fx["scene"] = {"w": 64, "h": 48, "rgb": b64(base)}
fx["lab"] = b64gray(lab)
fx["labToRgb"] = b64(cv2.cvtColor(lab, cv2.COLOR_LAB2BGR))
fx["median7"] = b64gray(cv2.medianBlur(lab[:, :, 1], 7))
fx["shifts"] = {
    f"{dx},{dy}": b64gray(shift(base[:, :, 2], dx, dy))
    for dx, dy in [(2.5, 1.0), (-1.25, 0.4), (0.3, -3.7)]
}
fx["energy"] = display.fringe_energy(base)

# Fringes: red shifted 2.5 px right and 1 px down, blue 1.5 px left.
w, h = 72, 60
clean = scene(w, h, 2)
fringed = clean.copy()
fringed[:, :, 2] = shift(clean[:, :, 2], -2.5, -1.0)  # content moves +2.5, +1
fringed[:, :, 0] = shift(clean[:, :, 0], 1.5, 0.0)
fx["fringed"] = {
    "w": w,
    "h": h,
    "rgb": b64(fringed),
    "clean": b64(clean),
    "energy": display.fringe_energy(fringed),
    "energyClean": display.fringe_energy(clean),
    "eccRed": ecc(fringed, 2),
    "eccBlue": ecc(fringed, 0),
    "aligned": b64(display._aligned(fringed)),
    "fixed": b64(display.fix_fringes(fringed)),
    "fixedEnergy": display.fringe_energy(display.fix_fringes(fringed)),
}
fx["cleanFixed"] = b64(display.fix_fringes(clean))
fx["cleanAlignedUnchanged"] = bool((display._aligned(clean) == clean).all())

# Sharpen at 1x and at a 2.5x enlargement.
fx["sharpen"] = {str(s): b64(display.sharpen(base, s)) for s in (1.0, 2.5)}

# Metrics on two scenes (one odd-sized, for the FFT).
metrics = {}
for name, img in {"scene": base, "odd": scene(37, 29, 3)}.items():
    metrics[name] = {
        "w": img.shape[1],
        "h": img.shape[0],
        "rgb": b64(img),
        "measure": measure(img),
    }

(out_dir / "imageFx.json").write_text(json.dumps(fx) + "\n")
(out_dir / "imageMetrics.json").write_text(json.dumps(metrics, indent=1) + "\n")
print(
    fx["fringed"]["eccRed"],
    fx["fringed"]["eccBlue"],
    fx["fringed"]["energy"],
    fx["fringed"]["energyClean"],
    fx["fringed"]["fixedEnergy"],
    fx["cleanAlignedUnchanged"],
)
print(json.dumps(metrics["scene"]["measure"], indent=1))
