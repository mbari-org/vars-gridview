"""Querying bounding-box localizations (Annosaurus ``/v1/localizations/query``).

The ``localized_annotations`` view has one row per localization with the
localization, observation, imaged moment and ancillary columns, but no video
or image columns. This module builds narrow, paged requests against it and
rewrites the query dialog's constraints on columns the view lacks:

- video sequence name and camera ID -> ``video_reference_uuid IN (...)``
- image reference UUID -> ``imaged_moment_uuid IN (...)``
- association UUID -> ``localization_uuid`` (migrated rows keep the UUID)
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import replace
from datetime import datetime
from typing import Protocol
from uuid import UUID

import requests
from iso8601 import parse_date
from pydantic import BaseModel

from vars_gridview.lib.annotation.localization import BOUNDING_BOX, LocalizationRecord
from vars_gridview.lib.m3.clients import AnnosaurusClient
from vars_gridview.lib.m3.query import QueryConstraint, QueryRequest

LOCALIZATION = "localization_uuid"
TIMESTAMP = "index_recorded_timestamp"
ORDER_BY = [TIMESTAMP, LOCALIZATION]
TYPE_CONSTRAINT = QueryConstraint("localization_type", equals=BOUNDING_BOX)

# Only what GridView uses; video and image metadata come from MediaCatalog.
PAGE_COLUMNS = [
    LOCALIZATION,
    "localization_type",
    "observation_uuid",
    "imaged_moment_uuid",
    "video_reference_uuid",
    "index_elapsed_time_millis",
    TIMESTAMP,
    "index_timecode",
    "concept",
    "observer",
    "observation_group",
    "activity",
    "x",
    "y",
    "width",
    "height",
    "generator",
    "confidence",
    "localization_observer",
    "localization_observation_timestamp",
    "verifier",
    "verification_timestamp",
    "comment",
    "part",
    "training",
    "truncated",
    "difficult",
    "last_updated_timestamp",
    "camera_platform",
    "chief_scientist",
    "dive_number",
    "depth_meters",
    "latitude",
    "longitude",
    "oxygen_ml_per_l",
    "pressure_dbar",
    "salinity",
    "temperature_celsius",
    "light_transmission",
]

_RENAMED = {"association_uuid": LOCALIZATION}
_TO_VIDEO_REFERENCE = ("video_sequence_name", "camera_id")


class LocalizationEndpointMissing(RuntimeError):
    """The Annosaurus server has no localization endpoints (pre-cutover)."""


class NothingMatches(Exception):
    """A constraint resolved to no UUIDs, so the query can match no rows."""


class Resolver(Protocol):
    def video_references_for_sequences(self, names: Iterable[str]) -> set[UUID]: ...
    def video_references_for_cameras(self, camera_ids: Iterable[str]) -> set[UUID]: ...
    def imaged_moments_for_images(self, uuids: Iterable[str]) -> set[UUID]: ...


def _values(constraint: QueryConstraint) -> list[str]:
    if constraint.equals is not None:
        return [constraint.equals]
    if constraint.in_ is not None:
        return list(constraint.in_)
    raise ValueError(
        f"Only equality or list filters are supported on {constraint.column}"
    )


def rewrite_constraints(
    constraints: list[QueryConstraint], resolver: Resolver
) -> list[QueryConstraint]:
    """Map dialog constraints onto the localization view's columns.

    Values within one column are alternatives (OR); different columns must
    all hold (AND), so video references from several sources are intersected.

    Raises:
        NothingMatches: A resolved constraint matched no UUIDs.
        ValueError: A LIKE or NULL test on a column that has to be resolved.
    """
    out: list[QueryConstraint] = []
    video_sets: list[set[str]] = []
    moment_sets: list[set[str]] = []
    for c in constraints:
        if c.column == "video_sequence_name":
            found = resolver.video_references_for_sequences(_values(c))
            video_sets.append({str(u) for u in found})
        elif c.column == "camera_id":
            found = resolver.video_references_for_cameras(_values(c))
            video_sets.append({str(u) for u in found})
        elif c.column == "video_reference_uuid" and c.isnull is None:
            video_sets.append({v.lower() for v in _values(c)})
        elif c.column == "image_reference_uuid":
            found = resolver.imaged_moments_for_images(_values(c))
            moment_sets.append({str(u) for u in found})
        elif (
            c.column == "imaged_moment_uuid"
            and c.isnull is None
            and (c.equals is not None or c.in_ is not None)
        ):
            moment_sets.append({v.lower() for v in _values(c)})
        else:
            column = _RENAMED.get(c.column, c.column)
            out.append(c if column == c.column else replace(c, column=column))
    for column, sets in (
        ("video_reference_uuid", video_sets),
        ("imaged_moment_uuid", moment_sets),
    ):
        if not sets:
            continue
        values = set.intersection(*sets)
        if not values:
            raise NothingMatches(column)
        out.append(QueryConstraint(column, in_=sorted(values)))
    return out


def build_request(
    where: list[QueryConstraint], limit: int | None = None, offset: int = 0
) -> QueryRequest:
    """A page of bounding boxes over already rewritten constraints."""
    return QueryRequest(
        select=list(PAGE_COLUMNS),
        where=[TYPE_CONSTRAINT, *where],
        order_by=list(ORDER_BY),
        limit=limit,
        offset=offset,
    )


class LocalizationQueryClient:
    """``split_query.QueryClient`` over the localization query endpoints.

    A 404 means the server predates the localization tables (R10.2).
    """

    def __init__(self, client: AnnosaurusClient) -> None:
        self._client = client

    @staticmethod
    def _checked(response: requests.Response, path: str) -> requests.Response:
        if response.status_code == 404:
            raise LocalizationEndpointMissing(
                f"Annosaurus has no {path} endpoint. This version of GridView needs "
                "an Annosaurus with localizations (vars-feedback#338)."
            )
        return response

    def query_count(self, request: QueryRequest) -> requests.Response:
        return self._checked(
            self._client.localization_query_count(request),
            "/v1/localizations/query/count",
        )

    def query_download(self, request: QueryRequest) -> requests.Response:
        return self._checked(
            self._client.localization_query_download(request),
            "/v1/localizations/query/download",
        )


def _cell(value: object) -> object:
    if not isinstance(value, str):
        return value
    trimmed = value.strip()
    if trimmed == "" or trimmed.lower() == "null":
        return None
    return trimmed


class LocalizationRow(BaseModel):
    """One row of the localization query view, as GridView selects it."""

    localization_uuid: UUID
    localization_type: str | None = None
    observation_uuid: UUID
    imaged_moment_uuid: UUID
    video_reference_uuid: UUID
    index_elapsed_time_millis: int | None = None
    index_recorded_timestamp: datetime | None = None
    index_timecode: str | None = None
    concept: str | None = None
    observer: str | None = None
    observation_group: str | None = None
    activity: str | None = None
    x: float
    y: float
    width: float
    height: float
    generator: str | None = None
    confidence: float | None = None
    localization_observer: str | None = None
    localization_observation_timestamp: datetime | None = None
    verifier: str | None = None
    verification_timestamp: datetime | None = None
    comment: str | None = None
    part: str | None = None
    training: bool = False
    truncated: bool = False
    difficult: bool = False
    last_updated_timestamp: datetime | None = None
    camera_platform: str | None = None
    chief_scientist: str | None = None
    dive_number: str | None = None
    depth_meters: float | None = None
    latitude: float | None = None
    longitude: float | None = None
    oxygen_ml_per_l: float | None = None
    pressure_dbar: float | None = None
    salinity: float | None = None
    temperature_celsius: float | None = None
    light_transmission: float | None = None

    @classmethod
    def parse(cls, headers: list[str], row: list[str]) -> LocalizationRow:
        """Parse one TSV row; blank and ``null`` cells are missing values.

        Raises:
            ValueError: Header and row lengths differ, or a value is invalid.
        """
        if len(headers) != len(row):
            raise ValueError(
                f"Header/row length mismatch: {len(headers)} headers, {len(row)} values"
            )
        data = {k: _cell(v) for k, v in zip(headers, row) if k in cls.model_fields}
        for key in ("training", "truncated", "difficult"):
            value = data.get(key)
            data[key] = isinstance(value, str) and value.lower() in ("1", "true", "t")
        for key in (
            TIMESTAMP,
            "localization_observation_timestamp",
            "verification_timestamp",
            "last_updated_timestamp",
        ):
            raw = data.get(key)
            if isinstance(raw, str):
                try:
                    data[key] = parse_date(raw.replace(" ", "T"))
                except ValueError as exc:
                    raise ValueError(f"Invalid {key}: {raw!r}") from exc
        return cls(**data)

    def record(self) -> LocalizationRecord:
        """The localization this row describes."""
        return LocalizationRecord(
            localization_type=BOUNDING_BOX,
            x=self.x,
            y=self.y,
            width=self.width,
            height=self.height,
            generator=self.generator,
            confidence=self.confidence,
            observer=self.localization_observer,
            observation_timestamp=self.localization_observation_timestamp,
            verifier=self.verifier,
            verification_timestamp=self.verification_timestamp,
            comment=self.comment,
            part=self.part,
            training=self.training,
            truncated=self.truncated,
            difficult=self.difficult,
            uuid=self.localization_uuid,
            observation_uuid=self.observation_uuid,
            last_updated_time=self.last_updated_timestamp,
        )


__all__ = [
    "LOCALIZATION",
    "ORDER_BY",
    "PAGE_COLUMNS",
    "LocalizationEndpointMissing",
    "LocalizationQueryClient",
    "LocalizationRow",
    "NothingMatches",
    "build_request",
    "rewrite_constraints",
]
