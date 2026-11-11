"""User sessions: one set of authenticated M3 clients per signed-in user."""

from __future__ import annotations

import secrets
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from vars_gridview.lib.auth.raziel import authenticate
from vars_gridview.lib.m3 import M3Context
from vars_gridview.server.history import History
from vars_gridview.server.registry import ResultRegistry
from vars_gridview.services.annotation_operations import AnnotationOperations
from vars_gridview.services.annotation_service import AnnotationService
from vars_gridview.services.knowledge_base_service import KnowledgeBaseService
from vars_gridview.services.roi_service import RoiService


@dataclass
class Services:
    """Everything a session talks to; built at sign-in."""

    annosaurus: Any
    vampire_squid: Any
    users: Any
    knowledge_base: Any
    roi: Any
    operations: AnnotationOperations


def services_from_context(context: M3Context, username: str) -> Services:
    knowledge_base = KnowledgeBaseService(context.vars_kb_server, context.vampire_squid)
    annotations = AnnotationService(context.annosaurus, default_observer=username)
    return Services(
        annosaurus=context.annosaurus,
        vampire_squid=context.vampire_squid,
        users=context.vars_user_server,
        knowledge_base=knowledge_base,
        roi=RoiService(skimmer=context.skimmer, beholder=context.beholder),
        operations=AnnotationOperations(annotations, knowledge_base),
    )


def login_with_raziel(raziel_url: str, username: str, password: str) -> Services:
    """Authenticate through Raziel and build the user's services.

    Raises:
        requests.HTTPError: On bad credentials or an unreachable service.
    """
    endpoints = authenticate(raziel_url, username, password)
    return services_from_context(M3Context.from_endpoint_data(endpoints), username)


Login = Callable[[str, str, str], Services]


@dataclass
class UserSession:
    id: str
    username: str
    services: Services
    registry: ResultRegistry = field(default_factory=ResultRegistry)
    history: History = field(default_factory=History)
    video_sequences: dict[str, dict | None] = field(default_factory=dict)
    # Edits to one user's associations run one at a time.
    edit_lock: threading.Lock = field(default_factory=threading.Lock)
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

    def create(self, username: str, services: Services) -> UserSession:
        session = UserSession(
            id=secrets.token_urlsafe(32),
            username=username,
            services=services,
            last_seen=self._clock(),
        )
        with self._lock:
            self._expire()
            # Each sign-in makes a session; keep only a user's most recent
            # few so lost cookies don't pile up memory until they expire.
            mine = sorted(
                (s for s in self._sessions.values() if s.username == username),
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


__all__ = [
    "Login",
    "Services",
    "SessionStore",
    "UserSession",
    "login_with_raziel",
    "services_from_context",
]
