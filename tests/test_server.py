from __future__ import annotations

import cv2
import numpy as np
import pytest
import requests
from fakes import FakeAnnosaurus, FakeKnowledgeBase, FakeResponse, image_row
from fastapi.testclient import TestClient

from vars_gridview.server.app import CSRF_HEADER, create_app
from vars_gridview.server.config import ServerConfig
from vars_gridview.server.memory_vectors import MemoryEmbedder, MemoryStore
from vars_gridview.server.session import Services
from vars_gridview.server.vectors import VectorService
from vars_gridview.services.annotation_operations import AnnotationOperations
from vars_gridview.services.annotation_service import AnnotationService

A = "00000000-0000-0000-0000-00000000000a"
B = "00000000-0000-0000-0000-00000000000b"
C = "00000000-0000-0000-0000-00000000000c"
HEADERS = {CSRF_HEADER: "1"}


class _FakeVampireSquid:
    def get_video_sequence_by_name(self, name: str) -> FakeResponse:
        return FakeResponse(None, status=404)


class _FakeUsers:
    def get_all_users(self) -> FakeResponse:
        return FakeResponse([{"username": "brian"}, {"username": "alice"}])


class _FakeRoi:
    def __init__(self) -> None:
        self.fetches: list[tuple] = []
        self.crops: list[tuple] = []

    def fetch_full_image(self, url, elapsed_time_millis=None, should_cancel=None):
        self.fetches.append((url, elapsed_time_millis))
        return self.frame(url, elapsed_time_millis)

    def frame(self, url, elapsed_time_millis=None):
        return np.full((200, 300, 3), 127, dtype=np.uint8)

    def fetch_crop(self, url, left, top, right, bottom, elapsed_time_millis=None):
        """Skimmer: crops the frame it fetches itself."""
        self.crops.append((url, (left, top, right, bottom), elapsed_time_millis))
        return self.frame(url, elapsed_time_millis)[top:bottom, left:right]


class _World:
    """Fake M3 backing for every user who signs in."""

    def __init__(self) -> None:
        self.annosaurus = FakeAnnosaurus(
            [
                image_row(A),
                image_row(B, box={"x": 5, "y": 5, "width": 50, "height": 60}),
                image_row(
                    C,
                    moment="00000000-0000-0000-0000-0000000000c2",
                    image_reference="00000000-0000-0000-0000-0000000000d2",
                ),
            ]
        )
        self.kb = FakeKnowledgeBase(aliases={"jelly": "Aegina"})
        self.roi = _FakeRoi()
        self.store = MemoryStore()
        self.vectors = VectorService(MemoryEmbedder(self.store), self.store)

    def login(self, raziel_url: str, username: str, password: str) -> Services:
        if password != "secret":
            response = requests.Response()
            response.status_code = 401
            raise requests.HTTPError("401", response=response)
        return Services(
            annosaurus=self.annosaurus,
            vampire_squid=_FakeVampireSquid(),
            users=_FakeUsers(),
            knowledge_base=self.kb,
            roi=self.roi,
            operations=AnnotationOperations(
                AnnotationService(self.annosaurus, default_observer=username), self.kb
            ),
        )


@pytest.fixture
def world() -> _World:
    return _World()


def _client(world: _World, **config) -> TestClient:
    return TestClient(
        create_app(ServerConfig(**config), login=world.login, vectors=world.vectors)
    )


def _signed_in(world: _World, username: str = "kevin") -> TestClient:
    client = _client(world)
    response = client.post(
        "/api/session",
        json={"username": username, "password": "secret"},
        headers=HEADERS,
    )
    assert response.status_code == 200
    return client


def _query(client: TestClient, **body) -> dict:
    response = client.post("/api/query", json=body, headers=HEADERS)
    assert response.status_code == 200, response.text
    return response.json()


def test_sign_in_sets_session_and_rejects_bad_password(world) -> None:
    client = _client(world)
    assert client.get("/api/session").status_code == 401

    bad = client.post(
        "/api/session", json={"username": "kevin", "password": "x"}, headers=HEADERS
    )
    assert bad.status_code == 401
    assert bad.json()["detail"] == "Incorrect username or password"

    client = _signed_in(world)
    assert client.get("/api/session").json() == {"username": "kevin"}

    assert client.delete("/api/session", headers=HEADERS).status_code == 204
    assert client.get("/api/session").status_code == 401


def test_writes_without_csrf_header_are_refused(world) -> None:
    client = _signed_in(world)

    response = client.post("/api/query", json={})

    assert response.status_code == 403


def test_query_returns_localizations_grouped_by_source(world) -> None:
    client = _signed_in(world)

    page = _query(client, limit=10)

    assert page["total"] == 3
    assert [loc["uuid"] for loc in page["localizations"]] == [A, B, C]
    a, b, c = page["localizations"]
    assert a["source_id"] == b["source_id"] != c["source_id"]
    assert a["source_kind"] == "image"
    assert a["box"] == {"x": 10, "y": 20, "width": 30, "height": 40}
    assert a["ancillary"]["depth_meters"] == 812.5
    assert page["skipped"] == 0


def test_query_page_size_is_capped(world) -> None:
    client = _client(world, max_page_size=2)
    client.post(
        "/api/session",
        json={"username": "kevin", "password": "secret"},
        headers=HEADERS,
    )

    response = client.post("/api/query", json={"limit": 3}, headers=HEADERS)

    assert response.status_code == 422


def test_crop_comes_from_skimmer(world) -> None:
    client = _signed_in(world)
    a, b, _ = _query(client, limit=10)["localizations"]

    for loc in (a, b):
        box = loc["box"]
        response = client.get(
            f"/api/sources/{loc['source_id']}/crop",
            params={
                "x": box["x"],
                "y": box["y"],
                "w": box["width"],
                "h": box["height"],
            },
        )
        assert response.status_code == 200
        assert response.headers["content-type"] == "image/jpeg"
        image = cv2.imdecode(np.frombuffer(response.content, np.uint8), 1)
        assert image.shape[:2] == (box["height"], box["width"])

    # Skimmer fetches and caches the frame; the server fetches none itself.
    assert world.roi.fetches == []
    assert [c[1] for c in world.roi.crops] == [
        (b["x"], b["y"], b["x"] + b["width"], b["y"] + b["height"])
        for b in (a["box"], b["box"])
    ]


def test_sources_are_private_to_the_session_that_loaded_them(world) -> None:
    owner = _signed_in(world)
    source_id = _query(owner, limit=10)["localizations"][0]["source_id"]
    other = _signed_in(world, "alice")

    response = other.get(f"/api/sources/{source_id}/frame")

    assert response.status_code == 404


def test_label_resolves_alias_and_reports_it(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    response = client.post(
        "/api/localizations/label",
        json={"uuids": [A, B], "concept": "jelly"},
        headers=HEADERS,
    )

    body = response.json()
    assert response.status_code == 200
    assert body["concept_remapped"] == {"requested": "jelly", "canonical": "Aegina"}
    assert {loc["verifier"] for loc in body["updated"]} == {"kevin"}


def test_label_rejects_unknown_concept_without_writing(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    response = client.post(
        "/api/localizations/label",
        json={"uuids": [A], "concept": "Not a concept"},
        headers=HEADERS,
    )

    assert response.status_code == 422
    assert world.annosaurus.writes == []


def test_failed_edit_is_reported_and_rolled_back(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)
    world.annosaurus.fail.add(B)

    body = client.post(
        "/api/localizations/verify",
        json={"uuids": [A, B], "verified": True},
        headers=HEADERS,
    ).json()

    assert [f["uuid"] for f in body["failures"]] == [B]
    verifiers = {loc["uuid"]: loc["verifier"] for loc in body["updated"]}
    assert verifiers == {A: "kevin", B: None}


def test_move_box_validates_and_saves(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    bad = client.put(
        f"/api/localizations/{A}/box",
        json={"x": 0, "y": 0, "width": 0, "height": 4},
        headers=HEADERS,
    )
    good = client.put(
        f"/api/localizations/{A}/box",
        json={"x": 1, "y": 2, "width": 3, "height": 4},
        headers=HEADERS,
    )

    assert bad.status_code == 422
    assert good.json()["updated"][0]["box"] == {"x": 1, "y": 2, "width": 3, "height": 4}


def test_delete_forgets_localization(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    plan = client.post(
        "/api/localizations/delete-plan", json={"uuids": [A]}, headers=HEADERS
    ).json()
    deleted = client.post(
        "/api/localizations/delete", json={"uuids": [A]}, headers=HEADERS
    ).json()
    again = client.post(
        "/api/localizations/verify",
        json={"uuids": [A], "verified": True},
        headers=HEADERS,
    ).json()

    assert plan == {"dangling_observations": 1}
    assert deleted["deleted"] == [A]
    assert again["failures"][0]["error"].startswith("Not loaded")


def test_reference_lists(world) -> None:
    client = _signed_in(world)

    assert client.get("/api/kb/concepts").json() == sorted(world.kb.concepts)
    assert client.get("/api/kb/parts").json() == ["self", "tentacle"]
    assert client.get("/api/users").json() == ["alice", "brian"]
    assert client.get("/api/kb/concepts/Aegina/descendants").json() == [
        "Aegina",
        "Aegina sp. A",
    ]


def test_box_on_proxy_video_crops_the_right_region(world) -> None:
    """A box on a 1920x1080 master is served from a 960x540 proxy frame."""
    row = image_row(A, box={"x": 400, "y": 200, "width": 120, "height": 100})
    row.update(image_reference_uuid="", image_url="", video_uri="urn:master:1")
    row["link_value"] = '{"x": 400, "y": 200, "width": 120, "height": 100}'
    world.annosaurus = FakeAnnosaurus([row])
    sequence = {
        "name": "Doc Ricketts 1234",
        "videos": [
            {
                "start_timestamp": "2024-01-01T00:00:00Z",
                "duration_millis": 60_000,
                "video_references": [
                    {
                        "container": "video/mp4",
                        "uri": "https://videos.example/proxy.mp4",
                        "width": 960,
                        "height": 540,
                    }
                ],
            }
        ],
    }
    frame = np.zeros((540, 960, 3), dtype=np.uint8)
    frame[100:150, 200:260] = 255
    world.roi.frame = lambda url, ms=None: frame
    client = _signed_in(world)
    world_vs = _FakeVampireSquid()
    world_vs.get_video_sequence_by_name = lambda name: FakeResponse(sequence)
    session = next(iter(client.app.state.sessions._sessions.values()))
    session.services.vampire_squid = world_vs

    (loc,) = _query(client, limit=10)["localizations"]
    crop = client.get(
        f"/api/sources/{loc['source_id']}/crop",
        params={"x": 400, "y": 200, "w": 120, "h": 100},
    )

    assert loc["source_kind"] == "video"
    assert loc["scale"] == [2.0, 2.0]
    image = cv2.imdecode(np.frombuffer(crop.content, np.uint8), 1)
    assert image.shape[:2] == (50, 60)
    assert image.min() > 240
    # Skimmer gets the box in proxy pixels, at the frame's time.
    ((_url, box, ms),) = world.roi.crops
    assert box == (200, 100, 260, 150)
    assert ms is not None


def test_edit_does_not_undo_another_users_change(world) -> None:
    alice = _signed_in(world, "alice")
    bob = _signed_in(world, "bob")
    _query(alice, limit=10)
    _query(bob, limit=10)

    alice.put(
        f"/api/localizations/{C}/box",
        json={"x": 100, "y": 100, "width": 30, "height": 40},
        headers=HEADERS,
    )
    body = bob.post(
        "/api/localizations/verify",
        json={"uuids": [C], "verified": True},
        headers=HEADERS,
    ).json()

    (loc,) = body["updated"]
    assert loc["box"]["x"] == 100  # Bob's verify kept Alice's move
    assert loc["verifier"] == "bob"
    assert world.annosaurus.box(C)["x"] == 100


def test_box_deleted_elsewhere_is_reported_and_dropped(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)
    world.annosaurus.delete_associations([A])

    body = client.post(
        "/api/localizations/verify",
        json={"uuids": [A, B], "verified": True},
        headers=HEADERS,
    ).json()

    assert body["deleted"] == [A]
    assert body["failures"][0]["error"] == "Deleted by someone else"
    assert [loc["uuid"] for loc in body["updated"]] == [B]


def test_label_returns_sibling_boxes_of_the_same_observation(world) -> None:
    shared = "00000000-0000-0000-0000-0000000000aa"
    world.annosaurus = FakeAnnosaurus(
        [image_row(A, observation=shared), image_row(B, observation=shared)]
    )
    client = _signed_in(world)
    _query(client, limit=10)

    body = client.post(
        "/api/localizations/label",
        json={"uuids": [A], "concept": "Nanomia"},
        headers=HEADERS,
    ).json()

    concepts = {loc["uuid"]: loc["concept"] for loc in body["updated"]}
    assert concepts == {A: "Nanomia", B: "Nanomia"}


def test_relabel_across_pages_reaches_the_server(world) -> None:
    """A and B share an observation but load on different pages."""
    shared = "00000000-0000-0000-0000-0000000000aa"
    world.annosaurus = FakeAnnosaurus(
        [image_row(A, observation=shared), image_row(B, observation=shared)]
    )
    client = _signed_in(world)
    _query(client, limit=1)
    _query(client, limit=1, offset=1)

    for uuid, concept in ((A, "Nanomia"), (B, "Aegina")):
        client.post(
            "/api/localizations/label",
            json={"uuids": [uuid], "concept": concept},
            headers=HEADERS,
        )

    assert world.annosaurus.concept_of(A) == "Aegina"


def test_paging_forward_backs_up_by_boxes_that_left_the_results(world) -> None:
    rows = [image_row(f"00000000-0000-0000-0000-{i:012x}") for i in range(1, 7)]
    world.annosaurus = FakeAnnosaurus(rows)
    client = _signed_in(world)
    _query(client, limit=3)  # rows 1-3; total 6
    # Rows 1 and 2 leave the results (relabeled by someone, say).
    world.annosaurus.delete_associations([r["association_uuid"] for r in rows[:2]])

    page = _query(client, limit=3, offset=3, previous_total=6)

    assert page["offset"] == 1
    assert [loc["uuid"][-1] for loc in page["localizations"]] == ["4", "5", "6"]


def test_registry_keeps_only_recent_queries(world) -> None:
    client = _signed_in(world)
    for _ in range(5):
        _query(client, limit=10)
    session = next(iter(client.app.state.sessions._sessions.values()))

    assert len(session.registry) == 3


def _post(client: TestClient, path: str, body: dict | None = None) -> dict:
    response = client.post(path, json=body, headers=HEADERS)
    assert response.status_code == 200, response.text
    return response.json()


def test_label_can_be_undone_and_redone(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    done = _post(
        client, "/api/localizations/label", {"uuids": [A], "concept": "Nanomia"}
    )
    assert done["change"]

    undone = _post(client, f"/api/history/{done['change']}/undo")
    assert world.annosaurus.concept_of(A) == "Aegina"
    (loc,) = [u for u in undone["updated"] if u["uuid"] == A]
    assert (loc["concept"], loc["verifier"]) == ("Aegina", None)

    _post(client, f"/api/history/{done['change']}/redo")
    assert world.annosaurus.concept_of(A) == "Nanomia"


def test_undo_twice_is_rejected_and_unknown_changes_404(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)
    done = _post(client, "/api/localizations/verify", {"uuids": [A], "verified": True})

    _post(client, f"/api/history/{done['change']}/undo")
    again = client.post(f"/api/history/{done['change']}/undo", headers=HEADERS)
    unknown = client.post("/api/history/nope/undo", headers=HEADERS)

    assert again.status_code == 409
    assert unknown.status_code == 404


def test_edits_that_change_nothing_have_no_change_id(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    body = _post(client, "/api/localizations/verify", {"uuids": [A], "verified": False})

    assert body["change"] is None


def test_other_sessions_cannot_undo_my_changes(world) -> None:
    mine, theirs = _signed_in(world), _signed_in(world, "bob")
    _query(mine, limit=10)
    done = _post(mine, "/api/localizations/verify", {"uuids": [A], "verified": True})

    response = theirs.post(f"/api/history/{done['change']}/undo", headers=HEADERS)

    assert response.status_code == 404


def test_deleted_box_comes_back_on_undo_and_goes_again_on_redo(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    done = _post(client, "/api/localizations/delete", {"uuids": [A]})
    assert done["deleted"] == [A]

    undone = _post(client, f"/api/history/{done['change']}/undo")
    (restored,) = undone["restored"]
    assert restored["previous_uuid"] == A
    new = restored["localization"]["uuid"]
    assert restored["localization"]["source_id"]
    assert world.annosaurus.box(new)["x"] == 10

    # The restored box is editable like any loaded one.
    verified = _post(
        client, "/api/localizations/verify", {"uuids": [new], "verified": True}
    )
    assert verified["failures"] == []

    redone = _post(client, f"/api/history/{done['change']}/redo")
    assert redone["deleted"] == [new]
    assert new not in world.annosaurus.associations


def test_undo_of_a_whole_observation_delete_brings_it_back(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    done = _post(
        client,
        "/api/localizations/delete",
        {"uuids": [C], "delete_dangling_observations": True},
    )
    assert world.annosaurus.writes[-1][0] == "delete_observation"

    undone = _post(client, f"/api/history/{done['change']}/undo")

    (back,) = undone["restored"]
    assert back["previous_uuid"] == C
    assert back["localization"]["concept"] == "Aegina"
    assert back["localization"]["uuid"] in world.annosaurus.associations


def test_skipped_boxes_come_with_reasons_and_safe_fixes(world) -> None:
    bad = "00000000-0000-0000-0000-0000000000e1"
    broken = "00000000-0000-0000-0000-0000000000e2"
    rows = [image_row(A), image_row(A)]  # one box, two rows: not a skip
    rows.append(image_row(bad, box={"x": -4, "y": 2.5, "width": 20, "height": 10}))
    rows.append(image_row(broken))
    rows[-1]["link_value"] = "{oops"
    world.annosaurus = FakeAnnosaurus(rows)
    client = _signed_in(world)

    page = _query(client, limit=10)

    assert page["skipped"] == 2
    by_uuid = {s["association_uuid"]: s for s in page["skipped_boxes"]}
    assert by_uuid[bad]["reason"] == "Bad box data"
    assert by_uuid[bad]["concept"] == "Aegina"
    assert by_uuid[bad]["repair"] == {"x": 0, "y": 2, "width": 16, "height": 10}
    assert by_uuid[broken]["repair"] is None

    fixed = _post(client, "/api/skipped/repair", {"uuids": [bad, broken]})

    assert fixed["repaired"] == [bad]
    assert fixed["failures"][0]["uuid"] == broken
    assert world.annosaurus.box(bad)["x"] == 0
    assert _query(client, limit=10)["skipped"] == 1


def test_repair_refuses_a_box_changed_since_the_query(world) -> None:
    bad = "00000000-0000-0000-0000-0000000000e1"
    world.annosaurus = FakeAnnosaurus(
        [image_row(bad, box={"x": -4, "y": 2, "width": 20, "height": 10})]
    )
    client = _signed_in(world)
    _query(client, limit=10)
    world.annosaurus.update_association(bad, {"link_value": '{"x": -1}'})

    result = _post(client, "/api/skipped/repair", {"uuids": [bad]})

    assert result["repaired"] == []
    assert result["failures"][0]["error"] == "Changed by someone else since"


def test_boxes_without_a_frame_are_listed_with_the_reason(world) -> None:
    row = image_row(A, image_reference="00000000-0000-0000-0000-0000000000d9")
    row["image_url"] = ""
    world.annosaurus = FakeAnnosaurus([row])
    world.annosaurus.moments[row["imaged_moment_uuid"]]["image_url"] = None
    client = _signed_in(world)

    page = _query(client, limit=10)

    (skip,) = page["skipped_boxes"]
    assert skip["stage"] == "frame"
    assert skip["reason"] == "Image reference could not be loaded"
    assert skip["association_uuid"] == A


def test_frame_lists_every_box_on_it_and_makes_them_editable(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]  # only A is on the page

    boxes = client.get(f"/api/sources/{a['source_id']}/boxes").json()

    assert sorted(b["uuid"] for b in boxes) == [A, B]
    verified = _post(
        client, "/api/localizations/verify", {"uuids": [B], "verified": True}
    )
    assert verified["failures"] == []


def test_frame_boxes_of_an_unknown_frame_404(world) -> None:
    client = _signed_in(world)
    assert client.get("/api/sources/nope/boxes").status_code == 404


def test_frame_thumbnail_reports_the_full_size(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]

    response = client.get(f"/api/sources/{a['source_id']}/frame?max=100")

    assert response.headers["X-Frame-Width"] == "300"
    image = cv2.imdecode(np.frombuffer(response.content, np.uint8), cv2.IMREAD_COLOR)
    assert max(image.shape[:2]) == 100


def test_drawn_box_becomes_a_new_observation_and_undoes(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]

    done = _post(
        client,
        "/api/localizations",
        {
            "source_id": a["source_id"],
            "concept": "jelly",
            "box": {"x": 1, "y": 2, "width": 30, "height": 40},
        },
    )

    (new,) = done["created"]
    assert (new["concept"], new["verifier"], new["observer"]) == (
        "Aegina",
        "kevin",
        "kevin",
    )
    assert new["source_id"] == a["source_id"]
    assert new["imaged_moment_uuid"] == a["imaged_moment_uuid"]
    assert new["observation_uuid"] != a["observation_uuid"]
    stored = world.annosaurus.box(new["uuid"])
    assert stored["image_reference_uuid"] == a["image_reference_uuid"]

    undone = _post(client, f"/api/history/{done['change']}/undo")
    assert undone["deleted"] == [new["uuid"]]
    assert new["observation_uuid"] not in world.annosaurus.observations

    # Annosaurus gives recreated records new UUIDs.
    redone = _post(client, f"/api/history/{done['change']}/redo")
    (back,) = redone["restored"]
    assert back["previous_uuid"] == new["uuid"]
    assert back["localization"]["box"] == new["box"]
    assert back["localization"]["uuid"] in world.annosaurus.associations


def test_drawing_needs_a_known_concept(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]

    response = client.post(
        "/api/localizations",
        json={
            "source_id": a["source_id"],
            "concept": "nope",
            "box": {"x": 0, "y": 0, "width": 5, "height": 5},
        },
        headers=HEADERS,
    )

    assert response.status_code == 422


def _unit(*hot: int) -> np.ndarray:
    v = np.zeros(64, np.float32)
    for i in hot:
        v[i] = 1.0
    return v


def _point(
    world, uuid: str, vector, concept: str, taxonomy: dict | None = None, box=None
):
    world.store.add(
        uuid,
        vector,
        {
            "observation": {
                "uuid": "00000000-0000-0000-0000-00000000ffff",
                "concept": concept,
            },
            "taxonomy": taxonomy or {},
            "box": box or {},
        },
    )


def test_similarity_scores_the_page_against_chosen_boxes(world) -> None:
    _point(world, A, _unit(0), "Aegina")
    _point(world, B, _unit(0, 1), "Aegina")
    _point(world, C, _unit(5), "Nanomia")
    client = _signed_in(world)
    _query(client, limit=10)

    scores = _post(
        client, "/api/vectors/similarity", {"uuids": [A, B, C], "anchors": [A]}
    )

    assert scores[A] > scores[B] > scores[C]
    assert scores[A] == pytest.approx(1.0)


def test_classify_suggests_what_neighbors_are(world) -> None:
    _point(world, A, _unit(0), "Aegina")
    taxonomy = {"kingdom": "Animalia", "genus": "Nanomia", "species": "Nanomia bijuga"}
    for i in range(5):
        _point(
            world,
            f"00000000-0000-0000-0000-0000000001{i:02x}",
            _unit(0, 2),
            "Nanomia",
            taxonomy,
        )
    client = _signed_in(world)
    _query(client, limit=10)

    result = _post(client, "/api/vectors/classify", {"uuids": [A], "k": 5})

    suggestion = result[A]
    assert suggestion["suggestion"]["name"] == "Nanomia"
    assert suggestion["agreement"] == 0  # labeled Aegina; neighbors disagree
    assert suggestion["ranks"][-1] == {
        "rank": "species",
        "name": "Nanomia bijuga",
        "p": 1.0,
    }


def test_boxes_qdrant_lacks_are_embedded_from_their_crop(world) -> None:
    client = _signed_in(world)  # the store is empty
    _query(client, limit=10)

    scores = _post(client, "/api/vectors/similarity", {"uuids": [A, B], "anchors": [A]})

    assert set(scores) == {A, B}


def test_query_by_example_returns_nearest_boxes_best_first(world) -> None:
    _point(world, A, _unit(0), "Aegina")
    _point(world, B, _unit(0, 1), "Aegina")
    _point(world, C, _unit(7), "Nanomia")
    client = _signed_in(world)
    _query(client, limit=10)

    page = _query(client, vector={"uuids": [A], "model": "dinov3", "limit": 2})

    assert [loc["uuid"] for loc in page["localizations"]] == [A, B]
    assert page["localizations"][0]["score"] == pytest.approx(1.0)
    assert page["total"] == 2


def test_query_by_description_narrows_by_concept_in_qdrant(world) -> None:
    _point(world, A, _unit(0), "Aegina")
    _point(world, C, _unit(7), "Nanomia")
    client = _signed_in(world)

    page = _query(
        client,
        constraints=[{"column": "concept", "equals": "Aegina"}],
        vector={"text": "something like a nanomia", "model": "siglip2", "limit": 5},
    )

    assert [loc["uuid"] for loc in page["localizations"]] == [A]


def test_text_search_needs_a_model_with_text(world) -> None:
    client = _signed_in(world)

    response = client.post(
        "/api/query",
        json={"vector": {"text": "jelly", "model": "dinov3"}},
        headers=HEADERS,
    )

    assert response.status_code == 502
    assert "can't search by text" in response.json()["detail"]


def test_map_lays_boxes_out_in_the_unit_square(world) -> None:
    for uuid, v in ((A, _unit(0)), (B, _unit(1)), (C, _unit(2))):
        _point(world, uuid, v, "Aegina")
    client = _signed_in(world)
    _query(client, limit=10)

    layout = _post(client, "/api/vectors/map", {"uuids": [A, B, C]})

    assert set(layout) == {A, B, C}
    assert all(0 <= x <= 1 and 0 <= y <= 1 for x, y in layout.values())


def test_vector_status_reports_models_and_services(world) -> None:
    client = _signed_in(world)

    status = client.get("/api/vectors/status").json()

    assert {m["key"] for m in status["models"]} == {"dinov3", "bioclip2", "siglip2"}
    assert status["qdrant"]["ok"] and status["embeddings"]["ok"]


def test_metrics_measure_each_loaded_box(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    out = _post(client, "/api/metrics", {"uuids": [A, B]})

    assert set(out) == {A, B}
    assert out[A]["intensity_mean"] == pytest.approx(127)


def test_page_can_be_ranked_by_a_description(world) -> None:
    _point(world, A, _unit(0), "Aegina")
    _point(world, B, _unit(9), "Nanomia")
    client = _signed_in(world)
    _query(client, limit=10)

    scores = _post(
        client,
        "/api/vectors/similarity",
        {"uuids": [A, B], "text": "an aegina", "model": "siglip2"},
    )

    assert scores[A] > scores[B]


def test_example_search_keeps_boxes_that_span_several_rows(world) -> None:
    # Like the real annotations view: each box once per image on its moment.
    matching = world.annosaurus._matching
    world.annosaurus._matching = lambda request: [
        row for row in matching(request) for _ in range(2)
    ]
    _point(world, A, _unit(0), "Aegina")
    _point(world, B, _unit(0, 1), "Aegina")
    client = _signed_in(world)
    _query(client, limit=10)

    page = _query(client, vector={"uuids": [A], "model": "dinov3", "limit": 2})

    assert {loc["uuid"] for loc in page["localizations"]} == {A, B}


def test_arrange_finds_the_odd_one_out_and_groups_look_alikes(world) -> None:
    rows = [image_row(f"00000000-0000-0000-0000-0000000001{i:02x}") for i in range(6)]
    world.annosaurus = FakeAnnosaurus(rows)
    uuids = [r["association_uuid"] for r in rows]
    # Five look-alikes and one stray, all labeled Aegina.
    for u in uuids[:5]:
        _point(
            world,
            u,
            _unit(0, 1) + np.random.default_rng(len(u)).normal(0, 0.01, 64),
            "Aegina",
        )
    _point(world, uuids[5], _unit(30), "Aegina")
    client = _signed_in(world)
    _query(client, limit=10)

    out = _post(client, "/api/vectors/arrange", {"uuids": uuids})

    outliers = {u: a["outlier"] for u, a in out.items()}
    assert max(outliers, key=outliers.get) == uuids[5]
    assert len({out[u]["cluster"] for u in uuids[:5]}) == 1
    assert out[uuids[5]]["cluster"] != out[uuids[0]]["cluster"]


def test_crops_can_be_enhanced_for_display(world) -> None:
    client = _signed_in(world)
    (a,) = _query(client, limit=1)["localizations"]

    response = client.get(
        f"/api/sources/{a['source_id']}/crop?x=10&y=20&w=30&h=40&max=160&fx=color,fringes,sharpen"
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/jpeg"


def test_boxes_can_be_linked_as_one_individual_and_unlinked(world) -> None:
    client = _signed_in(world)
    _query(client, limit=10)

    linked = _post(
        client, "/api/localizations/identity", {"uuids": [A, B], "new": True}
    )

    assert set(linked["identities"].values()) == {"1"}
    dive = client.get(
        "/api/identities", params={"sequence": "Doc Ricketts 1234"}
    ).json()
    assert dive["next"] == 2
    assert dive["numbers"] == [{"value": "1", "concepts": {"Aegina": 2}}]

    # A third sighting joins the same individual.
    joined = _post(client, "/api/localizations/identity", {"uuids": [C], "value": "1"})
    assert list(joined["identities"].values()) == ["1"]
    info = client.get(f"/api/localizations/{C}/observation").json()
    assert [(a["link_name"], a["link_value"]) for a in info["associations"]] == [
        ("identity-reference", "1")
    ]
    assert info["boxes"] == 1

    # Undo takes C back out; redo puts it back.
    _post(client, f"/api/history/{joined['change']}/undo")
    assert (
        client.get(f"/api/localizations/{C}/observation").json()["associations"] == []
    )
    _post(client, f"/api/history/{joined['change']}/redo")
    dive = client.get(
        "/api/identities", params={"sequence": "Doc Ricketts 1234"}
    ).json()
    assert dive["numbers"][0]["concepts"] == {"Aegina": 3}

    # Changing a number updates the association rather than adding one.
    _post(client, "/api/localizations/identity", {"uuids": [A], "value": "5"})
    refs = [
        a
        for a in client.get(f"/api/localizations/{A}/observation").json()[
            "associations"
        ]
        if a["link_name"] == "identity-reference"
    ]
    assert [r["link_value"] for r in refs] == ["5"]


def test_identity_numbers_stay_within_one_dive(world) -> None:
    other = image_row(
        C,
        moment="00000000-0000-0000-0000-0000000000c2",
        image_reference="00000000-0000-0000-0000-0000000000d2",
    )
    other["video_sequence_name"] = "Ventana 9999"
    world.annosaurus = FakeAnnosaurus([image_row(A), other])
    client = _signed_in(world)
    _query(client, limit=10)

    response = client.post(
        "/api/localizations/identity",
        json={"uuids": [A, C], "new": True},
        headers=HEADERS,
    )

    assert response.status_code == 422
