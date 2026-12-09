import cv2
import numpy as np

from vars_gridview.lib.vision import display_adjust as da
from vars_gridview.lib.vision.display_adjust import ColourCorrector, measure_pixels


def _dark_frame_with_bright_animal() -> tuple[np.ndarray, np.ndarray]:
    """A dim blue-green frame with a small, bright, textured animal (well under
    0.5% of the frame), and a tile cropped around the animal."""
    rng = np.random.default_rng(0)
    frame = np.clip(rng.normal((70, 55, 20), 6, (480, 640, 3)), 0, 255).astype(np.uint8)
    yy, xx = np.mgrid[:24, :24]
    # A pale animal under the same blue-green light, much brighter than the water.
    shade = 1.0 + 0.25 * np.sin(xx / 2.0) * np.cos(yy / 3.0)
    light = np.array([2.2, 2.4, 3.0]) * (70, 55, 20)
    frame[200:224, 300:324] = np.clip(shade[..., None] * light, 0, 255).astype(np.uint8)
    return frame, frame[188:236, 288:336].copy()


def _lightness(bgr: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)[..., 0].astype(np.float32)


def test_tile_keeps_its_brightness_once_the_frame_is_measured() -> None:
    frame, tile = _dark_frame_with_bright_animal()
    corrector = ColourCorrector()
    before = corrector.apply(tile, "frame")
    corrector.remember_frame("frame", frame)
    after = corrector.apply(tile, "frame")

    assert abs(_lightness(after).mean() - _lightness(before).mean()) < 8
    animal = after[12:36, 12:36]
    assert (animal.max(2) >= 250).mean() < 0.01  # not clipped to white
    assert _lightness(animal).std() > 0.8 * _lightness(before[12:36, 12:36]).std()


def test_frame_balance_is_used_for_tiles_from_that_frame() -> None:
    frame, tile = _dark_frame_with_bright_animal()
    whole = measure_pixels(frame)
    tile_params = measure_pixels(tile, whole[:4])
    np.testing.assert_array_equal(tile_params[:4], whole[:4])
    assert not np.allclose(tile_params[4:], whole[4:])


def test_full_frame_highlights_roll_off_instead_of_clipping() -> None:
    frame, _tile = _dark_frame_with_bright_animal()
    shown = ColourCorrector().apply(frame)
    animal = shown[200:224, 300:324]
    # Far brighter than anything else in the frame, so it's compressed near
    # white -- but not flattened to it as a hard clip would.
    assert (animal == 255).any(2).mean() < 0.05
    assert _lightness(animal).std() > 2


def test_shoulder_is_smooth_monotonic_and_below_white() -> None:
    y = np.linspace(0, 4, 4001, dtype=np.float64)
    out = da._shoulder(y)
    below = y <= da.SHOULDER
    np.testing.assert_array_equal(out[below], y[below])
    assert np.all(np.diff(out) > 0)
    assert out.max() < 1.0
    slope = np.diff(out) / np.diff(y)
    assert abs(slope[below[1:]][-1] - slope[~below[1:]][0]) < 0.01
