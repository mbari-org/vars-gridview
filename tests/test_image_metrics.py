from __future__ import annotations

import cv2
import numpy as np

from vars_gridview.services.image_metrics import METRICS, measure


def test_sharp_edges_score_higher_than_a_blur() -> None:
    sharp = np.zeros((64, 64, 3), np.uint8)
    sharp[:, 32:] = 255
    blurred = cv2.GaussianBlur(sharp, (21, 21), 8)

    a, b = measure(sharp), measure(blurred)

    assert set(a) == set(METRICS)
    for name in ("sharpness", "sharpness_log", "sharpness_sobel", "sharpness_canny"):
        assert a[name] > b[name], name


def test_hue_and_brightness() -> None:
    red = np.zeros((10, 10, 3), np.uint8)
    red[..., 2] = 255
    blue = np.zeros((10, 10, 3), np.uint8)
    blue[..., 0] = 255

    assert measure(blue)["hue_mean"] > measure(red)["hue_mean"]
    assert measure(np.full((4, 4, 3), 200, np.uint8))["intensity_mean"] == 200
    assert measure(np.zeros((1, 1, 3), np.uint8))["hue_center"] == 0
