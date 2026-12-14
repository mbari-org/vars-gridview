"""An in-memory MediaCatalog and localization rows for tests."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID, uuid4

from vars_gridview.services.localization_query import PAGE_COLUMNS, LocalizationRow
from vars_gridview.services.media_catalog import ImageRef, VideoMedia, choose_image

VIDEO_REFERENCE = UUID("00000000-0000-0000-0000-000000000001")


def video(uuid: UUID = VIDEO_REFERENCE, **overrides) -> VideoMedia:
    fields = {
        "video_reference_uuid": uuid,
        "video_sequence_name": "Coral Observatory 202309",
        "camera_id": "Ventana",
        "uri": "https://example.org/video.mp4",
        "container": "video/mp4",
        "width": 1920,
        "height": 1080,
        "start_timestamp": datetime(2023, 9, 1, tzinfo=timezone.utc),
    }
    fields.update(overrides)
    return VideoMedia(**fields)


def image(moment: UUID, **overrides) -> ImageRef:
    fields = {
        "uuid": uuid4(),
        "imaged_moment_uuid": moment,
        "url": "https://example.org/image.png",
        "format": "image/png",
        "width": 1920,
        "height": 1080,
    }
    fields.update(overrides)
    return ImageRef(**fields)


class FakeCatalog:
    """Videos and images by UUID; records what was asked for."""

    def __init__(self, videos=(), images=()) -> None:
        self.videos = {v.video_reference_uuid: v for v in videos}
        self.images: dict[UUID, list[ImageRef]] = {}
        for ref in images:
            self.add_image(ref)
        self.loaded: list[set[UUID]] = []

    def add_image(self, ref: ImageRef) -> None:
        self.images.setdefault(ref.imaged_moment_uuid, []).append(ref)

    def video_media(self, uuids):
        return {u: self.videos.get(u) for u in uuids}

    def load_images(self, uuids) -> None:
        self.loaded.append(set(uuids))

    def moment_images(self, moment):
        return list(self.images.get(moment, []))

    def framegrab_for(self, moment):
        return choose_image(self.moment_images(moment))


def row_values(**overrides) -> dict[str, str]:
    """One localization query row as TSV cells by column."""
    values = {
        "localization_uuid": str(uuid4()),
        "observation_uuid": str(uuid4()),
        "imaged_moment_uuid": str(uuid4()),
        "video_reference_uuid": str(VIDEO_REFERENCE),
        "index_recorded_timestamp": "2023-09-25T23:07:46Z",
        "concept": "Paragorgia",
        "observer": "tester",
        "observation_group": "ROV",
        "x": "0.1",
        "y": "0.2",
        "width": "0.05",
        "height": "0.1",
    }
    values.update({k: str(v) for k, v in overrides.items()})
    return values


def tsv_row(values: dict[str, str]) -> list[str]:
    return [values.get(h, "") for h in PAGE_COLUMNS]


def parsed_row(**overrides) -> LocalizationRow:
    return LocalizationRow.parse(list(PAGE_COLUMNS), tsv_row(row_values(**overrides)))


def make_localization(
    x: float = 0,
    y: float = 0,
    width: float = 10,
    height: float = 10,
    *,
    concept: str = "Pyrosoma",
    frame=(1000, 1000),
    moment: UUID | None = None,
    **fields,
):
    """A bounding-box model given in pixels of *frame* (default 1000x1000)."""
    from vars_gridview.lib.annotation.coordinates import NormalizedBox
    from vars_gridview.lib.annotation.localization import (
        BoundingBoxLocalization,
        FrameSize,
        LocalizationRecord,
    )
    from vars_gridview.lib.annotation.observation import Observation

    observation = Observation(
        uuid=uuid4(),
        concept=concept,
        observer="t",
        group="",
        imaged_moment_uuid=moment or uuid4(),
    )
    box = NormalizedBox.from_pixels(x, y, width, height, *frame)
    record = LocalizationRecord(
        uuid=uuid4(),
        observation_uuid=observation.uuid,
        x=box.x,
        y=box.y,
        width=box.width,
        height=box.height,
        **fields,
    )
    return BoundingBoxLocalization(record, observation, FrameSize(*frame))
