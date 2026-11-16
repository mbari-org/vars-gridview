"""Server configuration, read from ``GRIDVIEW_*`` environment variables."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from platformdirs import user_data_path

DEFAULT_RAZIEL_URL = "https://m3.shore.mbari.org/config"
# Not part of the VARS stack, so Raziel doesn't know them.
DEFAULT_EMBEDDINGS_URL = "http://scirocco.shore.mbari.org:5000"
DEFAULT_QDRANT_URL = "http://scirocco.shore.mbari.org:6333"
DEFAULT_QDRANT_COLLECTION = "vars_annotations"
PACKAGED_STATIC_DIR = Path(__file__).parent / "static"


def _bool(value: str) -> bool:
    return value.strip().lower() in {"1", "true", "yes", "on"}


def default_db_path() -> Path:
    return user_data_path("vars-gridview") / "gridview.db"


def _db_path(value: str | None) -> Path | None:
    if value is None:
        return default_db_path()
    return None if value.strip() in {"", ":memory:"} else Path(value).expanduser()


@dataclass(frozen=True)
class ServerConfig:
    """Settings for one server deployment.

    Attributes:
        raziel_url: Raziel config server every user signs in through.
        session_ttl_seconds: Idle time before a session is dropped.
        secure_cookies: Mark the session cookie Secure (set behind HTTPS).
        sessions_per_user: Signed-in sessions kept per username.
        static_dir: Built web app to serve, or ``None`` for API only.
        embeddings_url: Embedding model server (empty disables it).
        qdrant_url: Qdrant holding embeddings of every VARS box (empty
            disables it).
        qdrant_collection: Collection with one point per box, keyed by the
            box's association UUID.
        qdrant_api_key: Qdrant API key, if it needs one.
        db_path: SQLite file of users' saved queries and preferences, or
            ``None`` to keep them in memory only.
    """

    raziel_url: str = DEFAULT_RAZIEL_URL
    session_ttl_seconds: int = 12 * 3600
    secure_cookies: bool = False
    sessions_per_user: int = 3
    static_dir: Path | None = None
    embeddings_url: str = DEFAULT_EMBEDDINGS_URL
    qdrant_url: str = DEFAULT_QDRANT_URL
    qdrant_collection: str = DEFAULT_QDRANT_COLLECTION
    qdrant_api_key: str | None = None
    db_path: Path | None = None

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> ServerConfig:
        env = os.environ if env is None else env
        static = env.get("GRIDVIEW_STATIC_DIR")
        static_dir = Path(static) if static else PACKAGED_STATIC_DIR
        return cls(
            raziel_url=env.get("GRIDVIEW_RAZIEL_URL", DEFAULT_RAZIEL_URL),
            session_ttl_seconds=int(
                env.get("GRIDVIEW_SESSION_TTL_SECONDS", cls.session_ttl_seconds)
            ),
            secure_cookies=_bool(env.get("GRIDVIEW_SECURE_COOKIES", "")),
            static_dir=static_dir if (static_dir / "index.html").exists() else None,
            embeddings_url=env.get("GRIDVIEW_EMBEDDINGS_URL", DEFAULT_EMBEDDINGS_URL),
            qdrant_url=env.get("GRIDVIEW_QDRANT_URL", DEFAULT_QDRANT_URL),
            qdrant_collection=env.get(
                "GRIDVIEW_QDRANT_COLLECTION", DEFAULT_QDRANT_COLLECTION
            ),
            qdrant_api_key=env.get("GRIDVIEW_QDRANT_API_KEY") or None,
            db_path=_db_path(env.get("GRIDVIEW_DB_PATH")),
        )


__all__ = ["DEFAULT_RAZIEL_URL", "ServerConfig", "default_db_path"]
