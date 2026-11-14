"""The activity log: who changed which boxes, kept for everyone."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from test_server import HEADERS, A, B, _post, _query, _signed_in, _World

from vars_gridview.server.activity import Activity
from vars_gridview.server.userdata import UserData


@pytest.fixture
def world() -> _World:
    return _World()


def _log(client, **params) -> dict:
    response = client.get("/api/activity", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_edits_are_logged_with_their_boxes(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    _post(client, "/api/localizations/verify", {"uuids": [A, B], "verified": True})
    done = _post(
        client, "/api/localizations/label", {"uuids": [A], "concept": "Nanomia"}
    )
    _post(client, f"/api/history/{done['change']}/undo")

    entries = _log(client)["entries"]
    assert [(e["action"], e["detail"]) for e in entries] == [
        ("undo", "edit"),
        ("label", "Nanomia"),
        ("verify", ""),
    ]
    assert sorted(entries[2]["boxes"]) == [A, B]
    assert entries[1]["boxes"] == [A]
    assert {e["username"] for e in entries} == {"kevin"}


def test_nothing_changed_is_not_logged(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)
    _post(client, "/api/localizations/training", {"uuids": [A], "training": False})
    assert _log(client)["entries"] == []


def test_log_is_shared_and_filters_by_user_and_action(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)
    _post(client, "/api/localizations/verify", {"uuids": [A], "verified": True})

    other = TestClient(client.app)
    other.post(
        "/api/session",
        json={"username": "brian", "password": "secret"},
        headers=HEADERS,
    )
    _query(other, limit=10)
    _post(other, "/api/localizations/training", {"uuids": [B], "training": True})

    page = _log(other, username="kevin")
    assert [e["action"] for e in page["entries"]] == ["verify"]
    assert page["users"] == ["brian", "kevin"]
    assert [e["username"] for e in _log(client, action="train")["entries"]] == ["brian"]
    assert _log(client, since="2999-01-01T00:00:00")["entries"] == []
    assert client.get("/api/activity", params={"action": "nope"}).status_code == 422


def test_sign_off_and_groups_are_logged(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]
    client.put(
        f"/api/coverage/frames/{a['source_id']}",
        json={"concepts": ["Nanomia"]},
        headers=HEADERS,
    )
    _post(client, "/api/localizations/population", {"uuids": [A], "value": "999"})

    entries = _log(client)["entries"]
    assert [(e["action"], e["detail"]) for e in entries] == [
        ("group", "999"),
        ("sign-off", "Nanomia"),
    ]
    # A negative still opens the frame it was about.
    assert sorted(entries[1]["boxes"]) == [A, B]


def test_store_orders_newest_first_and_skips_empty() -> None:
    log = Activity(UserData(None))
    log.add("kevin", "verify", ["b1", "b1", "b2"])
    log.add("kevin", "verify", [])
    log.add("susan", "label", ["b3"], "Nanomia")

    entries = log.find()

    assert [(e.username, e.boxes) for e in entries] == [
        ("susan", ["b3"]),
        ("kevin", ["b1", "b2"]),
    ]
    assert [e.action for e in log.find(actions=["verify"], limit=5)] == ["verify"]
