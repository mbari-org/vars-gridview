"""Measurements of a box's crop for sorting: sharpness, brightness, hue.

The formulas are the Qt app's sort methods (lib/sorting/sort_methods.py),
computed in one pass so the web app can sort by any of them.
"""

from __future__ import annotations

import cv2
import numpy as np

METRICS = (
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
)


def measure(roi: np.ndarray) -> dict[str, float]:
    """Every metric for a BGR crop."""
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    hue = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)[:, :, 0]
    h, w = gray.shape
    center = hue[
        h // 3 : max(h * 2 // 3, h // 3 + 1), w // 3 : max(w * 2 // 3, w // 3 + 1)
    ]
    gx = cv2.Sobel(gray, cv2.CV_64F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_64F, 0, 1, ksize=3)
    spectrum = np.fft.fftshift(np.fft.fft2(gray))
    return {
        "sharpness": float(cv2.Laplacian(gray, cv2.CV_64F).var()),
        "sharpness_log": float(
            cv2.Laplacian(cv2.GaussianBlur(gray, (5, 5), 0), cv2.CV_64F).var()
        ),
        "sharpness_sobel": float((gx**2 + gy**2).var()),
        "sharpness_canny": float(cv2.Canny(gray, 100, 200).var()),
        "sharpness_fft": float((20 * np.log(np.abs(spectrum) + 1e-10)).var()),
        "intensity_mean": float(np.mean(roi)),
        "intensity_var": float(np.var(roi)),
        "hue_mean": float(np.mean(hue)),
        "hue_var": float(np.var(hue)),
        "hue_center": float(np.mean(center)),
    }


__all__ = ["METRICS", "measure"]
