from __future__ import annotations

from types import SimpleNamespace

import pytest

from vars_gridview.ui.mosaic.mosaic_view import (
    MosaicView,
    MosaicVisibilityFilters,
    association_confidence,
)


def _tile(confidence: object, label: str = "fish", **flags: bool) -> SimpleNamespace:
    association = SimpleNamespace(
        confidence=confidence,
        text_label=label,
        verified=False,
        is_training=False,
        truncated=flags.get("truncated", False),
        difficult=flags.get("difficult", False),
    )
    return SimpleNamespace(association=association)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (0.71, 0.71),
        (1.0, 1.0),
        (0, 0.0),
        (71.0, None),  # no percent heuristic: confidence is 0-1 (R8.1)
        (None, None),
        ("n/a", None),
        (float("nan"), None),
        (-3, None),
        (True, None),
    ],
)
def test_association_confidence_is_a_fraction(
    raw: object, expected: float | None
) -> None:
    value = association_confidence(_tile(raw).association)
    assert value == (None if expected is None else pytest.approx(expected))


def _shown(tiles, **filters) -> list:
    result = MosaicView.apply_filters(
        all_widgets=tiles, filters=MosaicVisibilityFilters(**filters)
    )
    return result.visible


def test_confidence_range() -> None:
    tiles = [_tile(c) for c in (0.2, 0.55, 0.71, 0.98)]

    def shown(lo: float, hi: float) -> list[float]:
        visible = _shown(tiles, min_confidence=lo, max_confidence=hi)
        return [t.association.confidence for t in visible]

    assert shown(0.0, 1.0) == [0.2, 0.55, 0.71, 0.98]
    assert shown(0.5, 0.8) == [0.55, 0.71]


def test_hide_truncated_and_difficult() -> None:
    plain, cut, hard = (
        _tile(0.5),
        _tile(0.5, truncated=True),
        _tile(0.5, difficult=True),
    )
    tiles = [plain, cut, hard]
    assert _shown(tiles, hide_truncated=True) == [plain, hard]
    assert _shown(tiles, hide_difficult=True) == [plain, cut]


def test_narrowed_range_hides_and_counts_boxes_without_confidence() -> None:
    drawn = _tile(None, label="crab")  # human-drawn: no confidence
    result = MosaicView.apply_filters(
        all_widgets=[drawn, _tile(0.9)],
        filters=MosaicVisibilityFilters(min_confidence=0.5),
    )
    assert drawn not in result.visible and result.hidden_by_confidence == {"crab": 1}
