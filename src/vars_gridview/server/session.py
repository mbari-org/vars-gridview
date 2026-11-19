"""User sessions: who is signed in, where, and the M3 endpoints Raziel
gave them.

The browser talks to the M3 services itself; the server only signs users in
through Raziel and hands the endpoints (with their keys) to the browser.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from vars_gridview.lib.auth.raziel import authenticate

# Raziel endpoint descriptors: {"name", "url", "secret", ...}.
Endpoints = list[dict]


LOGIN_TIMEOUT_SECONDS = 15


def login_with_raziel(raziel_url: str, username: str, password: str) -> Endpoints:
    """Authenticate through Raziel and return the user's M3 endpoints.

    Raises:
        requests.HTTPError: On bad credentials or an unreachable service.
    """
    return authenticate(raziel_url, username, password, LOGIN_TIMEOUT_SECONDS)


Login = Callable[[str, str, str], Endpoints]


@dataclass
class UserSession:
    id: str
    username: str
    # The Raziel URL signed in through: which VARS deployment.
    deployment: str = ""
    endpoints: Endpoints = field(default_factory=list)
    # Vector services chosen at sign-in (a VectorSettings), or None.
    vectors: Any = None
    last_seen: float = 0.0


class SessionStore:
    """In-memory sessions keyed by an unguessable cookie value."""

    def __init__(
        self,
        ttl_seconds: int,
        clock: Callable[[], float] = time.monotonic,
        per_user: int = 3,
    ) -> None:
        self._ttl = ttl_seconds
        self._per_user = per_user
        self._clock = clock
        self._sessions: dict[str, UserSession] = {}
        self._lock = threading.Lock()

    def create(
        self,
        username: str,
        endpoints: Endpoints,
        deployment: str = "",
        vectors: Any = None,
    ) -> UserSession:
        session = UserSession(
            id=secrets.token_urlsafe(32),
            username=username,
            deployment=deployment,
            vectors=vectors,
            endpoints=endpoints,
            last_seen=self._clock(),
        )
        with self._lock:
            self._expire()
            # Keep only a user's most recent few, so lost cookies don't pile up.
            mine = sorted(
                (
                    s
                    for s in self._sessions.values()
                    if (s.username, s.deployment) == (username, deployment)
                ),
                key=lambda s: s.last_seen,
            )
            for old in mine[: max(len(mine) - self._per_user + 1, 0)]:
                del self._sessions[old.id]
            self._sessions[session.id] = session
        return session

    def get(self, session_id: str | None) -> UserSession | None:
        if not session_id:
            return None
        with self._lock:
            self._expire()
            session = self._sessions.get(session_id)
            if session is not None:
                session.last_seen = self._clock()
            return session

    def drop(self, session_id: str | None) -> None:
        with self._lock:
            self._sessions.pop(session_id or "", None)

    def __len__(self) -> int:
        with self._lock:
            return len(self._sessions)

    def _expire(self) -> None:
        cutoff = self._clock() - self._ttl
        for sid in [s.id for s in self._sessions.values() if s.last_seen < cutoff]:
            del self._sessions[sid]


__all__ = ["Endpoints", "Login", "SessionStore", "UserSession", "login_with_raziel"]
