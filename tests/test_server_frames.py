from __future__ import annotations

import threading
import time

import numpy as np

from vars_gridview.server.frames import FrameCache, FrameSource, crop_frame
from vars_gridview.server.session import SessionStore


def test_crop_maps_source_pixels_onto_a_smaller_proxy_frame() -> None:
    # Box drawn on 1920x1080 source; frame grabbed from a 960x540 proxy.
    frame = np.zeros((540, 960, 3), dtype=np.uint8)
    frame[100:150, 200:260] = 255
    source = FrameSource("https://v/proxy.mp4", 1000, scale_x=2.0, scale_y=2.0)

    roi = crop_frame(frame, source, 400, 200, 120, 100, max_side=1024)

    assert roi.shape[:2] == (50, 60)
    assert roi.min() == 255


def test_crop_clamps_to_frame_and_rejects_outside_boxes() -> None:
    frame = np.zeros((100, 100, 3), dtype=np.uint8)
    source = FrameSource("https://i/a.png", None)

    assert crop_frame(frame, source, 90, 90, 50, 50, 1024).shape[:2] == (10, 10)
    assert crop_frame(frame, source, 200, 200, 5, 5, 1024) is None


def test_crop_downscales_to_max_side() -> None:
    frame = np.zeros((1000, 1000, 3), dtype=np.uint8)
    roi = crop_frame(frame, FrameSource("u", None), 0, 0, 800, 400, max_side=200)

    assert roi.shape[:2] == (100, 200)


def test_frame_cache_loads_each_frame_once_under_concurrency() -> None:
    cache = FrameCache(max_bytes=10_000_000)
    calls = []

    def load():
        calls.append(1)
        time.sleep(0.05)
        return np.zeros((10, 10, 3), dtype=np.uint8)

    threads = [threading.Thread(target=cache.get, args=("k", load)) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(calls) == 1


def test_frame_cache_evicts_least_recent_over_budget() -> None:
    frame = np.zeros((10, 10, 3), dtype=np.uint8)  # 300 bytes
    cache = FrameCache(max_bytes=700)
    loads = []

    def load(name):
        def _load():
            loads.append(name)
            return frame.copy()

        return _load

    for name in ("a", "b", "a", "c", "a", "b"):
        cache.get(name, load(name))

    assert loads == ["a", "b", "c", "b"]


def test_failed_load_is_remembered_briefly_then_retried() -> None:
    now = [0.0]
    cache = FrameCache(max_bytes=1000, failure_ttl_seconds=10, clock=lambda: now[0])
    frame = np.zeros((2, 2, 3), np.uint8)

    assert cache.get("k", lambda: None) is None
    assert cache.get("k", lambda: frame) is None  # still within the TTL
    now[0] = 11
    assert cache.get("k", lambda: frame) is not None


def test_waiters_on_a_failing_frame_do_not_each_retry() -> None:
    cache = FrameCache(max_bytes=1000)
    calls = []

    def load():
        calls.append(1)
        time.sleep(0.05)

    threads = [threading.Thread(target=cache.get, args=("k", load)) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(calls) == 1


def test_sessions_per_user_are_capped() -> None:
    now = [0.0]
    store = SessionStore(ttl_seconds=100, clock=lambda: now[0], per_user=2)
    first = store.create("kevin", services=None)
    now[0] = 1
    second = store.create("kevin", services=None)
    other = store.create("alice", services=None)
    now[0] = 2
    third = store.create("kevin", services=None)

    assert store.get(first.id) is None
    assert all(store.get(s.id) is s for s in (second, third, other))


def test_sessions_expire_after_idle_ttl() -> None:
    now = [0.0]
    store = SessionStore(ttl_seconds=10, clock=lambda: now[0])
    session = store.create("kevin", services=None)

    now[0] = 9
    assert store.get(session.id) is session
    now[0] = 18
    assert store.get(session.id) is session  # touched at 9
    now[0] = 30
    assert store.get(session.id) is None


def test_source_id_depends_on_url_and_time_only() -> None:
    a = FrameSource("u", 5, 2.0, 2.0)
    assert a.id == FrameSource("u", 5).id
    assert a.id != FrameSource("u", 6).id


def test_display_effects_change_pixels_but_not_shape() -> None:
    from vars_gridview.services.display import (
        correct_color,
        fix_fringes,
        measure_color,
        parse_effects,
        sharpen,
    )

    rng = np.random.default_rng(0)
    # A blue-green underwater cast with weak red.
    frame = np.dstack(
        [
            rng.integers(80, 160, (120, 160)),
            rng.integers(60, 140, (120, 160)),
            rng.integers(5, 30, (120, 160)),
        ]
    ).astype(np.uint8)
    corrected = correct_color(frame, measure_color(frame))

    assert corrected.shape == frame.shape
    assert corrected[..., 2].mean() > frame[..., 2].mean() + 10  # red restored
    assert fix_fringes(frame).shape == frame.shape
    assert sharpen(frame, 2.0).shape == frame.shape
    assert parse_effects("sharpen, color,bogus") == ("color", "sharpen")
    assert parse_effects("colour") == ("color",)  # the old spelling
