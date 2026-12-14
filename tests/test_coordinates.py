"""Normalized <-> pixel conversion, following the Annosaurus coordinate convention."""

import math

import pytest

from vars_gridview.lib.annotation.coordinates import (
    EPS,
    CoordinateError,
    CropRegion,
    NormalizedBox,
    PixelBox,
)


def test_to_pixels_is_exact_scaling():
    box = NormalizedBox(0.25, 0.5, 0.5, 0.25)
    assert box.to_pixels(1920, 1080) == PixelBox(480.0, 540.0, 960.0, 270.0)


def test_round_trip_integer_pixels_is_lossless():
    for width in range(1, 200):
        for x in range(width):
            box = NormalizedBox.from_pixels(x, 0, width - x, 1, width, 1)
            region = box.crop_region(width, 1)
            assert (region.x0, region.x1) == (x, width), (x, width)


@pytest.mark.parametrize(("numerator", "denominator"), [(15, 22), (13, 23), (31, 39)])
def test_crop_region_snaps_float_error_onto_integers(numerator, denominator):
    # (15 / 22) * 22 == 14.999999999999998; a bare floor would give 14.
    box = NormalizedBox(numerator / denominator, 0.0, 1 / denominator, 1.0)
    region = box.crop_region(denominator, 10)
    assert region == CropRegion(numerator, 0, numerator + 1, 10)


def test_crop_region_quantizes_edges_not_origin_and_extent():
    # Pixel-space box [15.9, 25.9): pixel 25 is 90% covered and must be kept.
    box = NormalizedBox(15.9 / 100, 0.0, 10.0 / 100, 0.5)
    region = box.crop_region(100, 10)
    assert (region.x0, region.x1) == (15, 26)
    assert region.width == 11


def test_crop_region_partial_pixel_covers_both_pixels():
    box = NormalizedBox(0.5 / 10, 0.0, 1.0 / 10, 0.5)
    region = box.crop_region(10, 10)
    assert (region.x0, region.x1) == (0, 2)


def test_crop_region_tiny_corner_box_is_one_pixel():
    box = NormalizedBox(0.97, 0.97, 0.01, 0.01)
    assert box.crop_region(10, 10) == CropRegion(9, 9, 10, 10)


def test_crop_region_flush_with_far_edge():
    box = NormalizedBox(0.5, 0.5, 0.5, 0.5)
    assert box.crop_region(1921, 1081) == CropRegion(960, 540, 1921, 1081)


def test_crop_region_is_at_least_one_pixel_and_inside_frame():
    box = NormalizedBox(1.0 - 1e-9, 0.0, 1e-9, 1.0)
    region = box.crop_region(100, 100)
    assert region.x0 == 99
    assert region.x1 == 100


def test_from_pixels_snaps_near_edges_and_derives_extent():
    # y slightly negative and far edge slightly past 1 are both inside EPS.
    box = NormalizedBox.from_pixels(0, -7.8e-7, 10, 100.000135, 100, 100)
    assert box.y == 0.0
    assert box.y + box.height == 1.0


def test_from_pixels_clamps_box_crossing_the_frame():
    box = NormalizedBox.from_pixels(-10, 90, 30, 20, 100, 100)
    assert (box.x, box.y) == (0.0, 0.9)
    assert math.isclose(box.width, 0.2)
    assert box.y + box.height == 1.0


def test_from_pixels_rejects_box_outside_the_frame():
    with pytest.raises(CoordinateError):
        NormalizedBox.from_pixels(120, 10, 10, 10, 100, 100)


def test_from_pixels_rejects_empty_box():
    with pytest.raises(CoordinateError):
        NormalizedBox.from_pixels(10, 10, 0, 10, 100, 100)


@pytest.mark.parametrize("frame", [(0, 10), (10, 0), (-1, 10)])
def test_frame_size_must_be_positive(frame):
    with pytest.raises(CoordinateError):
        NormalizedBox(0.1, 0.1, 0.1, 0.1).to_pixels(*frame)
    with pytest.raises(CoordinateError):
        NormalizedBox.from_pixels(1, 1, 1, 1, *frame)


@pytest.mark.parametrize(
    "values",
    [
        (-0.1, 0.0, 0.5, 0.5),
        (0.0, 0.0, 0.0, 0.5),
        (0.6, 0.0, 0.5, 0.5),
        (0.0, 0.6, 0.5, 0.5),
        (math.nan, 0.0, 0.5, 0.5),
        (0.0, 0.0, math.inf, 0.5),
    ],
)
def test_constructor_rejects_invalid_boxes(values):
    with pytest.raises(CoordinateError):
        NormalizedBox(*values)


def test_constructor_accepts_far_edge_within_eps():
    box = NormalizedBox(0.5, 0.5, 0.5 + EPS / 2, 0.5)
    assert box.width > 0.5


def test_edges_on_frame_boundary():
    assert NormalizedBox(0.0, 0.2, 0.5, 0.8).boundary_edges() == {"left", "bottom"}
    assert NormalizedBox(0.1, 0.1, 0.5, 0.5).boundary_edges() == set()
    assert NormalizedBox(0.5, 0.0, 0.5, 1.0).boundary_edges() == {
        "top",
        "right",
        "bottom",
    }
