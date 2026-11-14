"""Run a localization query and turn it into API records.

This is the server's version of the Qt mosaic's staged load: count,
download, parse, resolve proxy videos, then build one record per box.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from datetime import datetime
from uuid import UUID

from vars_gridview.lib.common.tsv import parse_tsv
from vars_gridview.lib.m3.query import QueryConstraint, merge_constraints
from vars_gridview.lib.m3.query import QueryRequest as M3QueryRequest
from vars_gridview.server.frames import FrameSource
from vars_gridview.server.registry import LocalizationRecord
from vars_gridview.server.schemas import (
    Box,
    Constraint,
    Localization,
    QueryPage,
    SkippedBox,
    VectorQuery,
)
from vars_gridview.server.session import UserSession
from vars_gridview.server.vectors import CropLoader, VectorService, payload_filter
from vars_gridview.services.identity import IDENTITY_LINK
from vars_gridview.services.localization_store import LocalizationStore
from vars_gridview.services.observation_links import load_link_sets
from vars_gridview.services.population import POPULATION_LINK
from vars_gridview.services.query_rows import QUERY_SELECT_COLUMNS, Row
from vars_gridview.services.roi_loader import RoiLoader
from vars_gridview.services.skips import Skip, repair_box
from vars_gridview.services.vectors import VectorServiceError

_log = logging.getLogger(__name__)

# Narrows the boxes a query found, after VARS (the sign-off filter).
Keep = Callable[[list[LocalizationRecord]], list[LocalizationRecord]]


def build_request(
    constraints: list[Constraint], limit: int, offset: int
) -> M3QueryRequest:
    where = [
        QueryConstraint(
            column=c.column,
            equals=c.equals,
            in_=c.in_,
            like=c.like,
            notlike=c.notlike,
            contains=c.contains,
            min=c.min,
            max=c.max,
            minmax=c.minmax,
            isnull=c.isnull,
        )
        for c in constraints
    ]
    return M3QueryRequest(
        select=list(QUERY_SELECT_COLUMNS),
        where=[
            QueryConstraint(column="link_name", equals="bounding box"),
            *merge_constraints(where),
        ],
        order_by=["index_recorded_timestamp"],
        limit=limit,
        offset=offset,
    )


def run_vector_query(
    session: UserSession,
    constraints: list[Constraint],
    vector: VectorQuery,
    vectors: VectorService,
    crop: CropLoader,
    keep: Keep | None = None,
) -> QueryPage:
    """Boxes nearest a description or example boxes, best match first.

    Qdrant applies the constraints it can (concept, sequence, depth, ...);
    the VARS query then applies all of them, so the page holds at most
    *vector.limit* boxes, scored.

    Raises:
        VectorServiceError: If a service fails or the examples are gone.
        requests.HTTPError: If Annosaurus rejects the query.
    """
    anchors, _ = session.registry.records(vector.uuids) if vector.uuids else ([], [])
    if vector.uuids and not anchors:
        raise VectorServiceError(
            "Those boxes are no longer loaded; run the query again"
        )
    start = time.monotonic()
    query = vectors.query_vector(vector.model, crop, text=vector.text, anchors=anchors)
    embedded = time.monotonic()
    hits = vectors.search(
        query, vector.model, vector.limit, payload_filter(constraints)
    )
    searched = time.monotonic()
    if vector.min_score is not None:
        hits = [h for h in hits if h.score >= vector.min_score]
    scores = {h.id.lower(): h.score for h in hits}
    generation = session.registry.begin_query()
    if not scores:
        return QueryPage(
            total=0, offset=0, limit=vector.limit, localizations=[], skipped=0
        )
    narrowed = [
        *constraints,
        Constraint(column="association_uuid", **{"in": list(scores)}),
    ]
    # A box comes back once per image on its moment, so allow many rows per
    # box; the UUID list bounds the result anyway.
    request = build_request(narrowed, len(scores) * ROWS_PER_BOX, 0)
    found, skips, rows = fetch_records(session, request, generation)
    _log.info(
        "vector query: %d hits; embed %.1fs, search %.1fs, VARS %.1fs",
        len(hits),
        embedded - start,
        searched - embedded,
        time.monotonic() - searched,
    )
    records = keep(found) if keep else found
    localizations = []
    for record in records:
        session.registry.add(record)
        loc = record.to_schema()
        loc.score = scores.get(str(loc.uuid))
        localizations.append(loc)
    localizations.sort(key=lambda loc: -(loc.score or 0))
    skipped = _describe(session, skips, rows)
    return QueryPage(
        total=len(localizations),
        offset=0,
        limit=max(len(localizations), 1),
        localizations=localizations,
        skipped=len(skipped),
        skipped_boxes=skipped,
        covered=len(found) - len(records),
    )


def run_query(
    session: UserSession,
    constraints: list[Constraint],
    limit: int,
    offset: int,
    previous_total: int | None = None,
    keep: Keep | None = None,
) -> QueryPage:
    """Fetch one page of localizations and register them in *session*.

    When paging forward, boxes that left the result set since the current
    page loaded (relabeled or deleted there) would shift later rows down;
    *previous_total* lets the offset move back by that many so none are
    skipped.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    services = session.services
    count_request = build_request(constraints, limit, offset)
    response = services.annosaurus.query_count(count_request)
    response.raise_for_status()
    total = int(response.json()["count"])

    if previous_total is not None and offset > 0 and total < previous_total:
        offset = max(offset - min(previous_total - total, limit), 0)
    request = build_request(constraints, limit, offset)
    found, skips, rows = fetch_records(session, request, session.registry.begin_query())
    records = keep(found) if keep else found
    for record in records:
        session.registry.add(record)
    localizations = [r.to_schema() for r in records]

    skipped = _describe(session, skips, rows)
    return QueryPage(
        total=total,
        offset=offset,
        limit=limit,
        localizations=localizations,
        skipped=len(skipped),
        skipped_boxes=skipped,
        covered=len(found) - len(records),
    )


# Rows a box may span in a query result (one per image on its moment).
ROWS_PER_BOX = 20
# Enough for any one frame; real frames hold a few dozen boxes at most.
FRAME_BOX_LIMIT = 5000
# Keeps each query's IN list (and its URL-encoded form) a sane size.
MOMENTS_PER_REQUEST = 200


def frame_boxes(session: UserSession, source_id: str) -> list[Localization] | None:
    """Every box on a frame, loaded from VARS, not only those on the page.

    They are registered with the newest result set, so they can be edited
    like any loaded box. Returns ``None`` if the frame is not loaded.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    return frames_boxes(session, [source_id]).get(source_id)


def frames_boxes(
    session: UserSession, source_ids: list[str]
) -> dict[str, list[Localization]]:
    """Every box on each loaded frame, in one VARS query per batch of moments.

    Frames this session has not loaded are left out of the result.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    wanted = {s: session.registry.on_source(s) for s in dict.fromkeys(source_ids)}
    wanted = {s: known for s, known in wanted.items() if known}
    moments = sorted(
        {
            str(r.association.observation.imaged_moment_uuid)
            for known in wanted.values()
            for r in known
        }
    )
    out: dict[str, list[Localization]] = {s: [] for s in wanted}
    for start in range(0, len(moments), MOMENTS_PER_REQUEST):
        batch = moments[start : start + MOMENTS_PER_REQUEST]
        records = _records_where(session, "imaged_moment_uuid", batch)
        for record in records:
            if record.source.id in out:
                session.registry.add(record)
                out[record.source.id].append(record.to_schema())
    return out


def load_boxes(session: UserSession, uuids: list[str]) -> list[Localization]:
    """Boxes by association UUID, registered so they can be edited.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    out: list[Localization] = []
    unique = list(dict.fromkeys(uuids))
    for start in range(0, len(unique), MOMENTS_PER_REQUEST):
        for record in _records_where(
            session, "association_uuid", unique[start : start + MOMENTS_PER_REQUEST]
        ):
            session.registry.add(record)
            out.append(record.to_schema())
    return out


def _records_where(
    session: UserSession, column: str, values: list[str]
) -> list[LocalizationRecord]:
    constraint = Constraint(column=column, **{"in": values})
    # Rows, not boxes: a box spans one row per image on its moment.
    limit = max(FRAME_BOX_LIMIT, len(values) * 250)
    request = build_request([constraint], limit, 0)
    records, _, _ = fetch_records(session, request, session.registry.generation)
    return records


def fetch_records(
    session: UserSession, request: M3QueryRequest, generation: int
) -> tuple[list[LocalizationRecord], list[Skip], list[Row]]:
    """Download one query and build a record per showable box.

    Records are not registered; callers decide. Returns them with the
    skipped boxes and the parsed rows.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    services = session.services
    response = services.annosaurus.query_download(request)
    response.raise_for_status()
    headers, raw_rows = parse_tsv(response.text)

    rows: list[Row] = []
    skips: list[Skip] = []
    seen_bad: set[str] = set()
    for raw in raw_rows:
        try:
            rows.append(Row.parse(headers, raw))
        except Exception as exc:  # noqa: BLE001
            _log.warning("Skipping unparseable row: %s", exc)
            values = dict(zip(headers, raw, strict=False))
            # One box can span several rows (one per image on its moment).
            key = values.get("association_uuid") or "\t".join(raw)
            if key not in seen_bad:
                seen_bad.add(key)
                skips.append(
                    Skip(
                        "Row could not be read",
                        "row",
                        detail=_first_error(exc),
                        raw=values,
                    )
                )

    store = LocalizationStore()
    store.video_sequences_by_name = session.video_sequences
    store.map_metadata(rows)
    store.extract_associations(rows)

    loader = RoiLoader()
    loader.fetch_video_sequence_data(
        vampire_squid_client=services.vampire_squid,
        moment_video_data=store.moment_video_data,
        video_sequences_by_name=store.video_sequences_by_name,
    )
    loader.map_proxy_data(
        rows=rows,
        moment_proxy_data=store.moment_proxy_data,
        moment_timestamps=store.moment_timestamps,
        video_sequences_by_name=store.video_sequences_by_name,
    )
    specs = loader.create_widget_specs(
        annosaurus_client=services.annosaurus,
        association_groups=store.association_groups,
        moment_video_data=store.moment_video_data,
        moment_proxy_data=store.moment_proxy_data,
        moment_timestamps=store.moment_timestamps,
        image_reference_urls=store.image_reference_urls,
        moment_ancillary_data=store.moment_ancillary_data,
    )

    skips += store.skips + specs.skips
    records: list[LocalizationRecord] = []
    for spec in specs.widget_specs:
        association = spec.associations[spec.association_index]
        if spec.is_image:
            source = FrameSource(spec.source_url, None)
        else:
            source = FrameSource(
                spec.source_url, spec.elapsed_time_millis, spec.scale_x, spec.scale_y
            )
        moment_uuid = association.observation.imaged_moment_uuid
        timestamp = store.moment_timestamps.get(moment_uuid)
        record = LocalizationRecord(
            association=association,
            source=source,
            is_image=spec.is_image,
            recorded_timestamp=timestamp if isinstance(timestamp, datetime) else None,
            video={
                "video_sequence_name": spec.video_data.get("video_sequence_name"),
                "video_reference_uuid": spec.video_data.get("video_reference_uuid"),
                "elapsed_time_millis": spec.video_data.get("index_elapsed_time_millis"),
            },
            ancillary=spec.ancillary_data,
            generation=generation,
        )
        records.append(record)
    if records:
        # Identity and group on the page's own observations, so the page
        # never has to load whole dives for them.
        links = load_link_sets(
            services.annosaurus,
            [IDENTITY_LINK, POPULATION_LINK],
            (r.association.observation.uuid for r in records),
        )
        for record in records:
            obs = str(record.association.observation.uuid).lower()
            record.identity = links[IDENTITY_LINK].get(obs)
            record.population = links[POPULATION_LINK].get(obs)
    return records, skips, rows


def _first_error(exc: Exception) -> str:
    errors = getattr(exc, "errors", None)
    if callable(errors):
        first = errors()[0]
        where = ".".join(str(p) for p in first.get("loc", ()))
        return f"{where}: {first.get('msg', '')}" if where else first.get("msg", "")
    return str(exc)


def _describe(
    session: UserSession, skips: list[Skip], rows: list[Row]
) -> list[SkippedBox]:
    """Fill in what is known about each skipped box; note which are fixable."""
    by_uuid = {r.association_uuid: r for r in rows}
    described = []
    for skip in skips:
        row = by_uuid.get(skip.association_uuid)
        if row is not None:
            info = {
                "association_uuid": row.association_uuid,
                "observation_uuid": row.observation_uuid,
                "imaged_moment_uuid": row.imaged_moment_uuid,
                "concept": row.concept,
                "observer": row.observer,
                "video_sequence_name": row.video_sequence_name,
                "recorded_timestamp": _iso(row.index_recorded_timestamp),
                "image_url": row.image_url,
                "video_uri": row.video_uri,
                "link_value": row.link_value,
            }
        else:
            raw = skip.raw
            info = {
                k: raw.get(k) or None
                for k in (
                    "concept",
                    "observer",
                    "video_sequence_name",
                    "image_url",
                    "video_uri",
                    "link_value",
                )
            }
            info["recorded_timestamp"] = raw.get("index_recorded_timestamp") or None
            for key in ("association_uuid", "observation_uuid", "imaged_moment_uuid"):
                info[key] = _uuid(raw.get(key))
        repair = None
        if (
            skip.stage == "box"
            and info.get("observation_uuid")
            and info.get("association_uuid")
        ):
            fixed = repair_box(info.get("link_value"))
            if fixed is not None:
                repair = Box(**{k: fixed[k] for k in ("x", "y", "width", "height")})
                session.registry.allow_repair(
                    info["association_uuid"],
                    info["observation_uuid"],
                    info["link_value"] or "",
                )
        described.append(
            SkippedBox(
                reason=skip.reason,
                stage=skip.stage,
                detail=skip.detail,
                repair=repair,
                **info,
            )
        )
    return described


def _iso(value) -> str | None:
    return (
        value.isoformat()
        if isinstance(value, datetime)
        else (str(value) if value else None)
    )


def _uuid(value: str | None) -> UUID | None:
    try:
        return UUID(value) if value else None
    except ValueError:
        return None


__all__ = [
    "build_request",
    "fetch_records",
    "frame_boxes",
    "run_query",
    "run_vector_query",
]
