from __future__ import annotations

import json

import pytest

from vars_gridview.services.skips import repair_box


@pytest.mark.parametrize(
    ("box", "fixed"),
    [
        ({"x": -5, "y": 3, "width": 20, "height": 10}, (0, 3, 15, 10)),
        ({"x": 1.4, "y": 2.6, "width": 9.5, "height": 4}, (1, 3, 10, 4)),
        ({"x": 4, "y": -2.2, "width": "7", "height": 6}, (4, 0, 7, 4)),
    ],
)
def test_repairs_rounding_and_edge_overhang(box, fixed) -> None:
    out = repair_box(json.dumps({**box, "verifier": "kevin"}))
    assert (out["x"], out["y"], out["width"], out["height"]) == fixed
    assert out["verifier"] == "kevin"


@pytest.mark.parametrize(
    "link_value",
    [
        "not json",
        json.dumps({"x": 1, "y": 1, "width": 5}),  # missing height
        json.dumps({"x": -20, "y": 0, "width": 10, "height": 5}),  # nothing left
        json.dumps({"x": 1, "y": 1, "width": 5, "height": 5}),  # already fine
        json.dumps({"x": "a", "y": 1, "width": 5, "height": 5}),
    ],
)
def test_leaves_what_it_cannot_fix_safely(link_value) -> None:
    assert repair_box(link_value) is None
