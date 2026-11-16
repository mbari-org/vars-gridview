"""Frame sources, a shared decoded-frame cache, and crop/encode helpers.

A :class:`FrameSource` is one picture localizations are drawn on: a still
image URL, or a video URL plus an elapsed time. Clients refer to it by an
opaque :attr:`FrameSource.id` so the server only ever fetches URLs that
came out of a VARS query (no client-supplied URLs).

Boxes are stored in source-video pixels. A frame grabbed from a smaller
proxy video is ``1/scale`` that size, so crops divide box coordinates by
the scale. The full frame is served at its native size and the client
stretches it by the scale, which keeps the server from resampling it.
"""

from __future__ import annotations

import hashlib
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class FrameSource:
    url: str
    elapsed_time_millis: int | None
    scale_x: float = 1.0
    scale_y: float = 1.0

    @property
    def id(self) -> str:
        key = f"{self.url}|{self.elapsed_time_millis}".encode()
        return hashlib.sha256(key).hexdigest()[:24]

    @property
    def is_video(self) -> bool:
        return self.elapsed_time_millis is not None


class FrameCache:
    """Byte-bounded LRU of decoded frames with single-flight loading.

    Many tiles share one frame, so concurrent requests for the same frame
    wait for one fetch instead of each hitting Beholder or the image host.
    A failed load is remembered briefly so the requests that were waiting
    on it fail too, instead of each retrying in turn.
    """

    def __init__(
        self,
        max_bytes: int,
        failure_ttl_seconds: float = 10.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max_bytes = max_bytes
        self._failure_ttl = failure_ttl_seconds
        self._clock = clock
        self._frames: OrderedDict[str, np.ndarray] = OrderedDict()
        self._failed: dict[str, float] = {}
        self._bytes = 0
        self._lock = threading.Lock()
        self._loading: dict[str, threading.Lock] = {}

    def get(self, key: str, load: Callable[[], np.ndarray | None]) -> np.ndarray | None:
        with self._lock:
            hit = self._lookup(key)
            if hit is not None or self._recently_failed(key):
                return hit
            key_lock = self._loading.setdefault(key, threading.Lock())
        with key_lock:
            with self._lock:
                hit = self._lookup(key)
                if hit is not None or self._recently_failed(key):
                    return hit
            frame = None
            try:
                frame = load()
            finally:
                with self._lock:
                    if frame is None:
                        self._failed[key] = self._clock()
                    else:
                        self._store(key, frame)
                    self._loading.pop(key, None)
            return frame

    # Callers hold self._lock.

    def _lookup(self, key: str) -> np.ndarray | None:
        frame = self._frames.get(key)
        if frame is not None:
            self._frames.move_to_end(key)
        return frame

    def _recently_failed(self, key: str) -> bool:
        failed_at = self._failed.get(key)
        if failed_at is None:
            return False
        if self._clock() - failed_at < self._failure_ttl:
            return True
        del self._failed[key]
        return False

    def _store(self, key: str, frame: np.ndarray) -> None:
        self._failed.pop(key, None)
        if frame.nbytes > self._max_bytes or key in self._frames:
            return
        self._frames[key] = frame
        self._bytes += frame.nbytes
        while self._bytes > self._max_bytes:
            _, evicted = self._frames.popitem(last=False)
            self._bytes -= evicted.nbytes


def crop_frame(
    frame: np.ndarray,
    source: FrameSource,
    x: int,
    y: int,
    width: int,
    height: int,
    max_side: int,
) -> np.ndarray | None:
    """Crop a box (in source pixels) out of *frame*, fit within *max_side*.

    Returns ``None`` when the box lies entirely outside the frame.
    """
    frame_h, frame_w = frame.shape[:2]
    box = frame_box(source, x, y, width, height)
    if box is None:
        return None
    left, top, right, bottom = box
    right, bottom = min(right, frame_w), min(bottom, frame_h)
    if right <= left or bottom <= top:
        return None
    return fit(frame[top:bottom, left:right], max_side)


def frame_box(
    source: FrameSource, x: int, y: int, width: int, height: int
) -> tuple[int, int, int, int] | None:
    """A box in source pixels as (left, top, right, bottom) in frame pixels.

    A proxy video's frame is ``1/scale`` the source size. ``None`` when the
    box has no area.
    """
    left = max(round(x / source.scale_x), 0)
    top = max(round(y / source.scale_y), 0)
    right = round((x + width) / source.scale_x)
    bottom = round((y + height) / source.scale_y)
    if right <= left or bottom <= top:
        return None
    return left, top, right, bottom


def fit(image: np.ndarray, max_side: int) -> np.ndarray:
    """Shrink *image* so its longest side is at most *max_side*."""
    longest = max(image.shape[:2])
    if longest <= max_side:
        return image
    factor = max_side / longest
    return cv2.resize(image, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)


def encode_jpeg(image: np.ndarray, quality: int = 88) -> bytes:
    ok, buffer = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("Could not encode image")
    return buffer.tobytes()


__all__ = ["FrameCache", "FrameSource", "crop_frame", "encode_jpeg", "fit", "frame_box"]
