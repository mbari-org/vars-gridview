"""FastAPI application: JSON API under ``/api`` plus the built web app.

Route handlers are plain ``def`` functions, so FastAPI runs them in its
thread pool; the M3 clients they call are blocking.
"""

from __future__ import annotations

import asyncio
import builtins
import logging
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, replace
from datetime import datetime, timezone
from functools import partial
from typing import Annotated
from uuid import UUID

import cv2
import numpy as np
import requests
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from vars_gridview import __version__
from vars_gridview.server.activity import ACTIONS, Activity
from vars_gridview.server.balance import training_balance
from vars_gridview.server.config import ServerConfig
from vars_gridview.server.coverage import Coverage, SignOff, drop_covered, split_terms
from vars_gridview.server.deps import SESSION_COOKIE, Session
from vars_gridview.server.frames import (
    FrameCache,
    FrameSource,
    crop_frame,
    encode_jpeg,
    fit,
    frame_box,
)
from vars_gridview.server.history import Change
from vars_gridview.server.registry import LocalizationRecord
from vars_gridview.server.results import (
    frame_boxes,
    frames_boxes,
    load_boxes,
    run_query,
    run_vector_query,
)
from vars_gridview.server.schemas import (
    ActivityEntry,
    ActivityPage,
    Arrangement,
    AssociationInfo,
    BalanceRequest,
    Box,
    ClassifyRequest,
    ConceptBalanceInfo,
    ConceptRemap,
    Constraint,
    CoverageLookup,
    CreateRequest,
    DeletePlan,
    DeleteRequest,
    DiveIdentitiesInfo,
    DuplicatePair,
    DuplicatesRequest,
    DuplicatesResult,
    Failure,
    FramesRequest,
    IdentityNumber,
    IdentityRequest,
    LabelRequest,
    Localization,
    LoginRequest,
    MapRequest,
    MutationResult,
    ObservationInfo,
    PopulationRequest,
    QueryPage,
    QueryRequest,
    RepairResult,
    Restored,
    SelectionRequest,
    SessionInfo,
    SignOffInfo,
    SignOffRequest,
    SimilarityRequest,
    Suggestion,
    TrainingRequest,
    VerifyRequest,
)
from vars_gridview.server.session import (
    Login,
    SessionStore,
    UserSession,
    login_with_raziel,
)
from vars_gridview.server.userdata import UserData
from vars_gridview.server.userdata_routes import userdata_router
from vars_gridview.server.vectors import CropLoader, VectorService
from vars_gridview.services.annotation_operations import (
    BulkResult,
    EditStep,
    UnknownConceptError,
)
from vars_gridview.services.classify import relate
from vars_gridview.services.display import (
    correct_color,
    fix_fringes,
    measure_color,
    parse_effects,
)
from vars_gridview.services.display import sharpen as display_sharpen
from vars_gridview.services.identity import (
    IDENTITY_LINK,
    as_number,
    load_identities,
    set_identities,
)
from vars_gridview.services.image_metrics import measure
from vars_gridview.services.observation_links import set_links
from vars_gridview.services.population import POPULATION_LINK
from vars_gridview.services.skips import repair_box
from vars_gridview.services.vectors import (
    EmbeddingClient,
    VectorServiceError,
    VectorStore,
)

_log = logging.getLogger(__name__)

# Mutating requests must carry this header. Browsers only let same-origin
# scripts set it, which blocks cross-site form posts (CSRF).
CSRF_HEADER = "x-gridview"
IMAGE_CACHE = "private, max-age=604800, immutable"
# A frame that has not loaded by then fails, rather than holding a worker
# while Beholder or the image host is shedding load.
FRAME_DEADLINE_SECONDS = 20.0
# Requests and frame loads slower than this are logged with their time.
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
    vectors: VectorService | None = None,
    userdata: UserData | None = None,
) -> FastAPI:
    config = config or ServerConfig()
    userdata = userdata or UserData(config.db_path)
    coverage = Coverage(userdata)
    activity = Activity(userdata)
    vectors = vectors or _vector_service(config)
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
        terms = split_terms(body.constraints)
        constraints = terms.constraints
        if terms.signed:
            moments = coverage.signed_for(terms.signed)
            if not moments:
                return QueryPage(
                    total=0, offset=0, limit=body.limit, localizations=[], skipped=0
                )
            constraints = [
                *constraints,
                Constraint(column="imaged_moment_uuid", in_=sorted(moments)),
            ]
        keep = None
        if terms.unsigned:
            signed = coverage.signed_for(terms.unsigned)
            keep = partial(drop_covered, concepts=terms.unsigned, signed=signed)
        if body.vector is not None:
            return _upstream(
                run_vector_query,
                session,
                constraints,
                body.vector,
                vectors,
                cropper(session),
                keep,
            )
        return _upstream(
            run_query,
            session,
            constraints,
            body.limit,
            body.offset,
            body.previous_total,
            keep,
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
        action: str,
        detail: str = "",
        delete_dangling: bool = False,
    ) -> MutationResult:
        records, missing = session.registry.records(uuids)
        with session.edit_lock:
            result = apply([r.association for r in records])
        response = respond(session, records, result, missing)
        by_uuid = {r.association.uuid: r for r in records}
        if result.deletion is not None and result.deletion.associations:
            change = Change(
                kind="delete",
                records={a.uuid: by_uuid[a.uuid] for a in result.deletion.associations},
                deletion=result.deletion,
                delete_dangling=delete_dangling,
            )
            response.change = session.history.add(change)
        elif result.steps:
            change = Change(
                kind="edit",
                records={
                    s.association.uuid: by_uuid[s.association.uuid]
                    for s in result.steps
                },
                steps=result.steps,
            )
            response.change = session.history.add(change)
        # Only boxes the edit changed; setting a value a box already had is no change.
        if result.deletion is not None:
            changed = [str(a.uuid) for a in result.deletion.associations]
        else:
            changed = [str(s.association.uuid) for s in result.steps]
        activity.add(session.username, action, changed, detail)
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

    def records_of(session: UserSession, change: Change) -> list[LocalizationRecord]:
        return [session.registry.record(u) or r for u, r in change.records.items()]

    # Undo and redo: an edit swaps states; a delete and a create each undo
    # with the other's action, so both come down to taking boxes away and
    # bringing them back.

    def swap_states(
        session: UserSession, change: Change, forward: bool
    ) -> MutationResult:
        ops = session.services.operations
        steps = []
        for step in change.steps:
            record = session.registry.record(step.association.uuid)
            assoc = record.association if record else step.association
            steps.append(EditStep(assoc, step.before, step.after))
        result = _upstream(ops.reapply if forward else ops.revert, steps)
        # Only what moved is part of the change from now on.
        change.steps = [s for s in steps if s.association.uuid not in result.failures]
        return respond(session, records_of(session, change), result)

    def take_away(
        session: UserSession, change: Change, dangling: bool
    ) -> MutationResult:
        records = records_of(session, change)
        result = _upstream(
            session.services.operations.delete,
            [r.association for r in records],
            dangling,
        )
        change.deletion = result.deletion
        change.records = {
            a.uuid: change.records[a.uuid] for a in result.deletion.associations
        }
        return respond(session, records, result)

    def bring_back(session: UserSession, change: Change) -> MutationResult:
        result = _upstream(session.services.operations.undelete, change.deletion)
        records: list[LocalizationRecord] = []
        restored: list[Restored] = []
        for old_uuid, assoc in result.restored.items():
            record = replace(
                change.records[old_uuid],
                association=assoc,
                generation=session.registry.generation,
            )
            session.registry.add(record)
            records.append(record)
            restored.append(
                Restored(previous_uuid=old_uuid, localization=record.to_schema())
            )
        change.records = {r.association.uuid: r for r in records}
        response = respond(session, records, result)
        back = {r.localization.uuid for r in restored}
        response.updated = [u for u in response.updated if u.uuid not in back]
        response.restored = restored
        return response

    def swap_identities(
        session: UserSession, change: Change, forward: bool
    ) -> MutationResult:
        values = {
            obs: (after if forward else before)
            for obs, before, after in change.identities
        }
        result = _upstream(
            set_links, session.services.operations.annotations, change.link, values
        )
        done = {str(o): v for o, v in values.items() if o not in result.failures}
        failures = [Failure(uuid=o, error=e) for o, e in result.failures.items()]
        remember_links(session, change.link, done)
        if change.link == POPULATION_LINK:
            return MutationResult(populations=done, failures=failures)
        return MutationResult(identities=done, failures=failures)

    def remember_links(
        session: UserSession, link: str, values: dict[str, str | None]
    ) -> None:
        """Keep loaded boxes' identity or group in step with VARS."""
        field = "population" if link == POPULATION_LINK else "identity"
        for obs, value in values.items():
            for record in session.registry.on_observation(UUID(obs)):
                setattr(record, field, value)

    @api.post("/history/{change_id}/undo")
    def undo(change_id: str, session: Session) -> MutationResult:
        with session.edit_lock:
            change = change_for(session, change_id, undone=False)
            if change.kind == "identity":
                response = swap_identities(session, change, forward=False)
            elif change.kind == "edit":
                response = swap_states(session, change, forward=False)
            elif change.kind == "delete":
                response = bring_back(session, change)
            else:
                response = take_away(session, change, dangling=True)
            change.undone = True
        log_travel(session, "undo", change, response)
        response.change = change_id
        return response

    @api.post("/history/{change_id}/redo")
    def redo(change_id: str, session: Session) -> MutationResult:
        with session.edit_lock:
            change = change_for(session, change_id, undone=True)
            if change.kind == "identity":
                response = swap_identities(session, change, forward=True)
            elif change.kind == "edit":
                response = swap_states(session, change, forward=True)
            elif change.kind == "delete":
                response = take_away(session, change, change.delete_dangling)
            else:
                response = bring_back(session, change)
            change.undone = False
        log_travel(session, "redo", change, response)
        response.change = change_id
        return response

    def log_travel(
        session: UserSession, action: str, change: Change, response: MutationResult
    ) -> None:
        if change.kind == "identity":
            observations = {*response.identities, *response.populations}
            boxes = [
                str(r.association.uuid)
                for o in observations
                for r in session.registry.on_observation(UUID(o))
            ]
            what = "group" if change.link == POPULATION_LINK else "identity"
        else:
            boxes = (
                [str(u.uuid) for u in response.updated]
                + [str(u.uuid) for u in response.created]
                + [str(r.localization.uuid) for r in response.restored]
                + [str(u) for u in response.deleted]
            )
            what = change.kind
        activity.add(session.username, action, boxes, what)

    # Observations and identity references

    @api.get("/localizations/{uuid}/observation")
    def observation_info(uuid: UUID, session: Session) -> ObservationInfo:
        """The box's observation as VARS has it now, with its other associations."""
        record = session.registry.record(uuid)
        if record is None:
            raise HTTPException(404, "Not loaded; run the query again")
        ops = session.services.operations
        data = _upstream(
            ops.annotations.get_observation, record.association.observation.uuid
        )
        associations = data.get("associations", [])
        return ObservationInfo(
            uuid=data.get("uuid") or record.association.observation.uuid,
            concept=data.get("concept", record.association.concept),
            observer=data.get("observer"),
            group=data.get("group"),
            activity=data.get("activity"),
            observation_timestamp=data.get("observation_timestamp"),
            duration_millis=data.get("duration_millis"),
            associations=[
                AssociationInfo(**{k: a.get(k) for k in AssociationInfo.model_fields})
                for a in associations
                if a.get("link_name") != "bounding box"
            ],
            boxes=sum(1 for a in associations if a.get("link_name") == "bounding box"),
        )

    @api.get("/identities")
    def dive_identities(sequence: str, session: Session) -> DiveIdentitiesInfo:
        """Identity references used in a dive (video sequence)."""
        dive = _upstream(load_identities, session.services.annosaurus, sequence)
        return DiveIdentitiesInfo(
            sequence=sequence,
            by_observation={str(o): v for o, v in dive.by_observation.items()},
            numbers=sorted(
                (IdentityNumber(value=v, concepts=c) for v, c in dive.concepts.items()),
                key=lambda n: (
                    as_number(n.value) is None,
                    as_number(n.value) or 0,
                    n.value,
                ),
            ),
            next=dive.next_number(),
        )

    @api.post("/localizations/identity")
    def set_identity(body: IdentityRequest, session: Session) -> MutationResult:
        """Mark boxes' observations as one individual (or unmark them)."""
        records, missing = session.registry.records(body.uuids)
        if not records:
            raise HTTPException(
                404, "None of those boxes are loaded; run the query again"
            )
        sequences = {r.video.get("video_sequence_name") for r in records}
        if len(sequences) != 1 or None in sequences:
            raise HTTPException(
                422,
                "Identity numbers belong to one dive; choose boxes from a single dive",
            )
        ops = session.services.operations
        with session.edit_lock:
            value = body.value.strip() if body.value else None
            if body.new:
                dive = _upstream(
                    load_identities, session.services.annosaurus, sequences.pop()
                )
                value = str(dive.next_number())
            observations = list(
                dict.fromkeys(r.association.observation.uuid for r in records)
            )
            result = _upstream(
                set_identities, ops.annotations, dict.fromkeys(observations, value)
            )
            steps = [
                (o, before, after)
                for o, (before, after) in result.changed.items()
                if before != after
            ]
            change_id = (
                session.history.add(
                    Change(kind="identity", records={}, identities=steps)
                )
                if steps
                else None
            )
        failures = [
            Failure(
                uuid=r.association.uuid,
                error=result.failures[r.association.observation.uuid],
            )
            for r in records
            if r.association.observation.uuid in result.failures
        ] + [Failure(uuid=u, error="Not loaded; run the query again") for u in missing]
        changed_obs = {o for o, _, _ in steps}
        activity.add(
            session.username,
            "identity",
            [
                str(r.association.uuid)
                for r in records
                if r.association.observation.uuid in changed_obs
            ],
            f"#{value}" if value else "unlinked",
        )
        identities = {str(o): after for o, (_, after) in result.changed.items()}
        remember_links(session, IDENTITY_LINK, identities)
        return MutationResult(
            identities=identities,
            failures=failures,
            change=change_id,
        )

    @api.post("/localizations/population")
    def set_population(body: PopulationRequest, session: Session) -> MutationResult:
        """Mark boxes as drawn around a group of N (999: a bunch), or not."""
        records, missing = session.registry.records(body.uuids)
        if not records:
            raise HTTPException(
                404, "None of those boxes are loaded; run the query again"
            )
        ops = session.services.operations
        observations = list(
            dict.fromkeys(r.association.observation.uuid for r in records)
        )
        with session.edit_lock:
            result = _upstream(
                set_links,
                ops.annotations,
                POPULATION_LINK,
                dict.fromkeys(observations, body.value),
            )
            after = {str(o): a for o, (_, a) in result.changed.items()}
            remember_links(session, POPULATION_LINK, after)
            steps = [(o, b, a) for o, (b, a) in result.changed.items() if b != a]
            change_id = (
                session.history.add(
                    Change(
                        kind="identity",
                        records={},
                        identities=steps,
                        link=POPULATION_LINK,
                    )
                )
                if steps
                else None
            )
        failures = [
            Failure(
                uuid=r.association.uuid,
                error=result.failures[r.association.observation.uuid],
            )
            for r in records
            if r.association.observation.uuid in result.failures
        ] + [Failure(uuid=u, error="Not loaded; run the query again") for u in missing]
        changed_obs = {o for o, _, _ in steps}
        activity.add(
            session.username,
            "group",
            [
                str(r.association.uuid)
                for r in records
                if r.association.observation.uuid in changed_obs
            ],
            body.value or "one",
        )
        return MutationResult(populations=after, failures=failures, change=change_id)

    # Class balance

    @api.post("/balance")
    def balance(body: BalanceRequest, session: Session) -> list[ConceptBalanceInfo]:
        """Training boxes per concept, with how many frames are signed off."""
        terms = split_terms(body.constraints)
        constraints = terms.constraints
        if terms.signed:
            moments = coverage.signed_for(terms.signed)
            if not moments:
                return []
            constraints = [
                *constraints,
                Constraint(column="imaged_moment_uuid", in_=sorted(moments)),
            ]
        counts = _upstream(training_balance, session.services.annosaurus, constraints)
        signed = coverage.counts()
        out = [
            ConceptBalanceInfo(
                concept=b.concept,
                training=b.training,
                verified=b.verified,
                exhaustive=signed.get(b.concept, (0, 0))[0],
                negative=signed.get(b.concept, (0, 0))[1],
            )
            for b in counts
        ]
        if body.constraints:
            return out
        # Across all of VARS, classes checked for but not yet in training count too.
        seen = {b.concept for b in counts}
        out += [
            ConceptBalanceInfo(
                concept=c, training=0, verified=0, exhaustive=e, negative=n
            )
            for c, (e, n) in sorted(signed.items())
            if c not in seen
        ]
        return out

    # Activity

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
        entries = activity.find(
            username,
            action,
            _utc(since),
            _utc(until),
            limit,
        )
        return ActivityPage(
            entries=[ActivityEntry(**asdict(e)) for e in entries],
            users=activity.users(),
        )

    # Frames

    @api.get("/sources/{source_id}/boxes")
    def boxes_on_frame(source_id: str, session: Session) -> list[Localization]:
        """Every box on a frame, including ones the query did not return."""
        boxes = _upstream(frame_boxes, session, source_id)
        if boxes is None:
            raise HTTPException(404, "Unknown frame; run the query again")
        return boxes

    @api.post("/frames/boxes")
    def boxes_on_frames(
        body: FramesRequest, session: Session
    ) -> dict[str, list[Localization]]:
        """Every box on several frames at once; unknown frames are left out."""
        return _upstream(frames_boxes, session, body.source_ids)

    # Coverage: frames checked per class (LVIS style), shared by everyone.

    def signoff_info(signoff: SignOff) -> SignOffInfo:
        return SignOffInfo(**asdict(signoff))

    @api.post("/coverage/lookup")
    def coverage_lookup(
        body: CoverageLookup, session: Session
    ) -> dict[str, list[SignOffInfo]]:
        found = coverage.lookup([str(m) for m in body.moments])
        return {m: [signoff_info(s) for s in found[m]] for m in found}

    @api.put("/coverage/frames/{source_id}")
    def sign_off(
        source_id: str, body: SignOffRequest, session: Session
    ) -> list[SignOffInfo]:
        """Every object of each concept on this frame is boxed (or there is
        none): record it, with the frame's boxes of the concept as VARS has
        them now (loaded fresh, not taken from the client)."""
        concepts = sorted(set(body.concepts))
        known = _upstream(session.services.knowledge_base.get_concepts)
        unknown = [c for c in concepts if c not in known]
        if unknown:
            raise HTTPException(422, f"Not in the knowledge base: {', '.join(unknown)}")
        boxes = _upstream(frame_boxes, session, source_id)
        if boxes is None:
            raise HTTPException(404, "Unknown frame; run the query again")
        moments = sorted(frame_moments(session, source_id, boxes))
        signed = [
            signoff_info(
                coverage.sign(
                    moments,
                    concept,
                    [str(b.uuid) for b in boxes if b.concept == concept],
                    session.username,
                )
            )
            for concept in concepts
        ]
        # The frame's boxes, so the entry opens the frame even for a negative.
        activity.add(
            session.username,
            "sign-off",
            [str(b.uuid) for b in boxes],
            ", ".join(concepts),
        )
        return signed

    @api.delete("/coverage/frames/{source_id}", status_code=204)
    def reopen(
        source_id: str,
        session: Session,
        concept: Annotated[list[str], Query(min_length=1)],
    ) -> None:
        known = session.registry.on_source(source_id)
        if not known:
            raise HTTPException(404, "Unknown frame; run the query again")
        coverage.reopen(sorted(frame_moments(session, source_id)), concept)
        activity.add(
            session.username,
            "reopen",
            [str(r.association.uuid) for r in known],
            ", ".join(sorted(set(concept))),
        )

    def frame_moments(
        session: UserSession, source_id: str, boxes: list[Localization] | None = None
    ) -> set[str]:
        return {str(b.imaged_moment_uuid) for b in boxes or []} | {
            str(r.association.observation.imaged_moment_uuid)
            for r in session.registry.on_source(source_id)
        }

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

    @api.post("/localizations")
    def create(body: CreateRequest, session: Session) -> MutationResult:
        """Draw a new box on a loaded frame, as a new observation."""
        ops = session.services.operations
        on_frame = session.registry.on_source(body.source_id)
        if not on_frame:
            raise HTTPException(404, "Unknown frame; run the query again")
        try:
            concept = _upstream(ops.canonical_concept, body.concept)
        except UnknownConceptError as exc:
            raise HTTPException(422, str(exc)) from exc
        part = body.part or "self"
        if part != "self" and part not in _upstream(
            session.services.knowledge_base.get_parts
        ):
            raise HTTPException(422, f"'{body.part}' is not a known part")
        # Any box on the frame knows its moment, video and image.
        template = on_frame[0]
        image_reference = template.association.image_reference_uuid
        with session.edit_lock:
            try:
                assoc = _upstream(
                    ops.create,
                    imaged_moment_uuid=template.association.observation.imaged_moment_uuid,
                    video_reference_uuid=template.video.get("video_reference_uuid"),
                    recorded_timestamp=template.recorded_timestamp.isoformat()
                    if template.recorded_timestamp
                    else None,
                    elapsed_time_millis=template.video.get("elapsed_time_millis"),
                    concept=concept,
                    part=part,
                    box=body.box.model_dump(),
                    extra={"image_reference_uuid": str(image_reference)}
                    if template.is_image and image_reference
                    else None,
                    group=template.association.observation.group or None,
                )
            except (KeyError, ValueError) as exc:
                raise HTTPException(422, str(exc)) from exc
            record = replace(
                template, association=assoc, generation=session.registry.generation
            )
            session.registry.add(record)
            change_id = session.history.add(
                Change(kind="create", records={assoc.uuid: record})
            )
        remap = (
            ConceptRemap(requested=body.concept, canonical=concept)
            if concept != body.concept
            else None
        )
        activity.add(session.username, "draw", [str(assoc.uuid)], concept)
        return MutationResult(
            created=[record.to_schema()], change=change_id, concept_remapped=remap
        )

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
        detail = " / ".join(x for x in (concept, body.part) if x)
        result = edit(
            session,
            body.uuids,
            lambda a: ops.label(a, concept, body.part),
            "label",
            detail,
        )
        result.concept_remapped = remap
        return result

    @api.post("/localizations/verify")
    def verify(body: VerifyRequest, session: Session) -> MutationResult:
        ops = session.services.operations
        return edit(
            session,
            body.uuids,
            lambda a: ops.set_verified(a, body.verified),
            "verify" if body.verified else "unverify",
        )

    @api.post("/localizations/training")
    def training(body: TrainingRequest, session: Session) -> MutationResult:
        ops = session.services.operations
        return edit(
            session,
            body.uuids,
            lambda a: ops.set_training(a, body.training),
            "train" if body.training else "untrain",
        )

    @api.post("/localizations/verify-train")
    def verify_train(body: SelectionRequest, session: Session) -> MutationResult:
        ops = session.services.operations
        return edit(session, body.uuids, ops.verify_and_train, "verify-train")

    @api.put("/localizations/{uuid}/box")
    def move_box(uuid: UUID, body: Box, session: Session) -> MutationResult:
        ops = session.services.operations
        box = body.model_dump()
        try:
            return edit(
                session,
                [uuid],
                lambda a: ops.update_box(a[0], box) if a else BulkResult(),
                "move",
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
            "delete",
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
        return source, frame_of(session, source)

    def frame_of(session: UserSession, source: FrameSource):
        roi = session.services.roi

        def fetch():
            start = time.monotonic()
            deadline = start + FRAME_DEADLINE_SECONDS
            frame = roi.fetch_full_image(
                source.url,
                source.elapsed_time_millis,
                should_cancel=lambda: time.monotonic() > deadline,
            )
            took = time.monotonic() - start
            if took > SLOW_SECONDS or frame is None:
                _log.info(
                    "frame %s (%s) %s in %.1fs",
                    source.id,
                    "video" if source.is_video else "image",
                    "failed" if frame is None else "loaded",
                    took,
                )
            return frame

        frame = frames.get(source.id, fetch)
        if frame is None:
            raise HTTPException(502, "Could not load this frame")
        return frame

    def skim(
        session: UserSession,
        source: FrameSource,
        x: int,
        y: int,
        w: int,
        h: int,
        max_side: int,
    ) -> np.ndarray | None:
        """A box's crop from Skimmer, fit within *max_side*.

        Skimmer caches frames and crops for every client, and fetches video
        frames through Beholder itself.
        """
        box = frame_box(source, x, y, w, h)
        if box is None:
            return None
        start = time.monotonic()
        roi = session.services.roi.fetch_crop(
            source.url, *box, elapsed_time_millis=source.elapsed_time_millis
        )
        took = time.monotonic() - start
        if took > SLOW_SECONDS or roi is None:
            _log.info(
                "skimmer %s (%s) %s in %.1fs",
                source.id,
                "video" if source.is_video else "image",
                "failed" if roi is None else "cropped",
                took,
            )
        return None if roi is None or not roi.size else fit(roi, max_side)

    def cropper(session: UserSession) -> CropLoader:
        """Tight crops of boxes, cut like those in Qdrant, for embedding."""

        def crop(record: LocalizationRecord) -> bytes | None:
            a = record.association
            roi = skim(session, record.source, a.x, a.y, a.width, a.height, 1024)
            if roi is None:
                return None
            ok, png = cv2.imencode(".png", roi)
            return png.tobytes() if ok else None

        return crop

    # Embeddings

    def loaded(session: UserSession, uuids: list[UUID]) -> list[LocalizationRecord]:
        records, _ = session.registry.records(uuids)
        if not records:
            raise HTTPException(
                404, "None of those boxes are loaded; run the query again"
            )
        return records

    @api.get("/vectors/status")
    def vector_status(session: Session) -> dict:
        return vectors.status()

    @api.post("/vectors/similarity")
    def similarity(body: SimilarityRequest, session: Session) -> dict[str, float]:
        """Each box's similarity to the closest example box, or to a description."""
        if not body.anchors and not body.text:
            raise HTTPException(422, "Give example boxes or a description")
        records = loaded(session, body.uuids)
        anchors = loaded(session, body.anchors) if body.anchors else []
        scores = _vectors(
            vectors.similarity,
            records,
            anchors,
            body.model,
            cropper(session),
            body.text,
        )
        return {str(u): s for u, s in scores.items()}

    @api.post("/vectors/classify")
    def classify(body: ClassifyRequest, session: Session) -> dict[str, Suggestion]:
        """What each box's nearest neighbors across VARS say it is."""
        records = loaded(session, body.uuids)
        kb = session.services.knowledge_base
        known: dict[str, bool] = {}

        def is_concept(name: str) -> bool:
            # Only suggest what can be applied as a label.
            if name not in known:
                known[name] = bool(kb.get_concept_name(name))
            return known[name]

        results = _vectors(
            vectors.classify,
            records,
            body.model,
            cropper(session),
            body.k,
            body.threshold,
            is_concept,
        )
        # Place each suggestion against the label in the concept tree, so a
        # genus next to its species isn't flagged as a mistake.
        tree: dict[str, list[str]] = {}

        def descendants(name: str) -> list[str]:
            if name not in tree:
                tree[name] = list(kb.get_descendants(name) or [])
            return tree[name]

        by_uuid = {r.association.uuid: r for r in records}
        for uuid, c in results.items():
            name = c.suggestion.name if c.suggestion else None
            c.relation = relate(name, by_uuid[uuid].association.concept, descendants)
        return {
            str(u): Suggestion.model_validate(asdict(c)) for u, c in results.items()
        }

    @api.post("/vectors/duplicates")
    def near_duplicates(body: DuplicatesRequest, session: Session) -> DuplicatesResult:
        """Nearly identical boxes anywhere in VARS, as pairs; copies the
        client has not loaded come back with them, ready to edit."""
        records = loaded(session, body.uuids)
        pairs = _vectors(
            vectors.near_duplicates,
            records,
            body.model,
            cropper(session),
            body.threshold,
            body.k,
        )
        given = {str(r.association.uuid) for r in records}
        others = sorted({b for _, b, _ in pairs if b not in given})
        boxes = _upstream(load_boxes, session, others) if others else []
        # Qdrant can lag VARS: drop pairs whose copy is gone.
        present = given | {str(b.uuid) for b in boxes}
        return DuplicatesResult(
            pairs=[
                DuplicatePair(a=a, b=UUID(b), score=score)
                for a, b, score in pairs
                if b in present
            ],
            boxes=boxes,
        )

    @api.post("/vectors/arrange")
    def arrange(body: MapRequest, session: Session) -> dict[str, Arrangement]:
        """Outlier scores within each label, and a look-alikes-together order."""
        records = loaded(session, body.uuids)
        out = _vectors(vectors.arrange, records, body.model, cropper(session))
        return {str(u): Arrangement(**a) for u, a in out.items()}

    @api.post("/vectors/map")
    def embedding_map(
        body: MapRequest, session: Session
    ) -> dict[str, tuple[float, float]]:
        """A 2D layout of boxes by embedding, in [0, 1]."""
        records = loaded(session, body.uuids)
        layout = _vectors(vectors.project, records, body.model, cropper(session))
        return {str(u): xy for u, xy in layout.items()}

    # Color corrections by frame; measuring is ~3 ms, but a page of tiles
    # shares frames.
    colors: OrderedDict[str, np.ndarray] = OrderedDict()
    color_lock = threading.Lock()

    def color_of(source_id: str, image) -> np.ndarray:
        with color_lock:
            if source_id in colors:
                colors.move_to_end(source_id)
                return colors[source_id]
        params = measure_color(image)
        with color_lock:
            colors[source_id] = params
            while len(colors) > 5000:
                colors.popitem(last=False)
        return params

    def jpeg(data: bytes) -> Response:
        return Response(
            data, media_type="image/jpeg", headers={"Cache-Control": IMAGE_CACHE}
        )

    @api.get("/sources/{source_id}/frame")
    async def frame(
        source_id: str,
        session: Session,
        max: Annotated[int | None, Query(ge=64, le=4096)] = None,
        fx: str | None = None,
    ) -> Response:
        """The whole frame; *max* downsizes it (frame thumbnails).

        Headers give its size in box coordinates, so boxes can be drawn on
        a downsized copy. *fx* ``color`` color-corrects it (display only).
        """

        def render() -> tuple[bytes, float, float]:
            source, image = load_frame(session, source_id)
            width = image.shape[1] * source.scale_x
            height = image.shape[0] * source.scale_y
            if "color" in parse_effects(fx):
                image = correct_color(image, color_of(source.id, image))
            if max is not None and (image.shape[0] > max or image.shape[1] > max):
                image = crop_frame(
                    image, source, 0, 0, round(width), round(height), max
                )
            return encode_jpeg(image, 92 if max is None else 85), width, height

        data, width, height = await run_images(render)
        response = jpeg(data)
        response.headers["X-Frame-Width"] = str(round(width))
        response.headers["X-Frame-Height"] = str(round(height))
        return response

    @api.get("/sources/{source_id}/crop")
    async def crop(
        source_id: str,
        session: Session,
        x: Annotated[int, Query(ge=0)],
        y: Annotated[int, Query(ge=0)],
        w: Annotated[int, Query(gt=0)],
        h: Annotated[int, Query(gt=0)],
        max: Annotated[int, Query(ge=16, le=1024)] = 320,
        fx: str | None = None,
    ) -> Response:
        """A box's crop, from Skimmer; *fx* adds display-only ``fringes`` and
        ``sharpen`` (see services.display). ``color`` needs the whole frame,
        so it applies to the frame view only."""
        effects = parse_effects(fx)

        def render() -> bytes:
            source = session.registry.source(source_id)
            if source is None:
                raise HTTPException(404, "Unknown frame; run the query again")
            if frame_box(source, x, y, w, h) is None:
                raise HTTPException(422, "Box is outside the frame")
            roi = skim(session, source, x, y, w, h, max)
            if roi is None:
                raise HTTPException(502, "Skimmer could not crop this box")
            if "fringes" in effects:
                roi = fix_fringes(roi)
            if "sharpen" in effects:
                # Sharpen at the size it is shown: tiles enlarge small crops.
                side = builtins.max(roi.shape[:2])
                if side < max:
                    factor = max / side
                    roi = cv2.resize(
                        roi, None, fx=factor, fy=factor, interpolation=cv2.INTER_CUBIC
                    )
                    roi = display_sharpen(roi, factor)
                else:
                    roi = display_sharpen(roi, 1.0)
            return encode_jpeg(roi)

        return jpeg(await run_images(render))

    @api.post("/metrics")
    async def metrics(
        body: SelectionRequest, session: Session
    ) -> dict[str, dict[str, float]]:
        """Sharpness, brightness and hue of each box's crop (the Qt sorts)."""
        records, _ = session.registry.records(body.uuids)

        def compute() -> dict[str, dict[str, float]]:
            out = {}
            for record in records:
                a = record.association
                roi = skim(session, record.source, a.x, a.y, a.width, a.height, 512)
                if roi is not None:
                    out[str(a.uuid)] = measure(roi)
            return out

        return await run_images(compute)

    @api.get("/health")
    def health() -> dict:
        return {"status": "ok", "version": __version__}

    app.include_router(api)
    app.include_router(userdata_router(userdata))
    _mount_web_app(app, config)
    return app


def _vector_service(config: ServerConfig) -> VectorService:
    embedder = EmbeddingClient(config.embeddings_url) if config.embeddings_url else None
    store = (
        VectorStore(config.qdrant_url, config.qdrant_collection, config.qdrant_api_key)
        if config.qdrant_url
        else None
    )
    return VectorService(embedder, store, config.vector_cache_entries)


def _vectors(fn, *args):
    """Call the vector service, turning its failures into 502s."""
    try:
        return _upstream(fn, *args)
    except VectorServiceError as exc:
        raise HTTPException(502, str(exc)) from exc


def _upstream(fn, *args, **kwargs):
    """Call an M3-backed function, turning upstream failures into 502s."""
    try:
        return fn(*args, **kwargs)
    except requests.HTTPError as exc:
        raise HTTPException(502, f"VARS request failed: {exc}") from exc
    except requests.RequestException as exc:
        raise HTTPException(502, f"Could not reach VARS: {exc}") from exc
    except VectorServiceError as exc:
        raise HTTPException(502, str(exc)) from exc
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
