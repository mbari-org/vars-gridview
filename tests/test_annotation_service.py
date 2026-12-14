"""AnnotationService writes localizations whole, with a token, and reports outcomes."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID

import pytest
import requests

from vars_gridview.lib.annotation.localization import (
    BoundingBoxLocalization,
    FrameSize,
    LocalizationRecord,
)
from vars_gridview.lib.annotation.observation import Observation
from vars_gridview.services.annotation_service import AnnotationService, SaveOutcome

OBS = UUID(int=1)
LOC = UUID(int=2)
TOKEN = datetime(2026, 10, 29, 20, 15, 42, 318000, tzinfo=timezone.utc)
NOW = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)


class _Response:
    def __init__(self, status: int = 200, body=None) -> None:
        self.status_code = status
        self._body = body

    def json(self):
        return self._body

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")


class _Client:
    """Records calls; answers from queued responses (default 200 echo)."""

    def __init__(self, **responses) -> None:
        self.calls: list[tuple] = []
        self.responses = responses

    def _answer(self, name, default):
        queued = self.responses.get(name)
        return queued.pop(0) if queued else default

    def update_observation(self, uuid, data):
        self.calls.append(("update_observation", uuid, data))
        return self._answer("update_observation", _Response(200, {}))

    def put_localization(self, obs, kind, payload):
        self.calls.append(("put_localization", obs, kind, payload))
        stored = {**payload, "uuid": str(LOC), "observation_uuid": obs}
        stored["last_updated_time"] = "2026-12-14T12:00:01.500Z"
        stored.pop("last_updated_timestamp", None)
        return self._answer("put_localization", _Response(200, stored))

    def delete_localization(self, obs, kind):
        self.calls.append(("delete_localization", obs, kind))
        return self._answer("delete_localization", _Response(204))

    def get_observation(self, uuid):
        self.calls.append(("get_observation", uuid))
        return self._answer("get_observation", _Response(200, {}))

    def delete_observation(self, uuid):
        self.calls.append(("delete_observation", uuid))
        return _Response(204)


def _loc(**fields) -> BoundingBoxLocalization:
    record = LocalizationRecord(
        uuid=LOC,
        observation_uuid=OBS,
        x=0.1,
        y=0.2,
        width=0.3,
        height=0.4,
        generator="yolo",
        confidence=0.9,
        last_updated_time=TOKEN,
        **fields,
    )
    observation = Observation(
        uuid=OBS,
        concept="Pyrosoma",
        observer="kb",
        group="",
        imaged_moment_uuid=UUID(int=3),
    )
    return BoundingBoxLocalization(
        record, observation, FrameSize(1000, 1000), clock=lambda: NOW
    )


def _service(client) -> AnnotationService:
    return AnnotationService(client, default_observer="annotator")


def test_nothing_dirty_is_unchanged():
    client = _Client()
    assert _service(client).push_changes(_loc()) is SaveOutcome.UNCHANGED
    assert client.calls == []


def test_put_full_record_with_token():
    client = _Client()
    loc = _loc()
    loc.set_truncated(True)
    assert _service(client).push_changes(loc) is SaveOutcome.SAVED
    ((name, obs, kind, payload),) = client.calls
    assert (name, obs, kind) == ("put_localization", str(OBS), "bounding_box")
    # The whole record goes, so the server clears nothing we keep.
    assert payload["generator"] == "yolo" and payload["confidence"] == 0.9
    assert payload["truncated"] is True and payload["x"] == 0.1
    assert payload["last_updated_timestamp"] == "2026-10-29T20:15:42.318Z"
    assert "uuid" not in payload and "observation_uuid" not in payload


def test_response_replaces_record_and_clears_dirty():
    loc = _loc()
    loc.set_difficult(True)
    _service(_Client()).push_changes(loc)
    assert not loc.dirty
    assert loc.record.last_updated_time == datetime(
        2026, 12, 14, 12, 0, 1, 500000, tzinfo=timezone.utc
    )


def test_concept_goes_to_the_observation_only():
    client = _Client()
    loc = _loc()
    loc.set_concept("Salpida", None)
    assert _service(client).push_changes(loc, observer="brian") is SaveOutcome.SAVED
    assert client.calls == [
        ("update_observation", str(OBS), {"concept": "Salpida", "observer": "brian"})
    ]
    assert not loc.dirty


def test_verified_relabel_writes_localization_then_observation():
    client = _Client()
    loc = _loc()
    loc.set_verified_concept("Salpida", "self", "brian")
    _service(client).push_changes(loc)
    assert [c[0] for c in client.calls] == ["put_localization", "update_observation"]
    payload = client.calls[0][3]
    assert payload["verifier"] == "brian"
    assert payload["verification_timestamp"] == "2026-12-14T12:00:00.000Z"
    assert "part" not in payload  # "self" is stored as null


def test_409_reloads_current():
    current = {
        "uuid": str(LOC),
        "observation_uuid": str(OBS),
        "localization_type": "bounding_box",
        "x": 0.5,
        "y": 0.5,
        "width": 0.1,
        "height": 0.1,
        "verifier": "someone",
        "last_updated_time": "2026-12-14T11:59:00Z",
    }
    client = _Client(put_localization=[_Response(409, {"current": current})])
    loc = _loc()
    loc.set_pixel_box(0, 0, 10, 10)
    assert _service(client).push_changes(loc) is SaveOutcome.RELOADED
    assert not loc.dirty and not loc.deleted
    assert loc.verifier == "someone" and loc.box == (500, 500, 600, 600)


def test_409_drops_the_concept_edit_too():
    current = {
        "uuid": str(LOC),
        "observation_uuid": str(OBS),
        "localization_type": "bounding_box",
        "x": 0.5,
        "y": 0.5,
        "width": 0.1,
        "height": 0.1,
        "last_updated_time": "2026-12-14T11:59:00Z",
    }
    client = _Client(put_localization=[_Response(409, {"current": current})])
    loc = _loc()
    before = loc.concept
    loc.set_verified_concept("Salpida", None, "brian")
    assert _service(client).push_changes(loc) is SaveOutcome.RELOADED
    assert [c[0] for c in client.calls] == ["put_localization"]  # nothing half saved
    assert loc.concept == before and not loc.dirty and loc.verifier is None


@pytest.mark.parametrize("call", ["update_observation", "put_localization"])
def test_404_marks_gone(call):
    client = _Client(**{call: [_Response(404)]})
    loc = _loc()
    loc.set_concept("Salpida", None)
    loc.set_difficult(True)
    assert _service(client).push_changes(loc) is SaveOutcome.GONE
    assert loc.deleted
    assert _service(client).push_changes(loc) is SaveOutcome.UNCHANGED


def test_failed_write_raises_and_stays_dirty():
    client = _Client(put_localization=[_Response(500)])
    loc = _loc()
    loc.set_concept("Salpida", None)
    loc.set_difficult(True)
    with pytest.raises(requests.HTTPError):
        _service(client).push_changes(loc)
    assert loc.dirty_localization and loc.dirty_concept  # both retried next save
    assert [c[0] for c in client.calls] == ["put_localization"]


def test_delete_localization():
    client = _Client(delete_localization=[_Response(204), _Response(404)])
    service = _service(client)
    loc = _loc()
    assert service.delete_localization(loc) is SaveOutcome.SAVED and loc.deleted
    assert client.calls == [("delete_localization", str(OBS), "bounding_box")]
    assert service.delete_localization(_loc()) is SaveOutcome.GONE


def test_failed_delete_leaves_the_box():
    loc = _loc()
    with pytest.raises(requests.HTTPError):
        _service(_Client(delete_localization=[_Response(500)])).delete_localization(loc)
    assert not loc.deleted


def test_observation_dependents():
    body = {
        "associations": [{"uuid": str(UUID(int=7))}],
        "localizations": [{"uuid": str(LOC)}],
    }
    client = _Client(get_observation=[_Response(200, body)])
    assert _service(client).observation_dependents(OBS) == ({UUID(int=7)}, {LOC})


def test_save_report_and_notice():
    from vars_gridview.services.annotation_service import SaveReport, reload_notice

    report = SaveReport()
    a, b = _loc(), _loc()
    report.add(a, SaveOutcome.SAVED)
    assert not report
    report.add(a, SaveOutcome.RELOADED)
    report.add(b, SaveOutcome.GONE)
    assert report.reloaded == [a] and report.gone == [b]
    assert reload_notice(0, 0) is None
    assert reload_notice(3, 1) == (
        "3 boxes were changed by someone else and reloaded; "
        "1 box was deleted by someone else. Your edits to them were not saved."
    )


def test_response_without_its_key_still_applies():
    """A PUT answer may omit the key it was addressed by."""

    class _Sparse(_Client):
        def put_localization(self, obs, kind, payload):
            super().put_localization(obs, kind, payload)
            body = {**payload, "uuid": str(LOC)}
            body.pop("observation_uuid", None)
            body.pop("localization_type", None)
            return _Response(200, body)

    loc = _loc()
    loc.set_difficult(True)
    assert _service(_Sparse()).push_changes(loc) is SaveOutcome.SAVED
    assert not loc.dirty and loc.record.observation_uuid == OBS
