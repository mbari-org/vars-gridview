"""FastAPI application: sign-in, shared data, and the built web app.

The browser talks to the M3 services (Annosaurus, Skimmer, Beholder, the
knowledge base, Qdrant) itself. The server signs users in through Raziel
and hands the browser its endpoints, keeps what everyone shares (saved
queries, preferences, sign-offs, the activity log) in SQLite, and relays
the embedding model server, which does not allow browser requests (CORS).
"""

from __future__ import annotations

import logging
import time
from dataclasses import asdict
from datetime import datetime, timezone
from typing import Annotated

import httpx
import requests
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from vars_gridview import __version__
from vars_gridview.server.activity import ACTIONS, Activity
from vars_gridview.server.config import ServerConfig
from vars_gridview.server.coverage import Coverage, SignOff
from vars_gridview.server.deps import SESSION_COOKIE, Session
from vars_gridview.server.schemas import (
    ActivityEntry,
    ActivityPage,
    CoverageCount,
    CoverageLookup,
    EndpointInfo,
    LoginRequest,
    NewActivity,
    ReopenRequest,
    SessionDetails,
    SignedForRequest,
    SignFrameRequest,
    SignOffInfo,
    VectorSettings,
)
from vars_gridview.server.session import Login, SessionStore, login_with_raziel
from vars_gridview.server.userdata import UserData
from vars_gridview.server.userdata_routes import userdata_router

_log = logging.getLogger(__name__)

CSRF_HEADER = "X-GridView"
SLOW_SECONDS = 1.0
EMBED_TIMEOUT_SECONDS = 120.0
# Paths the embedding relay passes through; nothing else of that host.
EMBED_PATHS = ("health", "models")
EMBED_PREFIXES = ("embed/image/", "embed/text/")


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
    userdata = userdata or UserData(config.db_path)
    coverage = Coverage(userdata)
    activity = Activity(userdata)
    sessions = sessions or SessionStore(
        config.session_ttl_seconds, per_user=config.sessions_per_user
    )
    vectors = vector_settings or _vector_settings(config)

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

    def details(username: str, endpoints: list[dict]) -> SessionDetails:
        return SessionDetails(
            username=username,
            endpoints=[
                EndpointInfo(
                    name=e.get("name", ""),
                    url=e.get("url", ""),
                    secret=e.get("secret"),
                )
                for e in endpoints
            ],
            vectors=vectors,
        )

    @api.post("/session")
    def sign_in(body: LoginRequest, response: Response) -> SessionDetails:
        try:
            endpoints = login(config.raziel_url, body.username, body.password)
        except requests.HTTPError as exc:
            status = exc.response.status_code if exc.response is not None else None
            if status in (401, 403):
                raise HTTPException(401, "Incorrect username or password") from exc
            raise HTTPException(502, f"VARS sign-in failed: {exc}") from exc
        except requests.RequestException as exc:
            raise HTTPException(502, f"Could not reach VARS: {exc}") from exc
        session = sessions.create(body.username, endpoints)
        response.set_cookie(
            SESSION_COOKIE,
            session.id,
            httponly=True,
            samesite="lax",
            secure=config.secure_cookies,
        )
        _log.info("%s signed in (%d active sessions)", body.username, len(sessions))
        # Where the browser will go (no keys), for checking CORS and outages.
        _log.info(
            "endpoints: %s",
            ", ".join(f"{e.get('name')}={e.get('url')}" for e in endpoints),
        )
        return details(session.username, session.endpoints)

    @api.get("/session")
    def who_am_i(session: Session) -> SessionDetails:
        return details(session.username, session.endpoints)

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
        """Who changed which boxes, newest first, for everyone."""
        unknown = sorted(set(action or []) - set(ACTIONS))
        if unknown:
            raise HTTPException(422, f"Unknown action: {', '.join(unknown)}")
        entries = activity.find(username, action, _utc(since), _utc(until), limit)
        return ActivityPage(
            entries=[ActivityEntry(**asdict(e)) for e in entries],
            users=activity.users(),
        )

    @api.post("/activity", status_code=204)
    def record_activity(body: NewActivity, session: Session) -> None:
        if body.action not in ACTIONS:
            raise HTTPException(422, f"Unknown action: {body.action}")
        activity.add(
            session.username, body.action, [str(b) for b in body.boxes], body.detail
        )

    # Coverage: frames checked per class (LVIS style), shared by everyone.

    def signoff_info(signoff: SignOff) -> SignOffInfo:
        return SignOffInfo(**asdict(signoff))

    @api.post("/coverage/lookup")
    def coverage_lookup(
        body: CoverageLookup, session: Session
    ) -> dict[str, list[SignOffInfo]]:
        found = coverage.lookup([str(m) for m in body.moments])
        return {m: [signoff_info(s) for s in found[m]] for m in found}

    @api.post("/coverage/signed")
    def coverage_signed(
        body: SignedForRequest, session: Session
    ) -> dict[str, list[str]]:
        """Moments signed off for every one of the concepts, with their boxes."""
        return {
            m: sorted(boxes) for m, boxes in coverage.signed_for(body.concepts).items()
        }

    @api.put("/coverage/frames")
    def sign_off(body: SignFrameRequest, session: Session) -> list[SignOffInfo]:
        """Every object of each concept on this frame is boxed (or none is
        there): record it with the frame's boxes of the concept."""
        moments = sorted({str(m) for m in body.moments})
        signed = [
            signoff_info(
                coverage.sign(
                    moments, concept, [str(b) for b in boxes], session.username
                )
            )
            for concept, boxes in sorted(body.boxes.items())
        ]
        every = sorted({str(b) for boxes in body.boxes.values() for b in boxes})
        activity.add(
            session.username,
            "sign-off",
            every or moments,
            ", ".join(sorted(body.boxes)),
        )
        return signed

    @api.post("/coverage/reopen", status_code=204)
    def reopen(body: ReopenRequest, session: Session) -> None:
        moments = sorted({str(m) for m in body.moments})
        coverage.reopen(moments, body.concepts)
        activity.add(
            session.username,
            "reopen",
            [str(b) for b in body.boxes] or moments,
            ", ".join(sorted(set(body.concepts))),
        )

    @api.get("/coverage/counts")
    def coverage_counts(session: Session) -> list[CoverageCount]:
        return [
            CoverageCount(concept=c, exhaustive=e, negative=n)
            for c, (e, n) in sorted(coverage.counts().items())
        ]

    @api.get("/coverage/export")
    def coverage_export(session: Session) -> Response:
        """Every sign-off as TSV, for training pipelines to join with VARS.
        A frame and concept not listed is unknown, not negative."""
        header = [
            "imaged_moment_uuid",
            "concept",
            "status",
            "signed_off_by",
            "signed_off_at",
            "association_uuids",
        ]
        rows = [
            [
                s.moments[0],
                s.concept,
                "negative" if s.negative else "exhaustive",
                s.username,
                s.signed_at,
                ",".join(s.boxes),
            ]
            for s in coverage.all()
        ]
        lines = ["\t".join(r) for r in [header, *rows]]
        return Response(
            "\n".join(lines) + "\n",
            media_type="text/tab-separated-values",
            headers={
                "Content-Disposition": 'attachment; filename="gridview-coverage.tsv"'
            },
        )

    # Embedding relay: the model server sends no CORS headers.

    if config.embeddings_url:
        upstream = httpx.AsyncClient(
            base_url=config.embeddings_url.rstrip("/"),
            timeout=EMBED_TIMEOUT_SECONDS,
        )

        @api.api_route("/embed/{path:path}", methods=["GET", "POST"])
        async def embed(path: str, request: Request, session: Session) -> Response:
            if path not in EMBED_PATHS and not path.startswith(EMBED_PREFIXES):
                raise HTTPException(404)
            try:
                reply = await upstream.request(
                    request.method,
                    f"/{path}",
                    content=await request.body(),
                    headers={
                        k: v
                        for k, v in request.headers.items()
                        if k.lower() == "content-type"
                    },
                )
            except httpx.HTTPError as exc:
                raise HTTPException(502, f"Embedding server: {exc}") from exc
            return Response(
                reply.content,
                status_code=reply.status_code,
                media_type=reply.headers.get("content-type"),
            )

    @api.get("/health")
    def health() -> dict:
        return {"status": "ok", "version": __version__}

    app.include_router(api)
    app.include_router(userdata_router(userdata))
    for router in extra_routers or []:
        app.include_router(router)
    _mount_web_app(app, config)
    return app


def _vector_settings(config: ServerConfig) -> VectorSettings | None:
    if not config.qdrant_url:
        return None
    return VectorSettings(
        qdrant_url=config.qdrant_url,
        qdrant_collection=config.qdrant_collection,
        qdrant_api_key=config.qdrant_api_key,
        embeddings_url="/api/embed" if config.embeddings_url else "",
    )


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
