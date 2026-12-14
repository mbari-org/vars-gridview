"""Localization query: narrow request, constraint rewriting, row parsing."""

from datetime import datetime, timezone
from uuid import UUID

import pytest

from vars_gridview.lib.m3.query import QueryConstraint
from vars_gridview.services.localization_query import (
    PAGE_COLUMNS,
    LocalizationRow,
    NothingMatches,
    build_request,
    rewrite_constraints,
)

VR1, VR2, VR3 = (str(UUID(int=n)) for n in (1, 2, 3))
IM1 = str(UUID(int=11))


class _Resolver:
    def __init__(self):
        self.calls = []

    def video_references_for_sequences(self, names):
        self.calls.append(("sequences", sorted(names)))
        return {UUID(VR1), UUID(VR2)}

    def video_references_for_cameras(self, camera_ids):
        self.calls.append(("cameras", sorted(camera_ids)))
        return {UUID(VR2), UUID(VR3)}

    def imaged_moments_for_images(self, uuids):
        self.calls.append(("images", sorted(uuids)))
        return {UUID(IM1)}


def _by_column(constraints):
    return {c.column: c for c in constraints}


def test_request_targets_localization_view_bounding_boxes():
    request = build_request(
        [QueryConstraint("concept", equals="A")], limit=10, offset=20
    )
    assert request.where[0].column == "localization_type"
    assert request.where[0].equals == "bounding_box"
    assert request.order_by == ["index_recorded_timestamp", "localization_uuid"]
    assert (request.limit, request.offset) == (10, 20)


def test_select_is_narrow():
    request = build_request([])
    assert request.select == PAGE_COLUMNS
    for wide in ("link_value", "image_url", "video_uri", "video_sequence_name"):
        assert wide not in request.select


def test_rewrite_sequence_camera_image_and_uuid_constraints():
    resolver = _Resolver()
    out = _by_column(
        rewrite_constraints(
            [
                QueryConstraint("video_sequence_name", in_=["Doc Ricketts 1500"]),
                QueryConstraint("camera_id", equals="Doc Ricketts"),
                QueryConstraint("image_reference_uuid", in_=["ir"]),
                QueryConstraint("association_uuid", in_=["a", "b"]),
                QueryConstraint("concept", equals="Pyrosoma"),
            ],
            resolver,
        )
    )
    assert out["video_reference_uuid"].in_ == [VR2]  # sequence AND camera
    assert out["imaged_moment_uuid"].in_ == [IM1]
    assert out["localization_uuid"].in_ == ["a", "b"]
    assert out["concept"].equals == "Pyrosoma"
    assert set(out) == {
        "video_reference_uuid",
        "imaged_moment_uuid",
        "localization_uuid",
        "concept",
    }


def test_explicit_video_reference_is_intersected():
    out = _by_column(
        rewrite_constraints(
            [
                QueryConstraint("video_sequence_name", equals="s"),
                QueryConstraint("video_reference_uuid", in_=[VR1.upper(), VR3]),
            ],
            _Resolver(),
        )
    )
    assert out["video_reference_uuid"].in_ == [VR1]


def test_nothing_matching_raises():
    with pytest.raises(NothingMatches):
        rewrite_constraints(
            [
                QueryConstraint("video_reference_uuid", equals=VR3),
                QueryConstraint("video_sequence_name", equals="s"),
            ],
            _Resolver(),
        )


def test_like_on_a_resolved_column_is_refused():
    with pytest.raises(ValueError):
        rewrite_constraints(
            [QueryConstraint("video_sequence_name", like="Doc%")], _Resolver()
        )


def test_untouched_constraints_need_no_resolver():
    resolver = _Resolver()
    rewrite_constraints([QueryConstraint("verifier", isnull=False)], resolver)
    assert resolver.calls == []


def test_row_parses_view_values_and_builds_record():
    headers = list(PAGE_COLUMNS)
    values = {
        "localization_uuid": str(UUID(int=5)),
        "observation_uuid": str(UUID(int=6)),
        "imaged_moment_uuid": IM1,
        "video_reference_uuid": VR1,
        "index_recorded_timestamp": "2020-01-01T00:00:00Z",
        "concept": "Pyrosoma",
        "x": "0.25",
        "y": "0.5",
        "width": "0.1",
        "height": "0.2",
        "confidence": "0.5",
        "localization_observer": "brian",
        "verifier": "",
        "training": "true",
        "truncated": "0",
        "difficult": "null",
        "last_updated_timestamp": "2026-10-29 20:15:42.318",
    }
    row = LocalizationRow.parse(headers, [values.get(h, "") for h in headers])
    record = row.record()
    assert record.uuid == UUID(int=5) and record.observer == "brian"
    assert record.training and not record.truncated and not record.difficult
    assert record.verifier is None
    assert record.last_updated_time == datetime(
        2026, 10, 29, 20, 15, 42, 318000, tzinfo=timezone.utc
    )


def test_row_length_mismatch():
    with pytest.raises(ValueError):
        LocalizationRow.parse(["a", "b"], ["1"])


def _row_values(**overrides):
    values = {
        "localization_uuid": str(UUID(int=5)),
        "observation_uuid": str(UUID(int=6)),
        "imaged_moment_uuid": IM1,
        "video_reference_uuid": VR1,
        "x": "0.1",
        "y": "0.2",
        "width": "0.3",
        "height": "0.4",
    }
    values.update(overrides)
    headers = list(PAGE_COLUMNS)
    return headers, [values.get(h, "") for h in headers]


def test_row_null_tokens_and_whitespace_are_missing():
    headers, row = _row_values(
        chief_scientist="null", comment="  ", concept=" Pyrosoma ", depth_meters="NULL"
    )
    parsed = LocalizationRow.parse(headers, row)
    assert parsed.chief_scientist is None and parsed.comment is None
    assert parsed.depth_meters is None and parsed.concept == "Pyrosoma"
    assert parsed.index_recorded_timestamp is None


@pytest.mark.parametrize(
    "overrides",
    [
        {"localization_uuid": "not-a-uuid"},
        {"x": ""},  # coordinates are required
        {"depth_meters": "not-a-number"},
    ],
)
def test_row_invalid_values_raise(overrides):
    headers, row = _row_values(**overrides)
    with pytest.raises(ValueError):
        LocalizationRow.parse(headers, row)


def test_row_invalid_timestamp_names_the_column():
    headers, row = _row_values(verification_timestamp="yesterday")
    with pytest.raises(ValueError, match="Invalid verification_timestamp"):
        LocalizationRow.parse(headers, row)
