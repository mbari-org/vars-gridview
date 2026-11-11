"""Run a localization query and turn it into API records.

This is the server's version of the Qt mosaic's staged load: count,
download, parse, resolve proxy videos, then build one record per box.
"""

from __future__ import annotations

import logging
from datetime import datetime

from vars_gridview.lib.common.tsv import parse_tsv
from vars_gridview.lib.m3.query import QueryConstraint, merge_constraints
from vars_gridview.lib.m3.query import QueryRequest as M3QueryRequest
from vars_gridview.server.frames import FrameSource
from vars_gridview.server.registry import LocalizationRecord
from vars_gridview.server.schemas import Constraint, QueryPage
from vars_gridview.server.session import UserSession
from vars_gridview.services.localization_store import LocalizationStore
from vars_gridview.services.query_rows import QUERY_SELECT_COLUMNS, Row
from vars_gridview.services.roi_loader import RoiLoader

_log = logging.getLogger(__name__)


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


def run_query(
    session: UserSession,
    constraints: list[Constraint],
    limit: int,
    offset: int,
    previous_total: int | None = None,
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

    response = services.annosaurus.query_download(request)
    response.raise_for_status()
    headers, raw_rows = parse_tsv(response.text)

    rows: list[Row] = []
    for raw in raw_rows:
        try:
            rows.append(Row.parse(headers, raw))
        except Exception as exc:  # noqa: BLE001
            _log.warning("Skipping unparseable row: %s", exc)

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

    generation = session.registry.begin_query()
    localizations = []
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
        session.registry.add(record)
        localizations.append(record.to_schema())

    box_rows = sum(1 for r in rows if r.link_name == "bounding box")
    return QueryPage(
        total=total,
        offset=offset,
        limit=limit,
        localizations=localizations,
        skipped=max(len(raw_rows) - len(rows), 0)
        + max(box_rows - len(localizations), 0),
    )


__all__ = ["build_request", "run_query"]
