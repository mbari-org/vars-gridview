"""M3Client keeps a requests.Session per thread (a Session isn't thread-safe,
and saves write from several threads at once) and one JWT for all of them."""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor

import requests

from vars_gridview.lib.m3.clients import AnnosaurusClient, JWTAuth


class _Response:
    status_code = 200

    def __init__(self, token: str = "") -> None:
        self._token = token

    def raise_for_status(self) -> None:
        pass

    def json(self) -> dict:
        return {"access_token": self._token}


def test_each_thread_has_its_own_session_and_all_share_the_token(monkeypatch) -> None:
    sent: list[tuple[int, int, object]] = []
    tokens = iter(["first", "second"])

    def post(session, url, **kwargs):  # the /auth exchange
        assert kwargs["headers"]["Authorization"].startswith("APIKEY ")
        assert "auth" not in kwargs  # no stale JWT on the key exchange
        return _Response(next(tokens))

    def request(session, method, url, **kwargs):
        sent.append((threading.get_ident(), id(session), kwargs["auth"]))
        return _Response()

    monkeypatch.setattr(requests.Session, "post", post)
    monkeypatch.setattr(requests.Session, "request", request)
    client = AnnosaurusClient("http://annosaurus/v1/", api_key="key")
    assert client.authenticated

    barrier = threading.Barrier(4)

    def put(_n) -> None:
        barrier.wait()  # all four threads alive at once
        client.update_association("a", {})

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(put, range(4)))
    assert len({ident for ident, _s, _a in sent}) == 4
    assert len({session for _i, session, _a in sent}) == 4  # one per thread
    first = sent[0][2]
    assert isinstance(first, JWTAuth) and all(a is first for _i, _s, a in sent)

    client.reauthenticate()  # a new JWT replaces the old one for every thread
    client.update_association("a", {})
    assert sent[-1][2] is not first and sent[-1][2]._token == "second"


def _capture(monkeypatch) -> list[tuple[str, str, dict]]:
    sent: list[tuple[str, str, dict]] = []

    def request(session, method, url, **kwargs):
        sent.append((method, url, kwargs))
        return _Response()

    monkeypatch.setattr(requests.Session, "request", request)
    return sent


def test_localization_calls_use_the_localization_endpoints(monkeypatch) -> None:
    from vars_gridview.lib.m3.query import QueryRequest

    sent = _capture(monkeypatch)
    client = AnnosaurusClient("http://anno/v1")
    client._auth = JWTAuth("t")
    client.put_localization("obs", "bounding_box", {"x": 0.1})
    client.delete_localization("obs", "bounding_box")
    client.get_localization("loc")
    client.localization_query_count(QueryRequest(select=["x"]))
    client.localization_query_download(QueryRequest(select=["x"]))
    client.get_images_by_video_reference("vr", limit=10, offset=20)
    client.count_images_by_video_reference("vr")
    client.get_imaged_moment_by_image_reference("ir")

    assert [(m, u) for m, u, _ in sent] == [
        ("PUT", "http://anno/v1/localizations/obs/bounding_box"),
        ("DELETE", "http://anno/v1/localizations/obs/bounding_box"),
        ("GET", "http://anno/v1/localizations/loc"),
        ("POST", "http://anno/v1/localizations/query/count"),
        ("POST", "http://anno/v1/localizations/query/download"),
        ("GET", "http://anno/v1/fast/images/videoreference/vr"),
        ("GET", "http://anno/v1/fast/images/count/videoreference/vr"),
        ("GET", "http://anno/v1/imagedmoments/imagereference/ir"),
    ]
    assert sent[0][2]["json"] == {"x": 0.1}
    assert sent[3][2]["json"]["select"] == ["x"]
    assert sent[5][2]["params"] == {"limit": 10, "offset": 20}


def test_media_calls_escape_names(monkeypatch) -> None:
    from vars_gridview.lib.m3.clients import VampireSquidClient

    sent = _capture(monkeypatch)
    client = VampireSquidClient("http://vam/v1")
    client.get_media_by_video_reference("vr")
    client.get_media_by_video_sequence("Ventana 4000/a")
    client.get_video_sequences_by_camera("Doc Ricketts")
    assert [u for _, u, _ in sent] == [
        "http://vam/v1/media/videoreference/vr",
        "http://vam/v1/media/videosequence/Ventana%204000%2Fa",
        "http://vam/v1/videosequences/camera/Doc%20Ricketts",
    ]
