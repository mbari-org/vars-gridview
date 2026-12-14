"""Normalized box coordinates and their conversion to pixels.

Follows the Annosaurus convention (vars-feedback#338, bounding-box-coordinates.md):
coordinates are continuous, top-left origin, normalized to [0, 1]; integer pixel
coordinate k is the edge before pixel k, so pixel i covers [i, i + 1).

- Normalized <-> float pixels is pure scaling and exact.
- Whole-pixel crops quantize the box's edges (floor the near edge, ceil the far
  edge), never origin and extent separately, after snapping values within EPS of
  an integer onto it.

vars-localize and m3-download carry copies of this module; keep them identical.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

# Tolerance for accumulated float error; matches the Annosaurus validators.
EPS = 1e-6
# Smallest positive box extent the server accepts.
MIN_EXTENT = 1e-9


class CoordinateError(ValueError):
    """A box or frame size that cannot be represented."""


def _require_frame(width: int, height: int) -> None:
    if width <= 0 or height <= 0:
        raise CoordinateError(f"frame size must be positive: {width} x {height}")


def _snap_int(value: float) -> float:
    """Snap a value within EPS of an integer onto it."""
    nearest = round(value)
    return float(nearest) if abs(value - nearest) < EPS else value


def _snap_unit(value: float) -> float:
    """Snap a normalized edge within EPS of 0 or 1 onto it, then clamp to [0, 1]."""
    if abs(value) < EPS:
        return 0.0
    if abs(value - 1.0) < EPS:
        return 1.0
    return min(1.0, max(0.0, value))


@dataclass(frozen=True)
class PixelBox:
    """A box in continuous (float) pixel coordinates of one frame."""

    x: float
    y: float
    width: float
    height: float

    @property
    def xf(self) -> float:
        return self.x + self.width

    @property
    def yf(self) -> float:
        return self.y + self.height


@dataclass(frozen=True)
class CropRegion:
    """Whole pixels covering a box: columns [x0, x1), rows [y0, y1). At least 1x1."""

    x0: int
    y0: int
    x1: int
    y1: int

    @property
    def width(self) -> int:
        return self.x1 - self.x0

    @property
    def height(self) -> int:
        return self.y1 - self.y0


@dataclass(frozen=True)
class NormalizedBox:
    """An axis-aligned box normalized to [0, 1] over the frame."""

    x: float
    y: float
    width: float
    height: float

    def __post_init__(self) -> None:
        values = (self.x, self.y, self.width, self.height)
        if not all(math.isfinite(v) for v in values):
            raise CoordinateError(f"box values must be finite: {values}")
        if self.x < 0 or self.y < 0:
            raise CoordinateError(f"box x and y must be >= 0: {values}")
        if self.width < MIN_EXTENT or self.height < MIN_EXTENT:
            raise CoordinateError(f"box width and height must be positive: {values}")
        if self.x + self.width > 1 + EPS or self.y + self.height > 1 + EPS:
            raise CoordinateError(f"box must not extend past the frame: {values}")

    @classmethod
    def from_pixels(
        cls,
        x: float,
        y: float,
        width: float,
        height: float,
        frame_width: int,
        frame_height: int,
    ) -> NormalizedBox:
        """Normalize a pixel box, clamping it to the frame.

        Edges are snapped onto 0 or 1 within EPS and clamped; width and height
        are derived from the snapped edges.

        Raises:
            CoordinateError: The frame size is not positive, or the box has no
                area inside the frame.
        """
        _require_frame(frame_width, frame_height)
        x0 = _snap_unit(x / frame_width)
        y0 = _snap_unit(y / frame_height)
        x1 = _snap_unit((x + width) / frame_width)
        y1 = _snap_unit((y + height) / frame_height)
        if x1 - x0 < MIN_EXTENT or y1 - y0 < MIN_EXTENT:
            raise CoordinateError(
                f"box has no area inside the frame: ({x}, {y}, {width}, {height}) "
                f"in {frame_width} x {frame_height}"
            )
        return cls(x0, y0, x1 - x0, y1 - y0)

    @property
    def xf(self) -> float:
        return self.x + self.width

    @property
    def yf(self) -> float:
        return self.y + self.height

    def to_pixels(self, frame_width: int, frame_height: int) -> PixelBox:
        """Exact float pixel box in a frame of the given size."""
        _require_frame(frame_width, frame_height)
        return PixelBox(
            self.x * frame_width,
            self.y * frame_height,
            self.width * frame_width,
            self.height * frame_height,
        )

    def crop_region(self, frame_width: int, frame_height: int) -> CropRegion:
        """Smallest set of whole pixels containing the box, inside the frame."""
        pixels = self.to_pixels(frame_width, frame_height)
        x0 = min(max(math.floor(_snap_int(pixels.x)), 0), frame_width - 1)
        y0 = min(max(math.floor(_snap_int(pixels.y)), 0), frame_height - 1)
        x1 = min(max(math.ceil(_snap_int(pixels.xf)), x0 + 1), frame_width)
        y1 = min(max(math.ceil(_snap_int(pixels.yf)), y0 + 1), frame_height)
        return CropRegion(x0, y0, x1, y1)

    def boundary_edges(self) -> set[str]:
        """Names of the box edges lying on the frame boundary (within EPS)."""
        edges = set()
        if self.x < EPS:
            edges.add("left")
        if self.y < EPS:
            edges.add("top")
        if self.xf > 1 - EPS:
            edges.add("right")
        if self.yf > 1 - EPS:
            edges.add("bottom")
        return edges


__all__ = [
    "EPS",
    "MIN_EXTENT",
    "CoordinateError",
    "CropRegion",
    "NormalizedBox",
    "PixelBox",
]
