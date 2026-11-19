"""FastAPI application: sign-in, shared data, and the built web app.

The browser talks to the M3 services (Annosaurus, Skimmer, Beholder, the
knowledge base), Qdrant and the embedding model server itself. The server
signs users in through Raziel and hands the browser its endpoints (one
server can serve several VARS deployments, each a Raziel URL), and
keeps what everyone shares (saved queries, preferences, the activity log)
in SQLite.
"""

from __future__ import annotations

import logging
import time
from dataclasses import asdict
from datetime import datetime, timezone
from typing import Annotated
from urllib.parse import urlsplit

import requests
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from vars_gridview import __version__
from vars_gridview.server.activity import ACTIONS, Activity
from vars_gridview.server.config import ServerConfig, normalize_raziel_url
from vars_gridview.server.deps import SESSION_COOKIE, Session
from vars_gridview.server.schemas import (
    ActivityEntry,
    ActivityPage,
    DetectorInfo,
    EndpointInfo,
    LoginRequest,
    NewActivity,
    SessionDetails,
    SignInOptions,
    VectorChoice,
    VectorSettings,
)
from vars_gridview.server.session import (
    Login,
    SessionStore,
    UserSession,
    login_with_raziel,
)
from vars_gridview.server.userdata import UserData
from vars_gridview.server.userdata_routes import userdata_router

_log = logging.getLogger(__name__)

CSRF_HEADER = "X-GridView"
SLOW_SECONDS = 1.0


def _utc(when: datetime | None) -> str | None:
    """As the log stores times: ISO, UTC (naive times are taken as UTC)."""
    if when is None:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return when.astimezone(timezone.utc).isoformat(timespec="milliseconds")


def create_app(
    config: ServerConfig | None = None,
    *,
    login: Login = login_with_raziel,
    sessions: SessionStore | None = None,
    userdata: UserData | None = None,
    extra_routers: list[APIRouter] | None = None,
    vector_settings: VectorSettings | None = None,
) -> FastAPI:
    config = config or ServerConfig()
    default_url = normalize_raziel_url(config.raziel_url)
    userdata = userdata or UserData(config.db_path, legacy_deployment=default_url)
    activity = Activity(userdata)
    sessions = sessions or SessionStore(
        config.session_ttl_seconds, per_user=config.sessions_per_user
    )
    vectors = vector_settings or _vector_settings(config)
    detector = _detector(config)

    app = FastAPI(title="VARS GridView", version=__version__, docs_url="/api/docs")
    app.state.sessions = sessions
    app.state.userdata = userdata

    @app.middleware("http")
    async def require_csrf_header(request: Request, call_next):
        if (
            request.url.path.startswith("/api/")
            and request.method not in {"GET", "HEAD", "OPTIONS"}
            and request.headers.get(CSRF_HEADER) != "1"
        ):
            return JSONResponse({"detail": "Missing X-GridView header"}, 403)
        return await call_next(request)

    @app.middleware("http")
    async def log_slow(request: Request, call_next):
        start = time.monotonic()
        response = await call_next(request)
        took = time.monotonic() - start
        if took > SLOW_SECONDS and request.url.path.startswith("/api/"):
            _log.info("slow %s %s: %.1fs", request.method, request.url.path, took)
        return response

    api = APIRouter(prefix="/api")

    # Session

    def details(session: UserSession) -> SessionDetails:
        return SessionDetails(
            username=session.username,
            raziel_url=session.deployment,
            endpoints=[
                EndpointInfo(
                    name=e.get("name", ""),
                    url=e.get("url", ""),
                    secret=e.get("secret"),
                )
                for e in session.endpoints
            ],
            vectors=session.vectors,
            detector=detector,
        )

    def deployment(requested: str | None) -> str:
        """The Raziel URL to sign in through, if this server allows it."""
        if not requested or not requested.strip():
            return default_url
        try:
            url = normalize_raziel_url(requested)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if not config.raziel_any and url not in config.deployments:
            raise HTTPException(403, f"This server does not sign in to {url}")
        return url

    def chosen_vectors(choice: VectorChoice | None) -> VectorSettings | None:
        """The vector services a person chose at sign-in, or this server's.
        Only the browser calls them, so any URL will do; this server's
        Qdrant key goes only to this server's Qdrant."""
        if choice is None:
            return vectors
        qdrant = _service_url(choice.qdrant_url, "Qdrant")
        if not qdrant:
            return None
        collection = choice.qdrant_collection.strip()
        if not collection:
            raise HTTPException(422, "Name the Qdrant collection")
        key = None
        if vectors and qdrant == vectors.qdrant_url.rstrip("/"):
            key = vectors.qdrant_api_key
        return VectorSettings(
            qdrant_url=qdrant,
            qdrant_collection=collection,
            qdrant_api_key=key,
            embeddings_url=_service_url(choice.embeddings_url, "Embedding server"),
        )

    @api.get("/sign-in")
    def sign_in_options() -> SignInOptions:
        return SignInOptions(
            default_url=default_url,
            urls=config.deployments,
            any_url=config.raziel_any,
            vectors=VectorChoice(
                qdrant_url=vectors.qdrant_url if vectors else "",
                qdrant_collection=vectors.qdrant_collection
                if vectors
                else config.qdrant_collection,
                embeddings_url=vectors.embeddings_url if vectors else "",
            ),
        )

    @api.post("/session")
    def sign_in(body: LoginRequest, response: Response) -> SessionDetails:
        url = deployment(body.raziel_url)
        chosen = chosen_vectors(body.vectors)
        try:
            endpoints = login(url, body.username, body.password)
        except requests.HTTPError as exc:
            status = exc.response.status_code if exc.response is not None else None
            if status in (401, 403):
                raise HTTPException(401, "Incorrect username or password") from exc
            raise HTTPException(502, f"VARS sign-in failed: {exc}") from exc
        except requests.RequestException as exc:
            raise HTTPException(502, f"Could not reach VARS at {url}: {exc}") from exc
        except (KeyError, TypeError, ValueError) as exc:
            # Something answered, but not as Raziel does.
            raise HTTPException(502, f"{url} is not a Raziel server") from exc
        if not isinstance(endpoints, list):
            raise HTTPException(502, f"{url} is not a Raziel server")
        session = sessions.create(body.username, endpoints, url, chosen)
        response.set_cookie(
            SESSION_COOKIE,
            session.id,
            httponly=True,
            samesite="lax",
            secure=config.secure_cookies,
        )
        _log.info(
            "%s signed in to %s (%d active sessions)",
            body.username,
            url,
            len(sessions),
        )
        # Where the browser will go (no keys), for checking CORS and outages.
        _log.info(
            "endpoints: %s",
            ", ".join(f"{e.get('name')}={e.get('url')}" for e in endpoints),
        )
        return details(session)

    @api.get("/session")
    def who_am_i(session: Session) -> SessionDetails:
        return details(session)

    @api.delete("/session", status_code=204)
    def sign_out(request: Request, response: Response) -> None:
        sessions.drop(request.cookies.get(SESSION_COOKIE))
        response.delete_cookie(SESSION_COOKIE)

    # Activity: the browser reports each change it made in VARS.

    @api.get("/activity")
    def activity_log(
        session: Session,
        username: str | None = None,
        action: Annotated[list[str] | None, Query()] = None,
        since: datetime | None = None,
        until: datetime | None = None,
        limit: Annotated[int, Query(ge=1, le=2000)] = 200,
    ) -> ActivityPage:
        """Who changed which boxes in this deployment, newest first."""
        unknown = sorted(set(action or []) - set(ACTIONS))
        if unknown:
            raise HTTPException(422, f"Unknown action: {', '.join(unknown)}")
        entries = activity.find(
            session.deployment, username, action, _utc(since), _utc(until), limit
        )
        return ActivityPage(
            entries=[ActivityEntry(**asdict(e)) for e in entries],
            users=activity.users(session.deployment),
        )

    @api.post("/activity", status_code=204)
    def record_activity(body: NewActivity, session: Session) -> None:
        if body.action not in ACTIONS:
            raise HTTPException(422, f"Unknown action: {body.action}")
        activity.add(
            session.deployment,
            session.username,
            body.action,
            [str(b) for b in body.boxes],
            body.detail,
        )

    @api.get("/health")
    def health() -> dict:
        return {"status": "ok", "version": __version__}

    app.include_router(api)
    app.include_router(userdata_router(userdata))

    # The proposal detector's weights, for the browser to run.
    @app.get("/api/detector/model.onnx", include_in_schema=False)
    def detector_model(session: Session) -> Response:
        path = config.detector_path
        if path is None or not path.is_file():
            raise HTTPException(404, "No object detector on this server")
        # The URL carries a version, so browsers may keep it.
        return FileResponse(
            path,
            media_type="application/octet-stream",
            headers={"Cache-Control": "private, max-age=31536000, immutable"},
        )

    for router in extra_routers or []:
        app.include_router(router)
    _mount_web_app(app, config)
    return app


def _service_url(url: str, what: str) -> str:
    """An http(s) URL, or a path on this server (the demo's), without a
    trailing slash; empty stays empty."""
    url = url.strip().rstrip("/")
    if not url:
        return ""
    parts = urlsplit(url)
    if url.startswith("/") and not url.startswith("//"):
        return url
    if parts.scheme.lower() in {"http", "https"} and parts.hostname:
        return url
    raise HTTPException(422, f"{what} URL must be http(s): {url!r}")


def _vector_settings(config: ServerConfig) -> VectorSettings | None:
    if not config.qdrant_url:
        return None
    return VectorSettings(
        qdrant_url=config.qdrant_url,
        qdrant_collection=config.qdrant_collection,
        qdrant_api_key=config.qdrant_api_key,
        embeddings_url=config.embeddings_url,
    )


def _detector(config: ServerConfig) -> DetectorInfo | None:
    """Where browsers get the proposal detector, if this server has one."""
    path = config.detector_path
    if config.detector_url:
        url = config.detector_url
    elif path is not None and path.is_file():
        stat = path.stat()
        url = f"/api/detector/model.onnx?v={stat.st_size:x}-{int(stat.st_mtime):x}"
    else:
        if path is not None:
            _log.warning("detector: no file at %s; proposals are off", path)
        return None
    name = config.detector_name or (path.stem if path else url.rsplit("/", 1)[-1])
    return DetectorInfo(name=name, url=url, input_size=config.detector_input_size)


def _mount_web_app(app: FastAPI, config: ServerConfig) -> None:
    static_dir = config.static_dir
    if static_dir is None:
        return
    index = static_dir / "index.html"
    app.mount("/assets", StaticFiles(directory=static_dir / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def web_app(path: str) -> Response:
        if path.startswith(("api/", "demo/")):
            raise HTTPException(404)
        candidate = (static_dir / path).resolve()
        if path and candidate.is_file() and static_dir.resolve() in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


__all__ = ["CSRF_HEADER", "SESSION_COOKIE", "create_app"]
