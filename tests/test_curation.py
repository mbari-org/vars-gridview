"""Training-set curation routes: whole frames, sign-offs, near-duplicates."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from test_server import (
    HEADERS,
    A,
    B,
    C,
    _point,
    _post,
    _query,
    _signed_in,
    _unit,
    _World,
)

from vars_gridview.server.config import ServerConfig
from vars_gridview.server.coverage import Coverage
from vars_gridview.server.userdata import UserData


@pytest.fixture
def world() -> _World:
    return _World()


def test_boxes_on_several_frames_in_one_request(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]

    frames = _post(
        client, "/api/frames/boxes", {"source_ids": [a["source_id"], "unknown"]}
    )

    assert list(frames) == [a["source_id"]]
    assert sorted(b["uuid"] for b in frames[a["source_id"]]) == [A, B]


def test_sign_off_records_every_box_on_the_frame_for_everyone(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]  # B is on the frame too

    response = client.put(f"/api/coverage/frames/{a['source_id']}", headers=HEADERS)

    assert response.status_code == 200, response.text
    signoff = response.json()
    assert signoff["username"] == "kevin"
    assert sorted(signoff["boxes"]) == [A, B]
    assert signoff["moments"] == [a["imaged_moment_uuid"]]

    other = TestClient(client.app)  # another person, same server
    other.post(
        "/api/session",
        json={"username": "brian", "password": "secret"},
        headers=HEADERS,
    )
    found = _post(other, "/api/coverage/lookup", {"moments": [a["imaged_moment_uuid"]]})
    assert found[a["imaged_moment_uuid"]]["username"] == "kevin"

    export = client.get("/api/coverage/export")
    assert export.status_code == 200
    header, line = export.text.strip().split("\n")
    assert header.startswith("imaged_moment_uuid\t")
    assert line.split("\t")[0] == a["imaged_moment_uuid"]
    assert line.split("\t")[3] == f"{A},{B}"


def test_reopen_removes_the_sign_off(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]
    client.put(f"/api/coverage/frames/{a['source_id']}", headers=HEADERS)

    response = client.delete(f"/api/coverage/frames/{a['source_id']}", headers=HEADERS)

    assert response.status_code == 204
    assert (
        _post(client, "/api/coverage/lookup", {"moments": [a["imaged_moment_uuid"]]})
        == {}
    )


def test_sign_off_of_an_unknown_frame_404(world) -> None:
    client = _signed_in(world)
    assert client.put("/api/coverage/frames/nope", headers=HEADERS).status_code == 404


def test_coverage_store_replaces_a_sign_off() -> None:
    coverage = Coverage(UserData(None))
    coverage.sign(["m1", "m2"], ["b2", "b1"], "kevin")
    coverage.sign(["m1"], ["b1"], "brian")

    found = coverage.lookup(["m1", "m2", "m3"])

    assert set(found) == {"m1", "m2"}
    assert found["m1"].username == "brian"
    assert found["m2"].boxes == ["b1", "b2"]
    assert len(coverage.all()) == 2


def test_near_duplicates_come_from_anywhere_in_vars(world) -> None:
    gone = "00000000-0000-0000-0000-0000000000ee"  # in Qdrant, deleted from VARS
    _point(world, A, _unit(0), "Aegina")
    _point(world, C, _unit(0), "Aegina")
    _point(world, gone, _unit(0), "Aegina")
    _point(world, B, _unit(9), "Aegina")
    client = _signed_in(world)
    _query(client, limit=1)  # only A is loaded

    result = _post(client, "/api/vectors/duplicates", {"uuids": [A], "threshold": 0.95})

    assert [(p["a"], p["b"]) for p in result["pairs"]] == [(A, C)]
    assert result["pairs"][0]["score"] == pytest.approx(1.0)
    # C was not loaded; it comes back ready to show and edit.
    assert [b["uuid"] for b in result["boxes"]] == [C]
    deleted = _post(
        client,
        "/api/localizations/delete",
        {"uuids": [C], "delete_observations": False},
    )
    assert deleted["deleted"] == [C]


def test_given_boxes_are_compared_with_each_other(world) -> None:
    client = _signed_in(world)  # Qdrant is empty; crops are identical
    _query(client, limit=10)

    result = _post(client, "/api/vectors/duplicates", {"uuids": [A, B, C]})

    assert len(result["pairs"]) == 3
    assert result["boxes"] == []


def test_config_default_keeps_sign_offs_in_memory() -> None:
    assert ServerConfig().db_path is None
