"""Sharktopoda gets boxes in source-video pixels, whatever media they're shown on."""

from types import SimpleNamespace

import pytest
from fake_media import make_localization

from vars_gridview.ui.coordinators.video_navigation_coordinator import (
    sharktopoda_pixels,
)


def test_framegrab_box_is_converted_to_video_pixels():
    box = make_localization(400, 300, 800, 600, frame=(4000, 3000))  # framegrab
    rect = SimpleNamespace(
        association=box, video_data={"video_width": 1920, "video_height": 1080}
    )
    pixels = sharktopoda_pixels(rect)
    got = (pixels.x, pixels.y, pixels.width, pixels.height)
    assert got == pytest.approx((192, 108, 384, 216))


def test_no_video_size_sends_nothing():
    rect = SimpleNamespace(association=make_localization(), video_data={})
    assert sharktopoda_pixels(rect) is None
