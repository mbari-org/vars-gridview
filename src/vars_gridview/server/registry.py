"""Per-session memory of what a user's queries returned.

Mutations name localizations by UUID, and image requests name frame
sources by id. The registry resolves both, and doubles as the
authorization check: a user can only touch what their own queries loaded.
"""

from __future__ import annotations

import threading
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
    generation: int = 0
    identity: str | None = None
    population: str | None = None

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
            media_url=self.source.url or None,
            identity=self.identity,
            population=self.population,
        )


def _str_or_none(value: object) -> str | None:
    return None if value is None else str(value)


class ResultRegistry:
    """Localizations and frame sources from a session's recent queries.

    Only the last ``keep_queries`` result sets are kept, so memory stays
    proportional to what a user has open (a few tabs), not to how long
    they have been working.
    """

    def __init__(self, keep_queries: int = 3) -> None:
        self._keep = keep_queries
        self._generation = 0
        self._records: dict[UUID, LocalizationRecord] = {}
        self._by_observation: dict[UUID, set[UUID]] = {}
        self._by_source: dict[str, set[UUID]] = {}
        self._sources: dict[str, FrameSource] = {}
        self._source_refs: dict[str, int] = {}
        # Skipped boxes this session may repair: uuid -> (generation, obs, link_value)
        self._repairable: dict[UUID, tuple[int, UUID, str]] = {}
        self._lock = threading.Lock()

    def begin_query(self) -> int:
        """Start a new result set and drop ones older than ``keep_queries``."""
        with self._lock:
            self._generation += 1
            oldest = self._generation - self._keep + 1
            for uuid in [u for u, r in self._records.items() if r.generation < oldest]:
                self._remove(uuid)
            for uuid in [u for u, r in self._repairable.items() if r[0] < oldest]:
                del self._repairable[uuid]
            return self._generation

    def allow_repair(self, uuid: UUID, observation: UUID, link_value: str) -> None:
        """Let this session fix a skipped box, if it still has *link_value*."""
        with self._lock:
            self._repairable[uuid] = (self._generation, observation, link_value)

    def repairable(self, uuid: UUID) -> tuple[UUID, str] | None:
        """The observation and loaded link value of a fixable skipped box."""
        with self._lock:
            entry = self._repairable.get(uuid)
            return None if entry is None else (entry[1], entry[2])

    def repaired(self, uuid: UUID) -> None:
        with self._lock:
            self._repairable.pop(uuid, None)

    @property
    def generation(self) -> int:
        """The newest result set; records added now are kept with it."""
        with self._lock:
            return self._generation

    def add(self, record: LocalizationRecord) -> None:
        with self._lock:
            self._remove(record.association.uuid)
            uuid = record.association.uuid
            self._records[uuid] = record
            self._by_observation.setdefault(
                record.association.observation.uuid, set()
            ).add(uuid)
            self._by_source.setdefault(record.source.id, set()).add(uuid)
            self._retain(record.source)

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

    def on_observation(self, observation_uuid: UUID) -> list[LocalizationRecord]:
        """Loaded boxes that belong to one observation (possibly other pages)."""
        with self._lock:
            uuids = self._by_observation.get(observation_uuid, set())
            return [self._records[u] for u in uuids if u in self._records]

    def on_source(self, source_id: str) -> list[LocalizationRecord]:
        """Loaded boxes drawn on one frame."""
        with self._lock:
            uuids = self._by_source.get(source_id, set())
            return [self._records[u] for u in uuids if u in self._records]

    def discard(self, uuid: UUID) -> None:
        with self._lock:
            self._remove(uuid)

    def source(self, source_id: str) -> FrameSource | None:
        with self._lock:
            return self._sources.get(source_id)

    def __len__(self) -> int:
        with self._lock:
            return len(self._records)

    def _remove(self, uuid: UUID) -> None:
        record = self._records.pop(uuid, None)
        if record is None:
            return
        observation = record.association.observation.uuid
        siblings = self._by_observation.get(observation)
        if siblings is not None:
            siblings.discard(uuid)
            if not siblings:
                del self._by_observation[observation]
        on_frame = self._by_source.get(record.source.id)
        if on_frame is not None:
            on_frame.discard(uuid)
            if not on_frame:
                del self._by_source[record.source.id]
        self._release(record.source)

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
