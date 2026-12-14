"""R10.1: no read or write of "bounding box" associations is left in the app."""

from pathlib import Path

import pytest

SOURCES = sorted((Path(__file__).parents[1] / "src" / "vars_gridview").rglob("*.py"))

LEGACY = [
    '"bounding box"',  # the association link name
    "'bounding box'",
    "link_value",
    "to_concept",
    "BoundingBoxAssociation",
    "/associations",
    '"/query/',  # the annotation query view (not /localizations/query/)
    "'/query/",
]


def test_sources_found():
    assert len(SOURCES) > 50


@pytest.mark.parametrize("marker", LEGACY)
def test_no_legacy_box_code(marker):
    hits = [
        f"{path.relative_to(path.parents[3])}:{n}"
        for path in SOURCES
        for n, line in enumerate(path.read_text().splitlines(), 1)
        if marker in line
    ]
    assert hits == []
