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


def _sign(client, source_id: str, *concepts: str):
    return client.put(
        f"/api/coverage/frames/{source_id}",
        json={"concepts": list(concepts)},
        headers=HEADERS,
    )


def test_sign_off_records_the_class_boxes_for_everyone(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]  # B is on the frame too
    moment = a["imaged_moment_uuid"]

    response = _sign(client, a["source_id"], "Aegina", "Nanomia")

    assert response.status_code == 200, response.text
    aegina, nanomia = response.json()
    assert (aegina["concept"], aegina["username"]) == ("Aegina", "kevin")
    assert sorted(aegina["boxes"]) == [A, B]
    assert aegina["moments"] == [moment]
    # Checked and absent: a negative.
    assert (nanomia["concept"], nanomia["boxes"]) == ("Nanomia", [])

    other = TestClient(client.app)  # another person, same server
    other.post(
        "/api/session",
        json={"username": "brian", "password": "secret"},
        headers=HEADERS,
    )
    found = _post(other, "/api/coverage/lookup", {"moments": [moment]})
    assert [s["concept"] for s in found[moment]] == ["Aegina", "Nanomia"]

    export = client.get("/api/coverage/export")
    assert export.status_code == 200
    header, *lines = export.text.rstrip("\n").split("\n")
    assert header.split("\t") == [
        "imaged_moment_uuid",
        "concept",
        "status",
        "signed_off_by",
        "signed_off_at",
        "association_uuids",
    ]
    rows = {line.split("\t")[1]: line.split("\t") for line in lines}
    assert rows["Aegina"][0] == moment
    assert rows["Aegina"][2] == "exhaustive"
    assert rows["Aegina"][5] == f"{A},{B}"
    assert rows["Nanomia"][2] == "negative"
    assert rows["Nanomia"][5] == ""


def test_sign_off_takes_exact_concepts_only(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]

    response = _sign(client, a["source_id"], "aegina")

    assert response.status_code == 422
    assert (
        _post(client, "/api/coverage/lookup", {"moments": [a["imaged_moment_uuid"]]})
        == {}
    )


def test_reopen_removes_only_the_named_classes(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]
    _sign(client, a["source_id"], "Aegina", "Nanomia")

    response = client.delete(
        f"/api/coverage/frames/{a['source_id']}",
        params={"concept": ["Nanomia"]},
        headers=HEADERS,
    )

    assert response.status_code == 204
    found = _post(
        client, "/api/coverage/lookup", {"moments": [a["imaged_moment_uuid"]]}
    )
    assert [s["concept"] for s in found[a["imaged_moment_uuid"]]] == ["Aegina"]


def test_sign_off_of_an_unknown_frame_404(world) -> None:
    client = _signed_in(world)
    assert _sign(client, "nope", "Aegina").status_code == 404


def test_coverage_store_replaces_a_sign_off_per_class() -> None:
    coverage = Coverage(UserData(None))
    coverage.sign(["m1", "m2"], "Aegina", ["b2", "b1"], "kevin")
    coverage.sign(["m1"], "Nanomia", [], "kevin")
    coverage.sign(["m1"], "Aegina", ["b1"], "brian")

    found = coverage.lookup(["m1", "m2", "m3"])

    assert set(found) == {"m1", "m2"}
    assert [(s.concept, s.username) for s in found["m1"]] == [
        ("Aegina", "brian"),
        ("Nanomia", "kevin"),
    ]
    assert found["m1"][1].negative
    assert found["m2"][0].boxes == ["b1", "b2"]
    assert len(coverage.all()) == 3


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


def _coverage_query(client, column: str, *concepts: str) -> dict:
    return _query(
        client, limit=10, constraints=[{"column": column, "in": list(concepts)}]
    )


def test_query_for_frames_signed_off_for_classes(world) -> None:
    client = _signed_in(world)
    page = _query(client, limit=10)["localizations"]
    a = next(x for x in page if x["uuid"] == A)
    assert _coverage_query(client, "signed_off_for", "Aegina")["total"] == 0

    _sign(client, a["source_id"], "Aegina", "Nanomia")

    found = _coverage_query(client, "signed_off_for", "Aegina", "Nanomia")
    assert sorted(x["uuid"] for x in found["localizations"]) == [A, B]
    # Signed off for both, not for this one too.
    both = _coverage_query(client, "signed_off_for", "Aegina", "Physonectae")
    assert both["total"] == 0


def test_query_leaves_out_frames_signed_off_unless_changed(world) -> None:
    client = _signed_in(world)
    page = _query(client, limit=10)["localizations"]
    a = next(x for x in page if x["uuid"] == A)
    _sign(client, a["source_id"], "Aegina")

    todo = _coverage_query(client, "not_signed_off_for", "Aegina")
    assert [x["uuid"] for x in todo["localizations"]] == [C]
    assert todo["covered"] == 2
    # Not signed off for every class asked about: still to do.
    mixed = _coverage_query(client, "not_signed_off_for", "Aegina", "Nanomia")
    assert mixed["covered"] == 0

    # A new Aegina box on the frame reopens it.
    _post(
        client,
        "/api/localizations",
        {
            "source_id": a["source_id"],
            "box": {"x": 1, "y": 1, "width": 5, "height": 5},
            "concept": "Aegina",
            "part": None,
        },
    )
    again = _coverage_query(client, "not_signed_off_for", "Aegina")
    assert again["covered"] == 0
    assert len(again["localizations"]) == 4


def _population(client) -> dict[str, str | None]:
    return {
        x["uuid"]: x["population"] for x in _query(client, limit=10)["localizations"]
    }


def test_population_marks_a_crowd_box_and_undoes(world) -> None:
    client = _signed_in(world)
    assert set(_population(client).values()) == {None}

    done = _post(
        client, "/api/localizations/population", {"uuids": [A], "value": "999"}
    )

    assert list(done["populations"].values()) == ["999"]
    assert _population(client)[A] == "999"
    assert _population(client)[B] is None  # its own observation
    # A count replaces "a bunch" rather than adding a second association.
    _post(client, "/api/localizations/population", {"uuids": [A], "value": "12"})
    assert _population(client)[A] == "12"

    undone = _post(client, f"/api/history/{done['change']}/undo")
    assert list(undone["populations"].values()) == [None]
    assert _population(client)[A] is None


def test_boxes_carry_identity_and_group_from_one_lookup(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)
    linked = _post(client, "/api/localizations/identity", {"uuids": [A], "value": "7"})
    _post(client, "/api/localizations/population", {"uuids": [A], "value": "999"})

    page = {x["uuid"]: x for x in _query(client, limit=10)["localizations"]}

    assert (page[A]["identity"], page[A]["population"]) == ("7", "999")
    assert (page[B]["identity"], page[B]["population"]) == (None, None)
    _post(client, f"/api/history/{linked['change']}/undo")
    page = {x["uuid"]: x for x in _query(client, limit=10)["localizations"]}
    assert (page[A]["identity"], page[A]["population"]) == (None, "999")


def test_population_takes_a_count_only(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)
    response = client.post(
        "/api/localizations/population",
        json={"uuids": [A], "value": "lots"},
        headers=HEADERS,
    )
    assert response.status_code == 422


def test_balance_counts_training_boxes_per_concept(world) -> None:
    client = _signed_in(world)
    page = _query(client, limit=10)["localizations"]
    a = next(x for x in page if x["uuid"] == A)
    _post(client, "/api/localizations/training", {"uuids": [A, B, C], "training": True})
    _post(client, "/api/localizations/verify", {"uuids": [A], "verified": True})
    _post(client, "/api/localizations/label", {"uuids": [C], "concept": "Nanomia"})
    signed = _sign(client, a["source_id"], "Aegina", "Bathochordaeus")
    assert signed.status_code == 200, signed.text

    rows = {r["concept"]: r for r in _post(client, "/api/balance", {})}

    assert rows["Aegina"] == {
        "concept": "Aegina",
        "training": 2,
        "verified": 1,
        "exhaustive": 1,
        "negative": 0,
    }
    assert (rows["Nanomia"]["training"], rows["Nanomia"]["exhaustive"]) == (1, 0)
    # Checked for, none there, nothing in training.
    batho = rows["Bathochordaeus"]
    assert (batho["training"], batho["negative"]) == (0, 1)

    scoped = _post(
        client,
        "/api/balance",
        {"constraints": [{"column": "concept", "equals": "Nanomia"}]},
    )
    assert [r["concept"] for r in scoped] == ["Nanomia"]
