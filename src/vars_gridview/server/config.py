"""Server configuration, read from ``GRIDVIEW_*`` environment variables."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

DEFAULT_RAZIEL_URL = "https://m3.shore.mbari.org/config"
PACKAGED_STATIC_DIR = Path(__file__).parent / "static"


def _bool(value: str) -> bool:
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class ServerConfig:
    """Settings for one server deployment.

    Attributes:
        raziel_url: Raziel config server every user signs in through.
        session_ttl_seconds: Idle time before a session is dropped.
        secure_cookies: Mark the session cookie Secure (set behind HTTPS).
        frame_cache_bytes: Memory budget for decoded frames shared by users.
        max_page_size: Largest page a client may request.
        image_workers: Threads fetching and cropping frames for all users.
        sessions_per_user: Signed-in sessions kept per username.
        static_dir: Built web app to serve, or ``None`` for API only.
    """

    raziel_url: str = DEFAULT_RAZIEL_URL
    session_ttl_seconds: int = 12 * 3600
    secure_cookies: bool = False
    frame_cache_bytes: int = 768 * 1024 * 1024
    max_page_size: int = 20_000
    image_workers: int = 16
    sessions_per_user: int = 3
    static_dir: Path | None = None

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
            frame_cache_bytes=int(env.get("GRIDVIEW_FRAME_CACHE_MB", 768)) * 1024**2,
            max_page_size=int(env.get("GRIDVIEW_MAX_PAGE_SIZE", cls.max_page_size)),
            image_workers=int(env.get("GRIDVIEW_IMAGE_WORKERS", cls.image_workers)),
            static_dir=static_dir if (static_dir / "index.html").exists() else None,
        )


__all__ = ["DEFAULT_RAZIEL_URL", "ServerConfig"]
