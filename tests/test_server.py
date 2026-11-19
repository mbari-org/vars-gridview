"""The GridView server: sign-in, shared data, and the demo's M3 services."""

from __future__ import annotations

import pytest
import requests
from fastapi.testclient import TestClient

from vars_gridview.server.app import CSRF_HEADER, create_app
from vars_gridview.server.config import ServerConfig
from vars_gridview.server.demo import demo_services
from vars_gridview.server.demo_m3 import PREFIX, demo_endpoints, demo_router
from vars_gridview.server.schemas import VectorSettings
from vars_gridview.services.query_rows import QUERY_SELECT_COLUMNS

HEADERS = {CSRF_HEADER: "1"}
MOMENT = "00000000-0000-0000-0000-0000000000aa"
BOX_A = "00000000-0000-0000-0000-00000000000a"
BOX_B = "00000000-0000-0000-0000-00000000000b"
ENDPOINTS = [{"name": "annosaurus", "url": "https://m3/anno/v1", "secret": "k"}]


def _login(_url: str, username: str, password: str) -> list[dict]:
    if password != "right":
        response = requests.Response()
        response.status_code = 401
        raise requests.HTTPError("401", response=response)
    return ENDPOINTS


@pytest.fixture
def client() -> TestClient:
    app = create_app(
        ServerConfig(db_path=None, embeddings_url="", qdrant_url=""), login=_login
    )
    return TestClient(app)


def _sign_in(client: TestClient, user: str = "kevin") -> dict:
    response = client.post(
        "/api/session", json={"username": user, "password": "right"}, headers=HEADERS
    )
    assert response.status_code == 200
    return response.json()


def test_sign_in_hands_the_browser_its_endpoints(client: TestClient) -> None:
    signed = _sign_in(client)
    again = client.get("/api/session").json()

    assert signed["username"] == "kevin"
    assert signed["endpoints"] == ENDPOINTS
    assert again == signed


def test_wrong_password_and_missing_session(client: TestClient) -> None:
    bad = client.post(
        "/api/session", json={"username": "kevin", "password": "no"}, headers=HEADERS
    )

    assert bad.status_code == 401
    assert client.get("/api/session").status_code == 401
    assert client.get("/api/activity").status_code == 401


def test_writes_need_the_csrf_header(client: TestClient) -> None:
    _sign_in(client)
    response = client.post("/api/activity", json={"action": "label", "boxes": [BOX_A]})

    assert response.status_code == 403


def test_activity_is_reported_by_the_browser(client: TestClient) -> None:
    _sign_in(client)
    ok = client.post(
        "/api/activity",
        json={"action": "label", "boxes": [BOX_A, BOX_B], "detail": "Beroe"},
        headers=HEADERS,
    )
    bad = client.post(
        "/api/activity", json={"action": "nope", "boxes": [BOX_A]}, headers=HEADERS
    )
    page = client.get("/api/activity").json()

    assert ok.status_code == 204
    assert bad.status_code == 422
    assert page["users"] == ["kevin"]
    entry = page["entries"][0]
    assert (entry["action"], entry["detail"]) == ("label", "Beroe")
    assert set(entry["boxes"]) == {BOX_A, BOX_B}


def test_no_vector_settings_without_qdrant(client: TestClient) -> None:
    _sign_in(client)

    assert client.get("/api/session").json()["vectors"] is None


def test_browser_gets_the_model_server_itself() -> None:
    config = ServerConfig(db_path=None, embeddings_url="http://models:5000")
    client = TestClient(create_app(config, login=_login))
    vectors = _sign_in(client)["vectors"]

    assert vectors["embeddings_url"] == "http://models:5000"
    assert client.get("/api/embed/health").status_code == 404


def test_no_detector_unless_configured(client: TestClient) -> None:
    assert _sign_in(client)["detector"] is None
    assert client.get("/api/detector/model.onnx").status_code == 404


def test_detector_is_served_to_signed_in_browsers(tmp_path) -> None:
    model = tmp_path / "proposer-v2.onnx"
    model.write_bytes(b"onnx bytes")
    config = ServerConfig(db_path=None, qdrant_url="", detector_path=model)
    client = TestClient(create_app(config, login=_login))

    assert client.get("/api/detector/model.onnx").status_code == 401
    detector = _sign_in(client)["detector"]
    assert detector["name"] == "proposer-v2"
    assert detector["input_size"] == 1280
    assert detector["url"].startswith("/api/detector/model.onnx?v=")

    response = client.get(detector["url"])
    assert response.status_code == 200
    assert response.content == b"onnx bytes"
    assert "immutable" in response.headers["cache-control"]


def test_detector_hosted_elsewhere(tmp_path) -> None:
    config = ServerConfig(
        db_path=None,
        qdrant_url="",
        detector_url="https://models.example/yolo.onnx",
        detector_name="yolo-x",
        detector_input_size=640,
    )
    client = TestClient(create_app(config, login=_login))

    assert _sign_in(client)["detector"] == {
        "name": "yolo-x",
        "url": "https://models.example/yolo.onnx",
        "input_size": 640,
    }


def test_missing_detector_file_turns_proposals_off(tmp_path) -> None:
    config = ServerConfig(
        db_path=None, qdrant_url="", detector_path=tmp_path / "gone.onnx"
    )
    client = TestClient(create_app(config, login=_login))

    assert _sign_in(client)["detector"] is None


@pytest.fixture(scope="module")
def demo() -> TestClient:
    annosaurus, frames, store, embedder = demo_services()
    app = create_app(
        ServerConfig(db_path=None),
        login=lambda *_: demo_endpoints(),
        extra_routers=[demo_router(annosaurus, frames, store, embedder)],
        vector_settings=VectorSettings(
            qdrant_url=f"{PREFIX}/qdrant",
            qdrant_collection="memory",
            embeddings_url=f"{PREFIX}/embed",
        ),
    )
    return TestClient(app)


def _first_row(demo: TestClient) -> dict:
    request = {
        "select": list(QUERY_SELECT_COLUMNS),
        "where": [
            {"column": "link_name", "equals": "bounding box"},
            {"column": "concept", "equals": "Beroe"},
        ],
        "limit": 5,
        "offset": 0,
    }
    lines = demo.post(f"{PREFIX}/anno/v1/query/download", json=request).text
    header, first = (line.split("\t") for line in lines.strip().split("\n")[:2])
    return dict(zip(header, first, strict=False))


def test_demo_serves_m3_over_http(demo: TestClient) -> None:
    row = _first_row(demo)
    crop = demo.get(
        f"{PREFIX}/skimmer/crop",
        params={
            "url": row["image_url"],
            "left": 0,
            "top": 0,
            "right": 40,
            "bottom": 30,
        },
    )
    frame = demo.get(row["image_url"].replace("http://testserver", ""))
    token = demo.post(f"{PREFIX}/anno/v1/auth").json()
    relabeled = demo.put(
        f"{PREFIX}/anno/v1/observations/{row['observation_uuid']}",
        data={"concept": "Aegina citrea"},
    ).json()

    assert row["concept"] == "Beroe"
    assert row["image_url"].startswith("http://testserver/demo/m3/images/frame/")
    assert crop.headers["content-type"] == "image/png"
    assert frame.headers["content-type"] == "image/jpeg"
    assert token == {"access_token": "demo"}
    assert relabeled["concept"] == "Aegina citrea"


def test_demo_vectors_over_http(demo: TestClient) -> None:
    row = _first_row(demo)
    points = demo.post(
        f"{PREFIX}/qdrant/collections/memory/points",
        json={"ids": [row["association_uuid"]], "with_vector": ["dinov3"]},
    ).json()["result"]
    found = demo.post(
        f"{PREFIX}/qdrant/collections/memory/points/query/batch",
        json={
            "searches": [
                {"query": row["association_uuid"], "using": "dinov3", "limit": 3}
            ]
        },
    ).json()["result"]
    text = demo.post(
        f"{PREFIX}/embed/embed/text/siglip2-text", json={"texts": ["Beroe"]}
    ).json()

    assert len(points) == 1 and points[0]["vector"]["dinov3"]
    assert found[0]["points"][0]["id"] == row["association_uuid"]
    assert len(text["embeddings"]) == 1


def test_detector_settings_from_the_environment(tmp_path) -> None:
    config = ServerConfig.from_env(
        {
            "GRIDVIEW_DETECTOR_PATH": str(tmp_path / "m.onnx"),
            "GRIDVIEW_DETECTOR_NAME": "mbari-1m",
            "GRIDVIEW_DETECTOR_INPUT_SIZE": "1024",
        }
    )

    assert config.detector_path == tmp_path / "m.onnx"
    assert config.detector_name == "mbari-1m"
    assert config.detector_input_size == 1024
    assert ServerConfig.from_env({}).detector_path is None


def _recording_login(seen: list[str]):
    def login(url: str, username: str, password: str) -> list[dict]:
        seen.append(url)
        return _login(url, username, password)

    return login


def test_sign_in_through_another_deployment() -> None:
    seen: list[str] = []
    config = ServerConfig(
        db_path=None,
        raziel_url="https://m3.example.org/config/",
        raziel_urls=("https://vars.example.edu/config",),
        qdrant_url="http://qdrant:6333",
    )
    client = TestClient(create_app(config, login=_recording_login(seen)))

    options = client.get("/api/sign-in").json()
    there = client.post(
        "/api/session",
        json={
            "username": "kevin",
            "password": "right",
            "raziel_url": " HTTPS://Vars.Example.edu/config/ ",
        },
        headers=HEADERS,
    ).json()
    home = _sign_in(TestClient(client.app))

    assert options == {
        "default_url": "https://m3.example.org/config",
        "urls": ["https://m3.example.org/config", "https://vars.example.edu/config"],
        "any_url": True,
        "vectors": {
            "qdrant_url": "http://qdrant:6333",
            "qdrant_collection": "vars_annotations",
            "embeddings_url": "http://scirocco.shore.mbari.org:5000",
        },
    }
    assert seen == ["https://vars.example.edu/config", "https://m3.example.org/config"]
    assert there["raziel_url"] == "https://vars.example.edu/config"
    assert home["raziel_url"] == "https://m3.example.org/config"
    assert there["vectors"] == home["vectors"]


def test_sign_in_rejects_bad_or_unlisted_deployments() -> None:
    seen: list[str] = []
    config = ServerConfig(
        db_path=None, qdrant_url="", raziel_any=False, raziel_urls=("https://b/c",)
    )
    client = TestClient(create_app(config, login=_recording_login(seen)))

    def sign_in(url: str) -> int:
        body = {"username": "kevin", "password": "right", "raziel_url": url}
        return client.post("/api/session", json=body, headers=HEADERS).status_code

    assert sign_in("file:///etc/passwd") == 422
    assert sign_in("https://elsewhere/config") == 403
    assert sign_in("https://b/c/") == 200
    assert seen == ["https://b/c"]


def test_sign_in_reports_a_url_that_is_not_raziel() -> None:
    def not_raziel(url: str, username: str, password: str) -> list[dict]:
        raise KeyError("accessToken")

    client = TestClient(
        create_app(ServerConfig(db_path=None, qdrant_url=""), login=not_raziel)
    )
    response = client.post(
        "/api/session",
        json={"username": "k", "password": "p", "raziel_url": "https://x/y"},
        headers=HEADERS,
    )

    assert response.status_code == 502
    assert "not a Raziel server" in response.json()["detail"]


def test_saved_queries_and_activity_follow_the_deployment() -> None:
    config = ServerConfig(db_path=None, qdrant_url="")
    app = create_app(config, login=_login)

    def client_for(url: str | None) -> TestClient:
        client = TestClient(app)
        body = {"username": "kevin", "password": "right", "raziel_url": url}
        assert client.post("/api/session", json=body, headers=HEADERS).is_success
        return client

    home, away = client_for(None), client_for("https://vars.example.edu/config")
    home.post("/api/me/queries", json={"name": "Mine", "body": {}}, headers=HEADERS)
    home.patch("/api/me/prefs", json={"values": {"neighbors": 9}}, headers=HEADERS)
    home.post(
        "/api/activity",
        json={"action": "verify", "boxes": [BOX_A]},
        headers=HEADERS,
    )

    assert away.get("/api/me/queries").json()["saved"] == []
    assert away.get("/api/activity").json()["entries"] == []
    assert away.get("/api/me/prefs").json() == {"neighbors": 9}
    assert [q["name"] for q in home.get("/api/me/queries").json()["saved"]] == ["Mine"]


def test_deployment_settings_from_the_environment() -> None:
    config = ServerConfig.from_env(
        {
            "GRIDVIEW_RAZIEL_URL": "https://a/config/",
            "GRIDVIEW_RAZIEL_URLS": "https://b/config, https://c/config/",
            "GRIDVIEW_RAZIEL_ANY": "false",
        }
    )

    assert config.deployments == [
        "https://a/config",
        "https://b/config",
        "https://c/config",
    ]
    assert config.raziel_any is False
    assert ServerConfig.from_env({}).raziel_any is True


def test_vector_services_chosen_at_sign_in() -> None:
    config = ServerConfig(
        db_path=None,
        qdrant_url="http://qdrant:6333",
        qdrant_api_key="secret",
        embeddings_url="http://models:5000",
    )
    app = create_app(config, login=_login)

    def sign_in(vectors: dict) -> tuple[int, dict]:
        body = {"username": "k", "password": "right", "vectors": vectors}
        response = TestClient(app).post("/api/session", json=body, headers=HEADERS)
        return response.status_code, response.json()

    _, elsewhere = sign_in(
        {
            "qdrant_url": "http://other-qdrant:6333/",
            "qdrant_collection": "test",
            "embeddings_url": "",
        }
    )
    _, ours = sign_in(
        {
            "qdrant_url": "http://qdrant:6333",
            "qdrant_collection": "copy",
            "embeddings_url": "http://models:5000",
        }
    )
    _, off = sign_in({"qdrant_url": " ", "qdrant_collection": "x"})

    assert elsewhere["vectors"] == {
        "qdrant_url": "http://other-qdrant:6333",
        "qdrant_collection": "test",
        "qdrant_api_key": None,
        "embeddings_url": "",
    }
    # The server's key goes only to the server's Qdrant.
    assert ours["vectors"]["qdrant_api_key"] == "secret"
    assert off["vectors"] is None
    assert sign_in({"qdrant_url": "ftp://x", "qdrant_collection": "c"})[0] == 422
    assert sign_in({"qdrant_url": "http://x"})[0] == 422
