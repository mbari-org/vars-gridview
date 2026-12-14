"""Pure data store for localization query results.

`LocalizationStore` owns the non-Qt state needed to build the mosaic:
metadata maps, localization groups, and proxy-related lookup tables.

Rows from the localization query view carry no video or image columns;
:func:`enrich_rows` adds them from the :class:`MediaCatalog`, including the
framegrab (if any) every box of a moment is shown on.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from uuid import UUID

from vars_gridview.lib.annotation.coordinates import CoordinateError
from vars_gridview.lib.annotation.localization import (
    BOUNDING_BOX,
    BoundingBoxLocalization,
    FrameSize,
)
from vars_gridview.lib.annotation.observation import Observation
from vars_gridview.lib.runtime.log import LOGGER
from vars_gridview.services.localization_query import LocalizationRow
from vars_gridview.services.media_catalog import MediaCatalog


def frame_size(
    image_width: int | None,
    image_height: int | None,
    video_width: int | None,
    video_height: int | None,
) -> FrameSize | None:
    """Size of the media a box is shown on: the framegrab's if known, else
    the video's (images and video of a moment share field of view)."""
    if image_width and image_height:
        return FrameSize(image_width, image_height)
    if video_width and video_height:
        return FrameSize(video_width, video_height)
    return None


def frames_by_moment(
    moments: dict[UUID, UUID], catalog: MediaCatalog
) -> dict[UUID, FrameSize | None]:
    """Shown-media size per imaged moment, given each moment's video reference."""
    video_refs = set(moments.values())
    media = catalog.video_media(video_refs)
    catalog.load_images(video_refs)
    frames: dict[UUID, FrameSize | None] = {}
    for moment, video_ref in moments.items():
        video = media.get(video_ref)
        image = catalog.framegrab_for(moment)
        frames[moment] = frame_size(
            image.width if image else None,
            image.height if image else None,
            video.width if video else None,
            video.height if video else None,
        )
    return frames


class MosaicRow(LocalizationRow):
    """A localization row with its video media and chosen framegrab."""

    video_sequence_name: str | None = None
    video_start_timestamp: datetime | None = None
    video_container: str | None = None
    video_uri: str | None = None
    video_width: int | None = None
    video_height: int | None = None
    image_reference_uuid: UUID | None = None
    image_url: str | None = None
    image_format: str | None = None
    image_width: int | None = None
    image_height: int | None = None

    @property
    def frame(self) -> FrameSize | None:
        """Pixel size of the media the box is shown on, if known.

        A framegrab without a recorded size falls back to the video's size:
        images and video of a moment share field of view and aspect ratio.
        """
        has_image = self.image_reference_uuid is not None
        return frame_size(
            self.image_width if has_image else None,
            self.image_height if has_image else None,
            self.video_width,
            self.video_height,
        )


def enrich_rows(
    rows: Iterable[LocalizationRow], catalog: MediaCatalog
) -> list[MosaicRow]:
    """Add video media and each moment's chosen framegrab to *rows*."""
    rows = list(rows)
    video_refs = {row.video_reference_uuid for row in rows}
    media = catalog.video_media(video_refs)
    catalog.load_images(video_refs)
    enriched = []
    for row in rows:
        video = media.get(row.video_reference_uuid)
        image = catalog.framegrab_for(row.imaged_moment_uuid)
        extra: dict = {}
        if video is not None:
            extra.update(
                video_sequence_name=video.video_sequence_name,
                video_start_timestamp=video.start_timestamp,
                video_container=video.container,
                video_uri=video.uri,
                video_width=video.width,
                video_height=video.height,
            )
        if image is not None:
            extra.update(
                image_reference_uuid=image.uuid,
                image_url=image.url,
                image_format=image.format,
                image_width=image.width,
                image_height=image.height,
            )
        enriched.append(MosaicRow(**row.model_dump(), **extra))
    return enriched


class LocalizationStore:
    """State container for parsed query rows and derived metadata."""

    def __init__(self) -> None:
        self.image_reference_urls: dict[UUID | None, str | None] = {}
        # Keyed by (imaged moment, framegrab shown or None for the video frame).
        self.association_groups: dict[
            tuple[UUID, UUID | None], list[BoundingBoxLocalization]
        ] = {}
        self.observations: dict[UUID, Observation] = {}
        self.moment_video_data: dict[UUID, dict] = {}
        self.moment_proxy_data: dict[UUID, dict | None] = {}
        self.moment_timestamps: dict[UUID, object] = {}
        self.video_sequences_by_name: dict[str, dict | None] = {}
        self.moment_ancillary_data: dict[UUID, dict] = {}

    def reset_for_query(self) -> None:
        """Clear query-derived state before loading a new result set."""
        self.association_groups.clear()
        self.observations.clear()
        self.moment_video_data.clear()
        self.moment_proxy_data.clear()
        self.moment_timestamps.clear()
        self.moment_ancillary_data.clear()

    def map_metadata(self, rows: list[MosaicRow]) -> None:
        """Populate lookup tables from enriched rows."""
        for row in rows:
            moment = row.imaged_moment_uuid
            if row.image_reference_uuid is not None:
                self.image_reference_urls.setdefault(
                    row.image_reference_uuid, row.image_url
                )

            if row.observation_uuid not in self.observations:
                try:
                    self.observations[row.observation_uuid] = Observation(
                        uuid=row.observation_uuid,
                        concept=row.concept,
                        observer=row.observer,
                        group=row.observation_group,
                        imaged_moment_uuid=moment,
                    )
                except Exception as exc:  # noqa: BLE001
                    LOGGER.error(
                        f"Error creating observation {row.observation_uuid} "
                        f"due to missing/invalid field: {exc}"
                    )
                    continue

            if moment not in self.moment_ancillary_data:
                ancillary = {
                    "camera_platform": row.camera_platform,
                    "video_sequence_name": row.video_sequence_name,
                    "depth_meters": row.depth_meters,
                    "latitude": row.latitude,
                    "longitude": row.longitude,
                    "oxygen_ml_per_l": row.oxygen_ml_per_l,
                    "pressure_dbar": row.pressure_dbar,
                    "salinity": row.salinity,
                    "temperature_celsius": row.temperature_celsius,
                    "light_transmission": row.light_transmission,
                }
                self.moment_ancillary_data[moment] = {
                    k: v for k, v in ancillary.items() if v is not None
                }

            if row.video_uri is not None and moment not in self.moment_video_data:
                video_data = {
                    "index_elapsed_time_millis": row.index_elapsed_time_millis,
                    "index_timecode": row.index_timecode,
                    "index_recorded_timestamp": row.index_recorded_timestamp,
                    "video_start_timestamp": row.video_start_timestamp,
                    "video_uri": row.video_uri,
                    "video_container": row.video_container,
                    "video_reference_uuid": row.video_reference_uuid,
                    "video_sequence_name": row.video_sequence_name,
                    "video_width": row.video_width,
                    "video_height": row.video_height,
                }
                self.moment_video_data[moment] = {
                    k: v for k, v in video_data.items() if v is not None
                }

    def extract_localizations(self, rows: list[MosaicRow]) -> None:
        """Build one model per localization, grouped by moment and media shown."""
        seen: set[UUID] = set()
        for row in rows:
            uuid = row.localization_uuid
            if uuid in seen:
                continue
            seen.add(uuid)
            moment = row.imaged_moment_uuid

            if row.localization_type not in (None, BOUNDING_BOX):
                continue  # points, lines, polygons, masks: not shown (R1.6)

            if row.video_start_timestamp is None:
                LOGGER.warning(
                    f"Imaged moment {moment} has no video start timestamp, skipping"
                )
                continue
            if row.video_sequence_name is None:
                LOGGER.warning(
                    f"Imaged moment {moment} has no video sequence name, skipping"
                )
                continue
            observation = self.observations.get(row.observation_uuid)
            if observation is None:
                LOGGER.warning(
                    f"Localization {uuid} has invalid observation {row.observation_uuid}, skipping"
                )
                continue
            frame = row.frame
            if frame is None:
                LOGGER.error(f"Localization {uuid}: no image or video size, skipping")
                continue
            try:
                localization = BoundingBoxLocalization(row.record(), observation, frame)
            except (CoordinateError, ValueError) as exc:
                LOGGER.error(f"Invalid bounding box localization {uuid}: {exc}")
                continue

            key = (moment, row.image_reference_uuid)
            self.association_groups.setdefault(key, []).append(localization)


__all__ = [
    "LocalizationStore",
    "MosaicRow",
    "enrich_rows",
    "frame_size",
    "frames_by_moment",
]
