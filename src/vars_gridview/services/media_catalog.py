"""Video and image metadata for localizations, fetched on demand and cached.

The localization query view carries no video or image columns, so they come
from targeted calls instead of a wide join:

- vampire-squid media per video reference (uri, size, start, sequence, camera);
- Annosaurus image references per video reference (one paged call per video).

Both are cached for the session; metadata does not change while reviewing.
Also resolves dialog constraints the view cannot filter on (sequence name,
camera, image reference) into UUIDs it can.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from iso8601 import parse_date

from vars_gridview.lib.m3.clients import AnnosaurusClient, VampireSquidClient

_LOG = logging.getLogger(__name__)

PNG = "image/png"
IMAGE_PAGE_SIZE = 5000
MAX_WORKERS = 8


@dataclass(frozen=True)
class VideoMedia:
    video_reference_uuid: UUID
    video_sequence_name: str | None
    camera_id: str | None
    uri: str | None
    container: str | None
    width: int | None
    height: int | None
    start_timestamp: datetime | None

    @classmethod
    def from_json(cls, data: dict) -> VideoMedia:
        start = data.get("start_timestamp")
        return cls(
            video_reference_uuid=UUID(str(data["video_reference_uuid"])),
            video_sequence_name=data.get("video_sequence_name"),
            camera_id=data.get("camera_id"),
            uri=data.get("uri"),
            container=data.get("container"),
            width=data.get("width"),
            height=data.get("height"),
            start_timestamp=parse_date(start) if start else None,
        )


@dataclass(frozen=True)
class ImageRef:
    uuid: UUID
    imaged_moment_uuid: UUID
    url: str | None
    format: str | None
    width: int | None
    height: int | None

    @classmethod
    def from_json(cls, data: dict) -> ImageRef:
        return cls(
            uuid=UUID(str(data["image_reference_uuid"])),
            imaged_moment_uuid=UUID(str(data["imaged_moment_uuid"])),
            url=data.get("url"),
            format=data.get("format"),
            width=data.get("width_pixels"),
            height=data.get("height_pixels"),
        )

    @property
    def area(self) -> int:
        return (self.width or 0) * (self.height or 0)


def choose_image(images: Iterable[ImageRef]) -> ImageRef | None:
    """The framegrab to show a moment's boxes on.

    PNG first (JPEGs usually carry a rendered overlay), then the largest
    pixel area, then the lowest UUID so the choice is stable.
    """
    usable = [image for image in images if image.url]
    if not usable:
        return None
    return min(usable, key=lambda i: (i.format != PNG, -i.area, str(i.uuid)))


class MediaCatalog:
    """Session cache of video media and image references by video reference."""

    def __init__(
        self, annosaurus: AnnosaurusClient, vampire_squid: VampireSquidClient
    ) -> None:
        self._annosaurus = annosaurus
        self._vampire_squid = vampire_squid
        self._lock = threading.Lock()
        self._media: dict[UUID, VideoMedia | None] = {}
        self._images_loaded: set[UUID] = set()
        self._moment_images: dict[UUID, list[ImageRef]] = {}

    # ── Media ─────────────────────────────────────────────────────────────────

    def video_media(
        self, video_reference_uuids: Iterable[UUID]
    ) -> dict[UUID, VideoMedia | None]:
        """Media for each video reference; ``None`` where it cannot be found."""
        wanted = set(video_reference_uuids)
        with self._lock:
            missing = [uuid for uuid in wanted if uuid not in self._media]
        fetched: dict[UUID, VideoMedia | None] = {}
        if missing:
            results = self._parallel(self._fetch_media, missing)
            fetched = {
                uuid: media for uuid, (media, ok) in zip(missing, results, strict=True)
            }
            with self._lock:
                # Only answers are cached: a failed fetch is tried again next time.
                self._media.update(
                    (uuid, media)
                    for uuid, (media, ok) in zip(missing, results, strict=True)
                    if ok
                )
        with self._lock:
            return {uuid: self._media.get(uuid, fetched.get(uuid)) for uuid in wanted}

    def _fetch_media(
        self, video_reference_uuid: UUID
    ) -> tuple[VideoMedia | None, bool]:
        """The media and whether that is the server's answer (a 404 is one)."""
        try:
            response = self._vampire_squid.get_media_by_video_reference(
                str(video_reference_uuid)
            )
            if response.status_code == 404:
                _LOG.error(f"No media for video reference {video_reference_uuid}")
                return None, True
            response.raise_for_status()
            return VideoMedia.from_json(response.json()), True
        except Exception as exc:  # noqa: BLE001
            _LOG.error(f"No media for video reference {video_reference_uuid}: {exc}")
            return None, False

    # ── Images ────────────────────────────────────────────────────────────────

    def load_images(self, video_reference_uuids: Iterable[UUID]) -> None:
        """Fetch (once per video reference) the image references of its moments."""
        with self._lock:
            missing = [
                uuid
                for uuid in set(video_reference_uuids)
                if uuid not in self._images_loaded
            ]
        if not missing:
            return
        results = self._parallel(self._fetch_images, missing)
        with self._lock:
            for uuid, images in zip(missing, results):
                if images is None:
                    continue  # retried on the next page
                self._images_loaded.add(uuid)
                for image in images:
                    self._moment_images.setdefault(image.imaged_moment_uuid, []).append(
                        image
                    )

    def _fetch_images(self, video_reference_uuid: UUID) -> list[ImageRef] | None:
        images: list[ImageRef] = []
        offset = 0
        try:
            while True:
                response = self._annosaurus.get_images_by_video_reference(
                    str(video_reference_uuid), limit=IMAGE_PAGE_SIZE, offset=offset
                )
                response.raise_for_status()
                page = response.json()
                images.extend(ImageRef.from_json(item) for item in page)
                if len(page) < IMAGE_PAGE_SIZE:
                    return images
                offset += IMAGE_PAGE_SIZE
        except Exception as exc:  # noqa: BLE001
            _LOG.error(f"No images for video reference {video_reference_uuid}: {exc}")
            return None

    def moment_images(self, imaged_moment_uuid: UUID) -> list[ImageRef]:
        with self._lock:
            return list(self._moment_images.get(imaged_moment_uuid, []))

    def framegrab_for(self, imaged_moment_uuid: UUID) -> ImageRef | None:
        """The image to show a moment's boxes on, or ``None`` for the video frame."""
        return choose_image(self.moment_images(imaged_moment_uuid))

    # ── Constraint resolution ─────────────────────────────────────────────────

    def video_references_for_sequences(self, names: Iterable[str]) -> set[UUID]:
        """Video reference UUIDs of the named sequences (caches their media)."""
        found: set[UUID] = set()
        for media_list in self._parallel(self._sequence_media, list(set(names))):
            with self._lock:
                for media in media_list:
                    self._media.setdefault(media.video_reference_uuid, media)
            found.update(media.video_reference_uuid for media in media_list)
        return found

    def _sequence_media(self, name: str) -> list[VideoMedia]:
        response = self._vampire_squid.get_media_by_video_sequence(name)
        if response.status_code == 404:
            return []
        response.raise_for_status()
        return [VideoMedia.from_json(item) for item in response.json()]

    def video_references_for_cameras(self, camera_ids: Iterable[str]) -> set[UUID]:
        found: set[UUID] = set()
        for sequences in self._parallel(self._camera_sequences, list(set(camera_ids))):
            for sequence in sequences:
                for video in sequence.get("videos", []):
                    for reference in video.get("video_references", []):
                        found.add(UUID(str(reference["uuid"])))
        return found

    def _camera_sequences(self, camera_id: str) -> list[dict]:
        response = self._vampire_squid.get_video_sequences_by_camera(camera_id)
        if response.status_code == 404:
            return []
        response.raise_for_status()
        return response.json()

    def imaged_moments_for_images(
        self, image_reference_uuids: Iterable[str]
    ) -> set[UUID]:
        """Imaged moments owning the given image references (unknown ones skipped)."""
        moments = self._parallel(
            self._moment_of_image, list(set(image_reference_uuids))
        )
        return {moment for moment in moments if moment is not None}

    def _moment_of_image(self, image_reference_uuid: str) -> UUID | None:
        response = self._annosaurus.get_imaged_moment_by_image_reference(
            image_reference_uuid
        )
        if response.status_code == 404:
            return None
        response.raise_for_status()
        return UUID(str(response.json()["uuid"]))

    # ── Helpers ───────────────────────────────────────────────────────────────

    @staticmethod
    def _parallel(fn, items: list) -> list:
        if len(items) <= 1:
            return [fn(item) for item in items]
        with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
            return list(pool.map(fn, items))


__all__ = ["ImageRef", "MediaCatalog", "VideoMedia", "choose_image"]
