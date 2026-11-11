"""Per-session memory of what a user's queries returned.

Mutations name localizations by UUID, and image requests name frame
sources by id. The registry resolves both, and doubles as the
authorization check: a user can only touch what their own queries loaded.
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID

from vars_gridview.lib.annotation.association import BoundingBoxAssociation
from vars_gridview.server.frames import FrameSource
from vars_gridview.server.schemas import Box, Localization

_KNOWN_DATA_KEYS = {
    "x",
    "y",
    "width",
    "height",
    "verifier",
    "tags",
    "confidence",
    "generator",
    "image_reference_uuid",
}


@dataclass
class LocalizationRecord:
    association: BoundingBoxAssociation
    source: FrameSource
    is_image: bool
    recorded_timestamp: datetime | None = None
    video: dict[str, Any] = field(default_factory=dict)
    ancillary: dict[str, Any] = field(default_factory=dict)

    def to_schema(self) -> Localization:
        assoc = self.association
        data = assoc.data
        confidence = data.get("confidence")
        generator = data.get("generator")
        image_reference_uuid = data.get("image_reference_uuid")
        return Localization(
            uuid=assoc.uuid,
            observation_uuid=assoc.observation.uuid,
            imaged_moment_uuid=assoc.observation.imaged_moment_uuid,
            image_reference_uuid=str(image_reference_uuid)
            if image_reference_uuid
            else None,
            concept=assoc.concept,
            part=assoc.part,
            observer=assoc.observation.observer,
            group=assoc.observation.group,
            box=Box(x=assoc.x, y=assoc.y, width=assoc.width, height=assoc.height),
            verifier=assoc.verifier,
            training=assoc.is_training,
            confidence=float(confidence)
            if isinstance(confidence, (int, float))
            else None,
            generator=str(generator) if generator is not None else None,
            extra={k: v for k, v in data.items() if k not in _KNOWN_DATA_KEYS},
            source_id=self.source.id,
            source_kind="image" if self.is_image else "video",
            scale=(self.source.scale_x, self.source.scale_y),
            recorded_timestamp=self.recorded_timestamp,
            video_sequence_name=self.video.get("video_sequence_name"),
            video_reference_uuid=_str_or_none(self.video.get("video_reference_uuid")),
            elapsed_time_millis=self.video.get("elapsed_time_millis"),
            ancillary=self.ancillary,
        )


def _str_or_none(value: object) -> str | None:
    return None if value is None else str(value)


class ResultRegistry:
    """Bounded LRU of loaded localizations and their frame sources."""

    def __init__(self, max_records: int = 60_000) -> None:
        self._max = max_records
        self._records: OrderedDict[UUID, LocalizationRecord] = OrderedDict()
        self._sources: dict[str, FrameSource] = {}
        self._source_refs: dict[str, int] = {}
        self._counts: OrderedDict[str, int] = OrderedDict()
        self._lock = threading.Lock()

    def add(self, record: LocalizationRecord) -> None:
        uuid = record.association.uuid
        with self._lock:
            old = self._records.pop(uuid, None)
            if old is not None:
                self._release(old.source)
            self._records[uuid] = record
            self._retain(record.source)
            while len(self._records) > self._max:
                _, evicted = self._records.popitem(last=False)
                self._release(evicted.source)

    def record(self, uuid: UUID) -> LocalizationRecord | None:
        with self._lock:
            return self._records.get(uuid)

    def records(self, uuids: list[UUID]) -> tuple[list[LocalizationRecord], list[UUID]]:
        """Return known records, and the UUIDs that are not loaded."""
        found: list[LocalizationRecord] = []
        missing: list[UUID] = []
        with self._lock:
            for uuid in dict.fromkeys(uuids):
                record = self._records.get(uuid)
                if record is None or record.association.deleted:
                    missing.append(uuid)
                else:
                    found.append(record)
        return found, missing

    def discard(self, uuid: UUID) -> None:
        with self._lock:
            record = self._records.pop(uuid, None)
            if record is not None:
                self._release(record.source)

    def source(self, source_id: str) -> FrameSource | None:
        with self._lock:
            return self._sources.get(source_id)

    def cached_count(self, key: str) -> int | None:
        with self._lock:
            return self._counts.get(key)

    def remember_count(self, key: str, count: int) -> None:
        with self._lock:
            self._counts[key] = count
            self._counts.move_to_end(key)
            while len(self._counts) > 64:
                self._counts.popitem(last=False)

    def _retain(self, source: FrameSource) -> None:
        self._sources[source.id] = source
        self._source_refs[source.id] = self._source_refs.get(source.id, 0) + 1

    def _release(self, source: FrameSource) -> None:
        refs = self._source_refs.get(source.id, 0) - 1
        if refs <= 0:
            self._source_refs.pop(source.id, None)
            self._sources.pop(source.id, None)
        else:
            self._source_refs[source.id] = refs


__all__ = ["LocalizationRecord", "ResultRegistry"]
