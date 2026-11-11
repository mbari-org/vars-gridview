"""FastAPI application: JSON API under ``/api`` plus the built web app.

Route handlers are plain ``def`` functions, so FastAPI runs them in its
thread pool; the M3 clients they call are blocking.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from typing import Annotated
from uuid import UUID

import requests
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from vars_gridview import __version__
from vars_gridview.server.config import ServerConfig
from vars_gridview.server.frames import FrameCache, crop_frame, encode_jpeg
from vars_gridview.server.history import Change
from vars_gridview.server.registry import LocalizationRecord
from vars_gridview.server.results import run_query
from vars_gridview.server.schemas import (
    Box,
    ConceptRemap,
    DeletePlan,
    DeleteRequest,
    Failure,
    LabelRequest,
    LoginRequest,
    MutationResult,
    QueryPage,
    QueryRequest,
    RepairResult,
    Restored,
    SelectionRequest,
    SessionInfo,
    TrainingRequest,
    VerifyRequest,
)
from vars_gridview.server.session import (
    Login,
    SessionStore,
    UserSession,
    login_with_raziel,
)
from vars_gridview.services.annotation_operations import (
    BulkResult,
    EditStep,
    UnknownConceptError,
)
from vars_gridview.services.skips import repair_box

_log = logging.getLogger(__name__)

SESSION_COOKIE = "gridview_session"
# Mutating requests must carry this header. Browsers only let same-origin
# scripts set it, which blocks cross-site form posts (CSRF).
CSRF_HEADER = "x-gridview"
IMAGE_CACHE = "private, max-age=604800, immutable"
# A frame that has not loaded by then fails, rather than holding a worker
# while Beholder or the image host is shedding load.
FRAME_DEADLINE_SECONDS = 20.0


def current_session(request: Request) -> UserSession:
    sessions: SessionStore = request.app.state.sessions
    session = sessions.get(request.cookies.get(SESSION_COOKIE))
    if session is None:
        raise HTTPException(401, "Not signed in")
    return session


Session = Annotated[UserSession, Depends(current_session)]


def create_app(
    config: ServerConfig | None = None,
    *,
    login: Login = login_with_raziel,
    sessions: SessionStore | None = None,
) -> FastAPI:
    config = config or ServerConfig()
    sessions = sessions or SessionStore(
        config.session_ttl_seconds, per_user=config.sessions_per_user
    )
    frames = FrameCache(config.frame_cache_bytes)
    # Frame fetches get their own pool so slow image hosts can't use up the
    # threads that serve edits and sign-ins.
    image_pool = ThreadPoolExecutor(config.image_workers, thread_name_prefix="frames")

    app = FastAPI(title="VARS GridView", version=__version__, docs_url="/api/docs")
    app.state.sessions = sessions
    app.state.frames = frames

    @app.middleware("http")
    async def require_csrf_header(request: Request, call_next):
        if (
            request.url.path.startswith("/api/")
            and request.method not in {"GET", "HEAD", "OPTIONS"}
            and request.headers.get(CSRF_HEADER) != "1"
        ):
            return JSONResponse({"detail": "Missing X-GridView header"}, 403)
        return await call_next(request)

    api = APIRouter(prefix="/api")

    # Session

    @api.post("/session")
    def sign_in(body: LoginRequest, response: Response) -> SessionInfo:
        try:
            services = login(config.raziel_url, body.username, body.password)
        except requests.HTTPError as exc:
            status = exc.response.status_code if exc.response is not None else None
            if status in (401, 403):
                raise HTTPException(401, "Incorrect username or password") from exc
            raise HTTPException(502, f"VARS sign-in failed: {exc}") from exc
        except requests.RequestException as exc:
            raise HTTPException(502, f"Could not reach VARS: {exc}") from exc
        session = sessions.create(body.username, services)
        response.set_cookie(
            SESSION_COOKIE,
            session.id,
            httponly=True,
            samesite="lax",
            secure=config.secure_cookies,
            # No max_age: lives until the browser closes; the server's
            # sliding idle timeout decides when the session ends.
        )
        _log.info("%s signed in (%d active sessions)", body.username, len(sessions))
        return SessionInfo(username=session.username)

    @api.get("/session")
    def who_am_i(session: Session) -> SessionInfo:
        return SessionInfo(username=session.username)

    @api.delete("/session", status_code=204)
    def sign_out(request: Request, response: Response) -> None:
        sessions.drop(request.cookies.get(SESSION_COOKIE))
        response.delete_cookie(SESSION_COOKIE)

    # Reference data

    @api.get("/kb/concepts")
    def concepts(session: Session) -> list[str]:
        return sorted(_upstream(session.services.knowledge_base.get_concepts))

    @api.get("/kb/parts")
    def parts(session: Session) -> list[str]:
        return sorted(_upstream(session.services.knowledge_base.get_parts))

    @api.get("/kb/concepts/{concept}/descendants")
    def descendants(concept: str, session: Session) -> list[str]:
        return _upstream(session.services.knowledge_base.get_descendants, concept)

    @api.get("/video-sequences")
    def video_sequences(session: Session) -> list[str]:
        kb = session.services.knowledge_base
        return sorted(_upstream(kb.get_video_sequence_names))

    @api.get("/users")
    def users(session: Session) -> list[str]:
        response = _upstream(session.services.users.get_all_users)
        response.raise_for_status()
        return sorted({u.get("username", "") for u in response.json()} - {""})

    # Query

    @api.post("/query")
    def query(body: QueryRequest, session: Session) -> QueryPage:
        if body.limit > config.max_page_size:
            raise HTTPException(
                422, f"Page size is limited to {config.max_page_size:,}"
            )
        return _upstream(
            run_query,
            session,
            body.constraints,
            body.limit,
            body.offset,
            body.previous_total,
        )

    # Edits

    def respond(
        session: UserSession,
        records: list[LocalizationRecord],
        result: BulkResult,
        missing: list[UUID] = (),
    ) -> MutationResult:
        """Turn an operation's outcome into the client's view of it."""
        failures = [Failure(uuid=u, error=e) for u, e in result.failures.items()]
        failures += [
            Failure(uuid=u, error="Not loaded; run the query again") for u in missing
        ]
        # Deleted here, or found deleted by someone else when reloading.
        deleted = [r.association.uuid for r in records if r.association.deleted]
        for uuid in deleted:
            session.registry.discard(uuid)

        # Send back every edited box, failed ones too (rolled back) so the
        # client resyncs, plus loaded boxes on the same observations: the
        # concept lives on the observation, so they changed as well.
        changed = {r.association.uuid: r for r in records if not r.association.deleted}
        for record in list(changed.values()):
            observation = record.association.observation
            for sibling in session.registry.on_observation(observation.uuid):
                if sibling.association.deleted:
                    continue
                sibling.association.observation.concept = observation.concept
                changed.setdefault(sibling.association.uuid, sibling)
        return MutationResult(
            updated=[r.to_schema() for r in changed.values()],
            deleted=deleted,
            failures=failures,
        )

    def edit(
        session: UserSession,
        uuids: list[UUID],
        apply: Callable[[list], BulkResult],
        delete_dangling: bool = False,
    ) -> MutationResult:
        records, missing = session.registry.records(uuids)
        with session.edit_lock:
            result = apply([r.association for r in records])
        response = respond(session, records, result, missing)
        by_uuid = {r.association.uuid: r for r in records}
        if result.deletion is not None and result.deletion.associations:
            change = Change(
                records={a.uuid: by_uuid[a.uuid] for a in result.deletion.associations},
                deletion=result.deletion,
                delete_dangling=delete_dangling,
            )
            response.change = session.history.add(change)
        elif result.steps:
            change = Change(
                records={
                    s.association.uuid: by_uuid[s.association.uuid]
                    for s in result.steps
                },
                steps=result.steps,
            )
            response.change = session.history.add(change)
        return response

    def change_for(session: UserSession, change_id: str, undone: bool) -> Change:
        change = session.history.get(change_id)
        if change is None:
            raise HTTPException(404, "That change is too old to undo")
        if change.undone != undone:
            raise HTTPException(
                409, "Already undone" if change.undone else "Not undone"
            )
        return change

    def current_steps(session: UserSession, change: Change) -> list[EditStep]:
        """Steps on the registry's copy of each box, if it was loaded again."""
        steps = []
        for step in change.steps:
            record = session.registry.record(step.association.uuid)
            assoc = record.association if record else step.association
            steps.append(EditStep(assoc, step.before, step.after))
        return steps

    def records_of(session: UserSession, change: Change) -> list[LocalizationRecord]:
        return [session.registry.record(u) or r for u, r in change.records.items()]

    @api.post("/history/{change_id}/undo")
    def undo(change_id: str, session: Session) -> MutationResult:
        ops = session.services.operations
        with session.edit_lock:
            change = change_for(session, change_id, undone=False)
            if change.deletion is None:
                steps = current_steps(session, change)
                result = _upstream(ops.revert, steps)
                change.steps = [
                    s for s in steps if s.association.uuid not in result.failures
                ]
                records = records_of(session, change)
            else:
                result = _upstream(ops.undelete, change.deletion)
                records = []
                restored: list[Restored] = []
                kept: dict[UUID, LocalizationRecord] = {}
                for old_uuid, assoc in result.restored.items():
                    old = change.records[old_uuid]
                    record = replace(
                        old, association=assoc, generation=session.registry.generation
                    )
                    session.registry.add(record)
                    kept[assoc.uuid] = record
                    records.append(record)
                    restored.append(
                        Restored(
                            previous_uuid=old_uuid, localization=record.to_schema()
                        )
                    )
                change.records = kept
            change.undone = True
        response = respond(session, records, result)
        if change.deletion is not None:
            response.restored = restored
            restored_uuids = {r.localization.uuid for r in restored}
            response.updated = [
                u for u in response.updated if u.uuid not in restored_uuids
            ]
        response.change = change_id
        return response

    @api.post("/history/{change_id}/redo")
    def redo(change_id: str, session: Session) -> MutationResult:
        ops = session.services.operations
        with session.edit_lock:
            change = change_for(session, change_id, undone=True)
            records = records_of(session, change)
            if change.deletion is None:
                steps = current_steps(session, change)
                result = _upstream(ops.reapply, steps)
                change.steps = [
                    s for s in steps if s.association.uuid not in result.failures
                ]
            else:
                result = _upstream(
                    ops.delete, [r.association for r in records], change.delete_dangling
                )
                change.deletion = result.deletion
                change.records = {
                    a.uuid: change.records[a.uuid] for a in result.deletion.associations
                }
            change.undone = False
        response = respond(session, records, result)
        response.change = change_id
        return response

    @api.post("/localizations/label")
    def label(body: LabelRequest, session: Session) -> MutationResult:
        if body.concept is None and body.part is None:
            raise HTTPException(422, "Choose a concept or a part")
        ops = session.services.operations
        concept = body.concept
        remap = None
        if concept is not None:
            try:
                concept = _upstream(ops.canonical_concept, concept)
            except UnknownConceptError as exc:
                raise HTTPException(422, str(exc)) from exc
            if concept != body.concept:
                remap = ConceptRemap(requested=body.concept, canonical=concept)
        if body.part is not None and body.part not in _upstream(
            session.services.knowledge_base.get_parts
        ):
            raise HTTPException(422, f"'{body.part}' is not a known part")
        result = edit(session, body.uuids, lambda a: ops.label(a, concept, body.part))
        result.concept_remapped = remap
        return result

    @api.post("/localizations/verify")
    def verify(body: VerifyRequest, session: Session) -> MutationResult:
        ops = session.services.operations
        return edit(session, body.uuids, lambda a: ops.set_verified(a, body.verified))

    @api.post("/localizations/training")
    def training(body: TrainingRequest, session: Session) -> MutationResult:
        ops = session.services.operations
        return edit(session, body.uuids, lambda a: ops.set_training(a, body.training))

    @api.post("/localizations/verify-train")
    def verify_train(body: SelectionRequest, session: Session) -> MutationResult:
        ops = session.services.operations
        return edit(session, body.uuids, ops.verify_and_train)

    @api.put("/localizations/{uuid}/box")
    def move_box(uuid: UUID, body: Box, session: Session) -> MutationResult:
        ops = session.services.operations
        box = body.model_dump()
        try:
            return edit(
                session,
                [uuid],
                lambda a: ops.update_box(a[0], box) if a else BulkResult(),
            )
        except (KeyError, ValueError) as exc:
            raise HTTPException(422, str(exc)) from exc

    @api.post("/localizations/delete-plan")
    def delete_plan(body: SelectionRequest, session: Session) -> DeletePlan:
        records, _ = session.registry.records(body.uuids)
        dangling = _upstream(
            session.services.operations.plan_delete, [r.association for r in records]
        )
        return DeletePlan(dangling_observations=len(dangling))

    @api.post("/localizations/delete")
    def delete(body: DeleteRequest, session: Session) -> MutationResult:
        ops = session.services.operations
        dangling = body.delete_dangling_observations
        return _upstream(
            edit,
            session,
            body.uuids,
            lambda a: ops.delete(a, dangling),
            delete_dangling=dangling,
        )

    @api.post("/skipped/repair")
    def repair_skipped(body: SelectionRequest, session: Session) -> RepairResult:
        """Save the corrected box for skipped boxes the query found fixable."""
        ops = session.services.operations
        result = RepairResult()
        with session.edit_lock:
            for uuid in dict.fromkeys(body.uuids):
                known = session.registry.repairable(uuid)
                if known is None:
                    result.failures.append(
                        Failure(
                            uuid=uuid, error="Not fixable here; run the query again"
                        )
                    )
                    continue
                observation_uuid, link_value = known
                fixed = repair_box(link_value)
                try:
                    if fixed is None:
                        raise ValueError("No safe fix")
                    ops.replace_box_data(observation_uuid, uuid, link_value, fixed)
                except (LookupError, RuntimeError, ValueError, KeyError) as exc:
                    result.failures.append(Failure(uuid=uuid, error=str(exc)))
                except requests.RequestException as exc:
                    result.failures.append(Failure(uuid=uuid, error=f"VARS: {exc}"))
                else:
                    session.registry.repaired(uuid)
                    result.repaired.append(uuid)
        return result

    # Images

    async def run_images(fn, *args):
        return await asyncio.get_running_loop().run_in_executor(image_pool, fn, *args)

    def load_frame(session: UserSession, source_id: str):
        source = session.registry.source(source_id)
        if source is None:
            raise HTTPException(404, "Unknown frame; run the query again")
        roi = session.services.roi

        def fetch():
            deadline = time.monotonic() + FRAME_DEADLINE_SECONDS
            return roi.fetch_full_image(
                source.url,
                source.elapsed_time_millis,
                should_cancel=lambda: time.monotonic() > deadline,
            )

        frame = frames.get(source.id, fetch)
        if frame is None:
            raise HTTPException(502, "Could not load this frame")
        return source, frame

    def jpeg(data: bytes) -> Response:
        return Response(
            data, media_type="image/jpeg", headers={"Cache-Control": IMAGE_CACHE}
        )

    @api.get("/sources/{source_id}/frame")
    async def frame(source_id: str, session: Session) -> Response:
        def render() -> bytes:
            _, image = load_frame(session, source_id)
            return encode_jpeg(image, 92)

        return jpeg(await run_images(render))

    @api.get("/sources/{source_id}/crop")
    async def crop(
        source_id: str,
        session: Session,
        x: Annotated[int, Query(ge=0)],
        y: Annotated[int, Query(ge=0)],
        w: Annotated[int, Query(gt=0)],
        h: Annotated[int, Query(gt=0)],
        max: Annotated[int, Query(ge=16, le=1024)] = 320,
    ) -> Response:
        def render() -> bytes:
            source, image = load_frame(session, source_id)
            roi = crop_frame(image, source, x, y, w, h, max)
            if roi is None:
                raise HTTPException(422, "Box is outside the frame")
            return encode_jpeg(roi)

        return jpeg(await run_images(render))

    @api.get("/health")
    def health() -> dict:
        return {"status": "ok", "version": __version__}

    app.include_router(api)
    _mount_web_app(app, config)
    return app


def _upstream(fn, *args, **kwargs):
    """Call an M3-backed function, turning upstream failures into 502s."""
    try:
        return fn(*args, **kwargs)
    except requests.HTTPError as exc:
        raise HTTPException(502, f"VARS request failed: {exc}") from exc
    except requests.RequestException as exc:
        raise HTTPException(502, f"Could not reach VARS: {exc}") from exc
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc


def _mount_web_app(app: FastAPI, config: ServerConfig) -> None:
    static_dir = config.static_dir
    if static_dir is None:
        return
    index = static_dir / "index.html"
    app.mount("/assets", StaticFiles(directory=static_dir / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def web_app(path: str) -> Response:
        if path.startswith("api/"):
            raise HTTPException(404)
        candidate = (static_dir / path).resolve()
        if path and candidate.is_file() and static_dir.resolve() in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


__all__ = ["CSRF_HEADER", "SESSION_COOKIE", "create_app"]
