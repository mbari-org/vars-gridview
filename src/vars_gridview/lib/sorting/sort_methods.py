"""Grid sort methods for the image mosaic.

Each :class:`SortMethod` defines a ``key`` static method that derives a
comparable value from a :class:`~vars_gridview.ui.mosaic.rect_widget.RectWidget`.  The
base :meth:`SortMethod.sort` in-place-sorts a list using that key.

:class:`SortMethodGroup` composes multiple methods into a stable multi-key sort.

Size sorts use the box's pixels on the media it is shown on, so aspect ratio
is not distorted by normalization.
"""

from __future__ import annotations

import math
from abc import ABC, abstractmethod
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import cv2
import numpy as np

from vars_gridview.ui.mosaic.rect_widget import RectWidget


def comparable(value: Any) -> tuple:
    """Wrap a sort key so any two keys compare.

    Keys come from association JSON (``"confidence": null``, a verifier
    that's a string on one box and missing on another) and from ROI pixels
    that may not have loaded yet. Comparing None or mixed types raised
    TypeError out of the sort. Numbers (and datetimes) sort first, then
    text, then missing values.
    """
    if isinstance(value, tuple):
        return tuple(comparable(v) for v in value)
    if value is None:
        return (2, 0.0, "")
    if isinstance(value, datetime):
        try:
            return (0, value.timestamp(), "")
        except (OverflowError, OSError, ValueError):
            return (1, 0.0, value.isoformat())
    if isinstance(value, (bool, int, float, np.integer, np.floating)):
        number = float(value)
        return (2, 0.0, "") if math.isnan(number) else (0, number, "")
    return (1, 0.0, str(value))


def _safe_key(key: Callable[[RectWidget], Any], rect: RectWidget) -> Any:
    try:
        return key(rect)
    except Exception:  # noqa: BLE001 -- e.g. pixel sorts before the ROI loads
        return None


class SortMethod(ABC):
    """Abstract base for all named sort strategies.

    Subclasses must define :attr:`NAME` (a human-readable label shown in the
    sort dialog) and implement :meth:`key`.
    """

    NAME: str | None = None

    @staticmethod
    @abstractmethod
    def key(rect: RectWidget) -> Any:
        """Derive a comparable sort key from *rect*.

        Args:
            rect: The tile widget to inspect.

        Returns:
            A value that supports total ordering (``<``, ``>``, etc.).
        """
        raise NotImplementedError

    @classmethod
    def sort(cls, rect_widgets: list[RectWidget], **kwargs: Any) -> None:
        """In-place sort *rect_widgets* by :meth:`key`.

        Args:
            rect_widgets: List to sort in place.
            **kwargs: Forwarded to :func:`list.sort` (e.g. ``reverse=True``).
        """
        rect_widgets.sort(key=lambda r: comparable(_safe_key(cls.key, r)), **kwargs)


class SortMethodGroup:
    """Composite sort that applies multiple methods in order (multi-key sort).

    Args:
        *methods: Two or more :class:`SortMethod` subclasses to apply in
            left-to-right priority order.
    """

    def __init__(self, *methods: type[SortMethod]) -> None:
        self.methods = methods

    def key(self, rect: RectWidget) -> tuple[Any, ...]:
        """Return a tuple of per-method keys for *rect*.

        Args:
            rect: The tile widget to inspect.

        Returns:
            Tuple of keys; lexicographic comparison gives the composite order.
        """
        return tuple(_safe_key(method.key, rect) for method in self.methods)

    def sort(self, rect_widgets: list[RectWidget], **kwargs: Any) -> None:
        """In-place sort *rect_widgets* using the composite key.

        Args:
            rect_widgets: List to sort in place.
            **kwargs: Forwarded to :func:`list.sort`.
        """
        rect_widgets.sort(key=lambda r: comparable(self.key(r)), **kwargs)


class NoopSort(SortMethod):
    """No-op sort — preserves the original insertion order."""

    NAME = "No-op"

    @staticmethod
    def key(rect: RectWidget) -> int:
        return 0  # every key equal: the stable sort keeps the current order


class RecordedTimestampSort(SortMethod):
    """Sort by the annotation's recorded timestamp (ascending)."""

    NAME = "Recorded timestamp"

    @staticmethod
    def key(rect: RectWidget) -> datetime:
        return rect.annotation_datetime() or datetime.min.replace(tzinfo=UTC)


class LocalizationUUIDSort(SortMethod):
    """Sort by the bounding-box association UUID."""

    NAME = "Localization UUID"

    @staticmethod
    def key(rect: RectWidget) -> str:
        return rect.association_uuid or ""


class ObservationUUIDSort(SortMethod):
    """Sort by the parent observation UUID."""

    NAME = "Observation UUID"

    @staticmethod
    def key(rect: RectWidget) -> str:
        return rect.observation_uuid or ""


class MediaSort(SortMethod):
    """Framegrab tiles before video-frame tiles, then by source."""

    NAME = "Media (framegrab, video)"

    @staticmethod
    def key(rect: RectWidget) -> tuple[int, str]:
        return (0 if rect.is_image else 1, rect.source_url or "")


class LabelSort(SortMethod):
    """Sort alphabetically by concept label."""

    NAME = "Label"

    @staticmethod
    def key(rect: RectWidget) -> str:
        return rect.text_label


class WidthSort(SortMethod):
    """Sort by bounding-box width in pixels."""

    NAME = "Width"

    @staticmethod
    def key(rect: RectWidget) -> int:
        return rect.association.width


class HeightSort(SortMethod):
    """Sort by bounding-box height in pixels."""

    NAME = "Height"

    @staticmethod
    def key(rect: RectWidget) -> int:
        return rect.association.height


class AreaSort(SortMethod):
    """Sort by bounding-box area (width × height) in pixels²."""

    NAME = "Area"

    @staticmethod
    def key(rect: RectWidget) -> int:
        return WidthSort.key(rect) * HeightSort.key(rect)


class AspectRatioSort(SortMethod):
    """Sort by aspect ratio (width / height).

    Values > 1 are wide/horizontal; values < 1 are tall/narrow.
    Returns ``0.0`` when height is zero to avoid division by zero.
    """

    NAME = "Aspect ratio"

    @staticmethod
    def key(rect: RectWidget) -> float:
        height = HeightSort.key(rect)
        width = WidthSort.key(rect)
        return width / height if height > 0 else 0.0


class IntensityMeanSort(SortMethod):
    """Sort by mean pixel intensity across all channels."""

    NAME = "Intensity mean"

    @staticmethod
    def key(rect: RectWidget) -> float:
        return float(np.mean(rect.roi))


class IntensityVarianceSort(SortMethod):
    """Sort by pixel intensity variance across all channels."""

    NAME = "Intensity variance"

    @staticmethod
    def key(rect: RectWidget) -> float:
        return float(np.var(rect.roi))


class HueMeanSort(SortMethod):
    """Sort by mean hue value (HSV colour space)."""

    NAME = "Hue mean"

    @staticmethod
    def key(rect: RectWidget) -> float:
        roi_hsv = cv2.cvtColor(rect.roi, cv2.COLOR_BGR2HSV)
        return float(np.mean(roi_hsv[:, :, 0].ravel()))


class HueVarianceSort(SortMethod):
    """Sort by hue variance (HSV colour space)."""

    NAME = "Hue variance"

    @staticmethod
    def key(rect: RectWidget) -> float:
        roi_hsv = cv2.cvtColor(rect.roi, cv2.COLOR_BGR2HSV)
        return float(np.var(roi_hsv[:, :, 0].ravel()))


class HueMeanCenterRegion(SortMethod):
    """Sort by mean hue of the centre third of the bounding box."""

    NAME = "Hue mean (center region)"

    @staticmethod
    def key(rect: RectWidget) -> float:
        h, w = rect.association.height, rect.association.width
        sub_roi = rect.roi[h // 3 : h * 2 // 3, w // 3 : w * 2 // 3]
        roi_hsv = cv2.cvtColor(sub_roi, cv2.COLOR_BGR2HSV)
        return float(np.mean(roi_hsv[:, :, 0].ravel()))


class DepthSort(SortMethod):
    """Sort by ancillary depth in metres (ascending, shallow first)."""

    NAME = "Depth"

    @staticmethod
    def key(rect: RectWidget) -> float:
        return float(rect.ancillary_data.get("depth_meters") or 0.0)


class LaplacianVarianceSort(SortMethod):
    """Sort by sharpness estimated with the Laplacian operator variance."""

    NAME = "Sharpness - Laplacian"

    @staticmethod
    def key(rect: RectWidget) -> float:
        roi_gray = cv2.cvtColor(rect.roi, cv2.COLOR_BGR2GRAY)
        return float(cv2.Laplacian(roi_gray, cv2.CV_64F).var())


class LaplacianOfGaussianSort(SortMethod):
    """Sort by sharpness estimated with Laplacian-of-Gaussian (LoG)."""

    NAME = "Sharpness - Laplacian of Gaussian"

    @staticmethod
    def key(rect: RectWidget) -> float:
        roi_gray = cv2.cvtColor(rect.roi, cv2.COLOR_BGR2GRAY)
        blurred = cv2.GaussianBlur(roi_gray, (5, 5), 0)
        return float(cv2.Laplacian(blurred, cv2.CV_64F).var())


class SobelSort(SortMethod):
    """Sort by sharpness estimated with the Sobel gradient operator."""

    NAME = "Sharpness - Sobel"

    @staticmethod
    def key(rect: RectWidget) -> float:
        roi_gray = cv2.cvtColor(rect.roi, cv2.COLOR_BGR2GRAY)
        gx = cv2.Sobel(roi_gray, cv2.CV_64F, 1, 0, ksize=3)
        gy = cv2.Sobel(roi_gray, cv2.CV_64F, 0, 1, ksize=3)
        return float((gx**2 + gy**2).var())


class CannySort(SortMethod):
    """Sort by edge density using the Canny edge detector."""

    NAME = "Sharpness - Canny"

    @staticmethod
    def key(rect: RectWidget) -> float:
        roi_gray = cv2.cvtColor(rect.roi, cv2.COLOR_BGR2GRAY)
        return float(cv2.Canny(roi_gray, 100, 200).var())


class FrequencyDomainSort(SortMethod):
    """Sort by frequency-domain energy (2-D FFT magnitude variance)."""

    NAME = "Sharpness - Frequency Domain"

    @staticmethod
    def key(rect: RectWidget) -> float:
        roi_gray = cv2.cvtColor(rect.roi, cv2.COLOR_BGR2GRAY)
        f = np.fft.fft2(roi_gray)
        fshift = np.fft.fftshift(f)
        # Add epsilon to avoid log(0)
        magnitude = 20 * np.log(np.abs(fshift) + 1e-10)
        return float(magnitude.var())


class VerifierSort(SortMethod):
    """Sort by verifier (unverified first)."""

    NAME = "Verifier"

    @staticmethod
    def key(rect: RectWidget) -> str:
        return rect.association.verifier or ""


class ConfidenceSort(SortMethod):
    """Sort by confidence, 0 to 1 (boxes without one last)."""

    NAME = "Confidence"

    @staticmethod
    def key(rect: RectWidget) -> float | None:
        return rect.association.confidence


__all__ = [
    "AreaSort",
    "AspectRatioSort",
    "CannySort",
    "ConfidenceSort",
    "DepthSort",
    "FrequencyDomainSort",
    "HeightSort",
    "HueMeanCenterRegion",
    "HueMeanSort",
    "HueVarianceSort",
    "IntensityMeanSort",
    "IntensityVarianceSort",
    "LabelSort",
    "LaplacianOfGaussianSort",
    "LaplacianVarianceSort",
    "LocalizationUUIDSort",
    "MediaSort",
    "NoopSort",
    "ObservationUUIDSort",
    "RecordedTimestampSort",
    "SobelSort",
    "SortMethod",
    "SortMethodGroup",
    "VerifierSort",
    "WidthSort",
]
