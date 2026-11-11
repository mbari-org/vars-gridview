"""Typed rows of an Annosaurus localization query.

The query selects :data:`QUERY_SELECT_COLUMNS`; :meth:`Row.parse` turns one
TSV row of the result into a validated :class:`Row`.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from iso8601 import parse_date
from pydantic import BaseModel

QUERY_SELECT_COLUMNS: tuple[str, ...] = (
    "video_reference_uuid",
    "imaged_moment_uuid",
    "observation_uuid",
    "association_uuid",
    "image_reference_uuid",
    "video_sequence_name",
    "chief_scientist",
    "camera_platform",
    "dive_number",
    "video_start_timestamp",
    "video_container",
    "video_uri",
    "video_width",
    "video_height",
    "index_elapsed_time_millis",
    "index_recorded_timestamp",
    "index_timecode",
    "image_url",
    "image_format",
    "observer",
    "concept",
    "link_name",
    "to_concept",
    "link_value",
    "depth_meters",
    "latitude",
    "longitude",
    "oxygen_ml_per_l",
    "pressure_dbar",
    "salinity",
    "temperature_celsius",
    "light_transmission",
    "observation_group",
)


class Row(BaseModel):
    # Keys
    video_reference_uuid: UUID
    imaged_moment_uuid: UUID
    observation_uuid: UUID
    association_uuid: UUID
    image_reference_uuid: UUID | None

    # Video sequence
    video_sequence_name: str | None
    chief_scientist: str | None
    camera_platform: str | None
    dive_number: str | None  # from cached video reference info

    # Video/video reference
    video_start_timestamp: datetime | None
    video_container: str | None
    video_uri: str | None
    video_width: int | None
    video_height: int | None

    # Imaged moment
    index_elapsed_time_millis: int | None
    index_recorded_timestamp: datetime | None
    index_timecode: str | None

    # Image reference
    image_url: str | None
    image_format: str | None

    # Observation
    observer: str | None
    concept: str | None
    observation_group: str | None

    # Association
    link_name: str | None
    to_concept: str | None
    link_value: str | None

    # Ancillary data
    depth_meters: float | None
    latitude: float | None
    longitude: float | None
    oxygen_ml_per_l: float | None
    pressure_dbar: float | None
    salinity: float | None
    temperature_celsius: float | None
    light_transmission: float | None

    @classmethod
    def parse(cls, headers: list[str], row: list[str]) -> Row:
        """Parse a row of data into a :class:`Row` instance.

        Args:
            headers: Column names from the query result.
            row: Raw string values for one result row.

        Returns:
            Parsed :class:`Row` object.

        Raises:
            pydantic.ValidationError: If any field fails validation.
        """
        if len(headers) != len(row):
            raise ValueError(
                f"Header/row length mismatch: {len(headers)} headers, {len(row)} values"
            )

        # Normalize null/blank tokens while preserving non-string values.
        def _normalize_cell(value: object) -> object:
            if not isinstance(value, str):
                return value
            trimmed = value.strip()
            if trimmed == "":
                return None
            if trimmed.lower() == "null":
                return None
            return trimmed

        row = list(map(_normalize_cell, row))

        # Create a dictionary of the row data
        row_dict = dict(zip(headers, row))

        # Parse ISO8601 dates
        for key in ("index_recorded_timestamp", "video_start_timestamp"):
            timestamp_raw = row_dict.get(key)
            if timestamp_raw is None:
                continue
            try:
                row_dict[key] = parse_date(str(timestamp_raw))
            except Exception as exc:
                raise ValueError(f"Invalid {key}: {timestamp_raw}") from exc

        return cls(**row_dict)


__all__ = ["QUERY_SELECT_COLUMNS", "Row"]
