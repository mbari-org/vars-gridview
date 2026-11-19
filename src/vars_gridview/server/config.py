"""Server configuration, read from ``GRIDVIEW_*`` environment variables."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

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


def normalize_raziel_url(url: str) -> str:
    """A Raziel URL as GridView keys deployments by it: trimmed, no
    trailing slash, scheme and host lowercase.

    Raises:
        ValueError: If it is not an http(s) URL with a host.
    """
    parts = urlsplit(url.strip())
    if parts.scheme.lower() not in {"http", "https"} or not parts.hostname:
        raise ValueError(f"Not an http(s) URL: {url!r}")
    if parts.query or parts.fragment:
        raise ValueError(f"A Raziel URL takes no query or fragment: {url!r}")
    path = parts.path.rstrip("/")
    return f"{parts.scheme.lower()}://{parts.netloc.lower()}{path}"


def _urls(value: str) -> tuple[str, ...]:
    return tuple(normalize_raziel_url(u) for u in value.replace(",", " ").split())


def _db_path(value: str | None) -> Path | None:
    if value is None:
        return default_db_path()
    return None if value.strip() in {"", ":memory:"} else Path(value).expanduser()


@dataclass(frozen=True)
class ServerConfig:
    """Settings for one server deployment.

    Attributes:
        raziel_url: Raziel config server people sign in through unless they
            choose another (the default VARS deployment).
        raziel_urls: Other deployments' Raziel URLs, offered at sign-in.
        raziel_any: Let people sign in through a Raziel URL not listed.
            The server then makes requests to any URL a visitor types.
        session_ttl_seconds: Idle time before a session is dropped.
        secure_cookies: Mark the session cookie Secure (set behind HTTPS).
        sessions_per_user: Signed-in sessions kept per username.
        static_dir: Built web app to serve, or ``None`` for API only.
        embeddings_url: Embedding model server (empty disables it).
        qdrant_url: Qdrant holding embeddings of every VARS box (empty
            disables it). The sign-in page offers it, and people may choose
            another per deployment.
        qdrant_collection: Collection with one point per box, keyed by the
            box's association UUID.
        qdrant_api_key: Qdrant API key, if it needs one.
        db_path: SQLite file of users' saved queries and preferences, or
            ``None`` to keep them in memory only.
        detector_path: ONNX object detector the server hands to browsers
            for object proposals (see README), or ``None``.
        detector_url: The same, hosted elsewhere; wins over the path.
        detector_name: Recorded as each proposal's ``generator``; defaults
            to the file name without its extension.
        detector_input_size: Longest side the detector takes, in pixels.
    """

    raziel_url: str = DEFAULT_RAZIEL_URL
    raziel_urls: tuple[str, ...] = ()
    raziel_any: bool = True
    session_ttl_seconds: int = 12 * 3600
    secure_cookies: bool = False
    sessions_per_user: int = 3
    static_dir: Path | None = None
    embeddings_url: str = DEFAULT_EMBEDDINGS_URL
    qdrant_url: str = DEFAULT_QDRANT_URL
    qdrant_collection: str = DEFAULT_QDRANT_COLLECTION
    qdrant_api_key: str | None = None
    db_path: Path | None = None
    detector_path: Path | None = None
    detector_url: str | None = None
    detector_name: str | None = None
    detector_input_size: int = 1280

    @property
    def deployments(self) -> list[str]:
        """Raziel URLs offered at sign-in, the default first."""
        urls = [normalize_raziel_url(self.raziel_url), *self.raziel_urls]
        return list(dict.fromkeys(urls))

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> ServerConfig:
        env = os.environ if env is None else env
        static = env.get("GRIDVIEW_STATIC_DIR")
        static_dir = Path(static) if static else PACKAGED_STATIC_DIR
        return cls(
            raziel_url=normalize_raziel_url(
                env.get("GRIDVIEW_RAZIEL_URL", DEFAULT_RAZIEL_URL)
            ),
            raziel_urls=_urls(env.get("GRIDVIEW_RAZIEL_URLS", "")),
            raziel_any=_bool(env.get("GRIDVIEW_RAZIEL_ANY", "true")),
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
            detector_path=Path(env["GRIDVIEW_DETECTOR_PATH"]).expanduser()
            if env.get("GRIDVIEW_DETECTOR_PATH")
            else None,
            detector_url=env.get("GRIDVIEW_DETECTOR_URL") or None,
            detector_name=env.get("GRIDVIEW_DETECTOR_NAME") or None,
            detector_input_size=int(
                env.get("GRIDVIEW_DETECTOR_INPUT_SIZE", cls.detector_input_size)
            ),
        )


__all__ = [
    "DEFAULT_RAZIEL_URL",
    "ServerConfig",
    "default_db_path",
    "normalize_raziel_url",
]
