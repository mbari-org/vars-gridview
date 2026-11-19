from __future__ import annotations

import sqlite3

import pytest
from fastapi.testclient import TestClient
from test_server import HEADERS, _login

from vars_gridview.server.app import create_app
from vars_gridview.server.config import ServerConfig
from vars_gridview.server.userdata import (
    RECENT_LIMIT,
    QueryNotFound,
    UserData,
    fingerprint,
)

D = "https://m3.example.org/config"
BODY = {"filters": [{"kind": "concept", "values": ["Aegina"]}], "page_size": 500}


@pytest.fixture
def world() -> TestClient:
    return TestClient(
        create_app(
            ServerConfig(db_path=None, embeddings_url="", qdrant_url=""), login=_login
        )
    )


def _signed_in(app: TestClient, user: str = "kevin") -> TestClient:
    client = TestClient(app.app)
    response = client.post(
        "/api/session", json={"username": user, "password": "right"}, headers=HEADERS
    )
    assert response.status_code == 200
    return client


@pytest.fixture
def data() -> UserData:
    return UserData()


def test_fingerprint_ignores_page_size() -> None:
    assert fingerprint(BODY) == fingerprint({**BODY, "page_size": 10})
    assert fingerprint(BODY) != fingerprint({**BODY, "filters": []})


def test_saved_queries_belong_to_their_user(data) -> None:
    (q,) = data.save_queries(D, "kevin", [("Jellies", "", BODY)])

    assert [s.name for s in data.queries(D, "kevin")[0]] == ["Jellies"]
    assert data.queries(D, "brian") == ([], [])
    with pytest.raises(QueryNotFound):
        data.delete_query(D, "brian", q.id)
    with pytest.raises(QueryNotFound):
        data.update_query(D, "brian", q.id, name="Mine now")


def test_reorder_and_append(data) -> None:
    a, _b, c = data.save_queries(D, "k", [(n, "", BODY) for n in "abc"])
    data.reorder(D, "k", [c.id, a.id])
    data.save_queries(D, "k", [("d", "", BODY)])

    assert [q.name for q in data.queries(D, "k")[0]] == ["c", "a", "b", "d"]


def test_runs_dedupe_recent_and_count_on_saved(data) -> None:
    data.save_queries(D, "k", [("Jellies", "", BODY)])
    first = data.record_run(D, "k", BODY)
    again = data.record_run(D, "k", {**BODY, "page_size": 2000})

    saved_now, recent = data.queries(D, "k")
    assert first.id == again.id
    assert [r.run_count for r in recent] == [2]
    assert recent[0].body["page_size"] == 2000
    assert saved_now[0].run_count == 2 and saved_now[0].last_run_at


def test_recent_is_capped(data) -> None:
    for i in range(RECENT_LIMIT + 5):
        data.record_run(D, "k", {"filters": [{"kind": "concept", "values": [str(i)]}]})

    assert len(data.queries(D, "k")[1]) == RECENT_LIMIT


def test_naming_a_recent_query_saves_it(data) -> None:
    recent = data.record_run(D, "k", BODY)
    saved = data.update_query(D, "k", recent.id, name="Keep")

    assert saved.kind == "saved"
    assert data.queries(D, "k")[1] == []


def test_prefs_merge_and_remove(data) -> None:
    data.set_prefs("k", {"neighbors": 25, "favorites": [{"concept": "Aegina"}]})
    assert data.set_prefs("k", {"neighbors": None, "labelSize": 14}) == {
        "favorites": [{"concept": "Aegina"}],
        "labelSize": 14,
    }
    assert data.prefs("other") == {}


def test_data_survives_a_restart(tmp_path) -> None:
    path = tmp_path / "sub" / "gridview.db"
    first = UserData(path)
    first.save_queries(D, "k", [("Jellies", "note", BODY)])
    first.set_prefs("k", {"neighbors": 9})
    first.close()

    again = UserData(path)
    assert again.queries(D, "k")[0][0].description == "note"
    assert again.prefs("k") == {"neighbors": 9}


def test_query_routes(world) -> None:
    client = _signed_in(world)
    doc = {
        "filters": [{"kind": "concept", "values": ["Aegina"]}],
        "vector": {"model": "siglip2", "text": "a red jelly"},
        "page_size": 500,
    }

    saved = client.post(
        "/api/me/queries", json={"name": "Red", "body": doc}, headers=HEADERS
    ).json()
    assert saved["body"]["vector"]["text"] == "a red jelly"
    assert saved["body"]["filters"][0]["values"] == ["Aegina"]
    imported = client.post(
        "/api/me/queries/import",
        json={"queries": [{"name": "A", "body": {}}, {"name": "B", "body": {}}]},
        headers=HEADERS,
    )
    assert [q["name"] for q in imported.json()] == ["A", "B"]
    client.post("/api/me/queries/runs", json=doc, headers=HEADERS)
    renamed = client.patch(
        f"/api/me/queries/{saved['id']}", json={"name": "Reds"}, headers=HEADERS
    ).json()

    library = client.get("/api/me/queries").json()
    assert [q["name"] for q in library["saved"]] == ["Reds", "A", "B"]
    assert library["saved"][0]["run_count"] == 1 == renamed["run_count"]
    assert len(library["recent"]) == 1

    assert client.delete("/api/me/queries/recent", headers=HEADERS).status_code == 204
    assert client.get("/api/me/queries").json()["recent"] == []
    assert client.delete("/api/me/queries/nope", headers=HEADERS).status_code == 404


def test_bad_query_bodies_are_refused(world) -> None:
    client = _signed_in(world)

    response = client.post(
        "/api/me/queries",
        json={"name": "Bad", "body": {"filters": [{"values": "x"}]}},
        headers=HEADERS,
    )

    assert response.status_code == 422


def test_prefs_routes_are_per_user(world) -> None:
    kevin = _signed_in(world)
    kevin.patch("/api/me/prefs", json={"values": {"neighbors": 9}}, headers=HEADERS)

    assert kevin.get("/api/me/prefs").json() == {"neighbors": 9}
    assert _signed_in(world, "brian").get("/api/me/prefs").json() == {}


def test_queries_belong_to_their_deployment_and_prefs_do_not(data) -> None:
    other = "https://vars.example.edu/config"
    data.save_queries(D, "k", [("Here", "", BODY)])
    data.record_run(D, "k", BODY)
    data.set_prefs("k", {"neighbors": 9})

    assert data.queries(other, "k") == ([], [])
    assert data.prefs("k") == {"neighbors": 9}


def test_queries_from_before_deployments_go_to_the_default(tmp_path) -> None:
    path = tmp_path / "gridview.db"
    old = sqlite3.connect(path)
    old.executescript(
        "CREATE TABLE queries (id TEXT PRIMARY KEY, username TEXT NOT NULL,"
        " kind TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',"
        " description TEXT NOT NULL DEFAULT '', body TEXT NOT NULL,"
        " fingerprint TEXT NOT NULL, position REAL NOT NULL DEFAULT 0,"
        " created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_run_at TEXT,"
        " run_count INTEGER NOT NULL DEFAULT 0);"
        " CREATE INDEX queries_user ON queries (username, kind);"
        " INSERT INTO queries (id, username, kind, name, body, fingerprint,"
        " created_at, updated_at) VALUES ('q1', 'k', 'saved', 'Old', '{}', 'f',"
        " 't', 't');"
    )
    old.commit()
    old.close()

    data = UserData(path, legacy_deployment=D)
    UserData(path, legacy_deployment="https://elsewhere/config").close()

    assert [q.name for q in data.queries(D, "k")[0]] == ["Old"]
