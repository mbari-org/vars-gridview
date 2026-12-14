"""BoundingBoxLocalization: typed record, frame binding, mutations and dirty state."""

from datetime import datetime, timezone
from uuid import UUID

import pytest

from vars_gridview.lib.annotation.coordinates import CoordinateError
from vars_gridview.lib.annotation.localization import (
    BoundingBoxLocalization,
    FrameSize,
    LocalizationRecord,
)
from vars_gridview.lib.annotation.observation import Observation

LOC = UUID("6f1c2a52-8d0e-4b1f-9a77-3c5e0d7b1a10")
OBS = UUID("0b8d7c9e-41a2-4f6b-8e35-2d9a6c1f4e77")
NOW = datetime(2026, 12, 14, 18, 30, 0, 123000, tzinfo=timezone.utc)


def _record(**changes) -> LocalizationRecord:
    data = {
        "localization_type": "bounding_box",
        "x": 0.25,
        "y": 0.25,
        "width": 0.5,
        "height": 0.25,
        "generator": "yolo-v11",
        "confidence": 0.87,
        "observer": "brian",
        "uuid": str(LOC),
        "observation_uuid": str(OBS),
        "last_updated_time": "2026-10-29T20:15:42.318Z",
    }
    data.update(changes)
    return LocalizationRecord.model_validate(data)


def _box(frame=(1920, 1080), **changes) -> BoundingBoxLocalization:
    observation = Observation(
        uuid=OBS,
        concept="Grimpoteuthis",
        observer="kevin",
        group="ROV",
        imaged_moment_uuid=UUID(int=1),
    )
    return BoundingBoxLocalization(
        _record(**changes), observation, FrameSize(*frame), clock=lambda: NOW
    )


def test_record_parses_server_json_and_naive_view_timestamps():
    record = _record(last_updated_time=None)
    assert record.uuid == LOC
    assert record.part is None and record.training is False
    row = _record().model_dump(exclude={"last_updated_time"})
    row["last_updated_timestamp"] = "2026-10-29 20:15:42.318"
    view = LocalizationRecord.model_validate(row)
    assert view.last_updated_time == datetime(
        2026, 10, 29, 20, 15, 42, 318000, tzinfo=timezone.utc
    )


def test_payload_is_the_full_record_with_the_token():
    payload = _box().record.to_payload()
    assert payload == {
        "localization_type": "bounding_box",
        "x": 0.25,
        "y": 0.25,
        "width": 0.5,
        "height": 0.25,
        "generator": "yolo-v11",
        "confidence": 0.87,
        "observer": "brian",
        "training": False,
        "truncated": False,
        "difficult": False,
        "last_updated_timestamp": "2026-10-29T20:15:42.318Z",
    }


def test_pixels_follow_frame_binding_and_rebind():
    box = _box()
    assert box.box == (480, 270, 1440, 540)
    assert (box.width, box.height) == (960, 270)
    box.rebind_frame(FrameSize(960, 540))
    assert box.box == (240, 135, 720, 270)
    assert box.normalized.x == 0.25
    assert box.pixels_for(100, 100).width == 50.0
    assert not box.dirty_localization


def test_set_pixel_box_normalizes_and_marks_dirty_only_on_change():
    box = _box()
    box.set_pixel_box(480, 270, 960, 270)
    assert not box.dirty_localization
    box.set_pixel_box(500, 270, 960, 270)
    assert box.dirty_localization
    assert box.box == (500, 270, 1460, 540)
    assert box.record.x == 500 / 1920


def test_set_pixel_box_rejects_empty_box():
    with pytest.raises(CoordinateError):
        _box().set_pixel_box(10, 10, 0, 10)


def test_edit_to_boundary_sets_truncated():
    box = _box()
    box.set_pixel_box(0, 270, 960, 270)
    assert box.truncated


def test_box_already_on_boundary_is_not_newly_truncated():
    box = _box(x=0.0)
    box.set_pixel_box(0, 300, 960, 270)
    assert not box.truncated


def test_move_inside_keeps_truncated():
    box = _box(truncated=True, x=0.0)
    box.set_pixel_box(100, 270, 960, 270)
    assert box.truncated


def test_verify_sets_timestamp_unverify_clears():
    box = _box()
    box.verify("kwalz")
    assert box.verifier == "kwalz" and box.verified
    assert box.verification_timestamp == NOW
    assert box.dirty_localization
    box.unverify()
    assert box.verifier is None and box.verification_timestamp is None


def test_verify_again_by_same_user_is_a_no_op():
    box = _box(verifier="kwalz", verification_timestamp="2026-01-01T00:00:00Z")
    box.verify("kwalz")
    assert not box.dirty_localization


def test_move_keeps_verification():
    box = _box(verifier="kwalz", verification_timestamp="2026-01-01T00:00:00Z")
    box.set_pixel_box(500, 270, 960, 270)
    assert box.verifier == "kwalz"
    assert box.verification_timestamp == datetime(2026, 1, 1, tzinfo=timezone.utc)


def test_relabel_verifies_and_dirties_concept():
    box = _box(verifier="kwalz", verification_timestamp="2026-01-01T00:00:00Z")
    box.set_verified_concept("Octopoda", None, "kwalz")
    assert box.concept == "Octopoda"
    assert box.dirty_concept
    assert box.verification_timestamp == NOW


def test_part_self_maps_to_none():
    box = _box(part="tentacle")
    assert box.part == "tentacle"
    assert box.text_label == "Grimpoteuthis tentacle"
    box.set_concept(None, "self")
    assert box.record.part is None
    assert box.part == "self"
    assert box.text_label == "Grimpoteuthis"
    assert box.dirty_localization


def test_training_flag():
    box = _box()
    box.mark_for_training()
    assert box.is_training and box.dirty_localization
    box.unmark_for_training()
    assert not box.is_training


def test_truncated_difficult():
    box = _box()
    box.set_truncated(True)
    box.set_difficult(True)
    assert box.truncated and box.difficult
    assert box.record.to_payload()["difficult"] is True


def test_apply_server_record_replaces_and_clears_dirty():
    box = _box()
    box.verify("kwalz")
    box.apply_server_record(_record(x=0.5, last_updated_time="2026-12-14T00:00:00Z"))
    assert not box.dirty_localization
    assert box.record.x == 0.5
    assert box.verifier is None


def test_info_fields():
    info = _box(part="arm").info()
    assert info["Type"] == "bounding_box"
    assert info["Localization UUID"] == str(LOC)
    assert info["Pixels"] == "x=480 y=270 w=960 h=270 in 1920x1080"
    assert info["Generator"] == "yolo-v11"
    assert info["Part"] == "arm"
    assert info["Training"] == "no"
    assert "Verifier" in info and "Last updated" in info


def test_flags_and_flagged_label():
    from fake_media import make_localization

    box = make_localization(concept="Pyrosoma")
    assert box.flags == [] and box.flagged_label == "Pyrosoma"
    box.set_truncated(True)
    box.set_difficult(True)
    assert box.flags == ["truncated", "difficult"]
    assert box.flagged_label == "Pyrosoma (truncated, difficult)"


def test_relabel_of_a_dirty_box_refreshes_the_verification():
    clock = iter(
        [
            datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc),
            datetime(2026, 12, 14, 12, 5, tzinfo=timezone.utc),
        ]
    )
    loc = _box()
    loc._clock = lambda: next(clock)
    loc.set_verified_concept("Salpida", None, "brian")
    first = loc.verification_timestamp
    loc.set_verified_concept("Munida", None, "brian")  # still dirty, same verifier
    assert loc.verification_timestamp > first
    loc.set_verified_concept("Munida", None, "brian")  # no change: kept
    assert loc.verification_timestamp > first
