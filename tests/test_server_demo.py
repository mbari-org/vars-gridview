from __future__ import annotations

from fastapi.testclient import TestClient

from vars_gridview.server.app import CSRF_HEADER, create_app
from vars_gridview.server.demo import demo_login

HEADERS = {CSRF_HEADER: "1"}


def test_demo_backend_supports_the_core_loop() -> None:
    client = TestClient(create_app(login=demo_login()))
    client.post(
        "/api/session", json={"username": "demo", "password": "x"}, headers=HEADERS
    )

    page = client.post(
        "/api/query",
        json={"constraints": [{"column": "concept", "equals": "Beroe"}], "limit": 50},
        headers=HEADERS,
    ).json()
    first = page["localizations"][0]
    crop = client.get(
        f"/api/sources/{first['source_id']}/crop",
        params={"x": 0, "y": 0, "w": 50, "h": 50},
    )
    labeled = client.post(
        "/api/localizations/label",
        json={"uuids": [first["uuid"]], "concept": "nanomia bijuga"},
        headers=HEADERS,
    ).json()

    assert page["total"] == len(page["localizations"]) > 0
    assert {loc["concept"] for loc in page["localizations"]} == {"Beroe"}
    assert crop.status_code == 200
    assert labeled["updated"][0]["concept"] == "Nanomia bijuga"
    assert labeled["updated"][0]["verifier"] == "demo"
