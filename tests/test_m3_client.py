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
