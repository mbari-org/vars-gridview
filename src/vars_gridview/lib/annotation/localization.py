"""VARS bounding-box localization domain model (vars-feedback#338).

:class:`LocalizationRecord` is the Annosaurus localization as sent and
received (normalized [0, 1] coordinates, typed provenance and flags).
:class:`BoundingBoxLocalization` wraps one record with its observation and a
frame binding: the pixel size of the media the box is shown on. Pixel values
are always derived from the normalized record and the binding.

This module has no I/O; ``AnnotationService`` persists dirty state.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timezone
from typing import NamedTuple
from uuid import UUID

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator

from vars_gridview.lib.annotation.coordinates import (
    CropRegion,
    NormalizedBox,
    PixelBox,
)
from vars_gridview.lib.annotation.observation import Observation

BOUNDING_BOX = "bounding_box"
# The knowledge-base part meaning "the whole organism"; stored as no part.
WHOLE_PART = "self"


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def format_timestamp(value: datetime) -> str:
    """ISO-8601 UTC with milliseconds and a Z suffix."""
    utc = value.astimezone(timezone.utc)
    return utc.strftime("%Y-%m-%dT%H:%M:%S.") + f"{utc.microsecond // 1000:03d}Z"


class FrameSize(NamedTuple):
    """Pixel size of the media a box is shown on."""

    width: int
    height: int


class LocalizationRecord(BaseModel):
    """One Annosaurus localization (snake_case wire shape)."""

    model_config = ConfigDict(frozen=True, populate_by_name=True)

    localization_type: str = BOUNDING_BOX
    x: float
    y: float
    width: float
    height: float
    generator: str | None = None
    confidence: float | None = None
    observer: str | None = None
    observation_timestamp: datetime | None = None
    verifier: str | None = None
    verification_timestamp: datetime | None = None
    comment: str | None = None
    part: str | None = None
    training: bool = False
    truncated: bool = False
    difficult: bool = False
    uuid: UUID
    observation_uuid: UUID
    last_updated_time: datetime | None = Field(
        default=None,
        validation_alias=AliasChoices("last_updated_time", "last_updated_timestamp"),
    )

    @field_validator(
        "observation_timestamp",
        "verification_timestamp",
        "last_updated_time",
        mode="after",
    )
    @classmethod
    def _assume_utc(cls, value: datetime | None) -> datetime | None:
        """The query view returns zone-less timestamps; VARS stores UTC."""
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value

    @field_validator(
        "generator", "observer", "verifier", "comment", "part", mode="before"
    )
    @classmethod
    def _blank_is_none(cls, value: object) -> object:
        return None if value == "" else value

    def to_payload(self) -> dict:
        """Full PUT body: every set field, with the stale-write token.

        Annosaurus clears every field a PUT omits, so this always carries the
        whole record. Server-assigned identity is in the URL, not the body.
        """
        body = self.model_dump(
            exclude={"uuid", "observation_uuid", "last_updated_time"},
            exclude_none=True,
        )
        for key, value in body.items():
            if isinstance(value, datetime):
                body[key] = format_timestamp(value)
        if self.last_updated_time is not None:
            body["last_updated_timestamp"] = format_timestamp(self.last_updated_time)
        return body


class BoundingBoxLocalization:
    """A bounding-box localization bound to the media it is shown on.

    Dirty flags tell the service what to write: ``dirty_concept`` (the
    observation's concept) and ``dirty_localization`` (the localization record).
    """

    def __init__(
        self,
        record: LocalizationRecord,
        observation: Observation,
        frame: FrameSize,
        clock: Callable[[], datetime] = utc_now,
    ) -> None:
        if record.localization_type != BOUNDING_BOX:
            raise ValueError(f"not a bounding box: {record.localization_type}")
        NormalizedBox(record.x, record.y, record.width, record.height)  # validate
        self._record = record
        self._observation = observation
        self._frame = frame
        self._clock = clock
        self._dirty_concept = False
        self._dirty_localization = False
        self._deleted = False
        self._saved_concept = observation.concept

    # ── Identity and record ───────────────────────────────────────────────────

    @property
    def record(self) -> LocalizationRecord:
        return self._record

    @property
    def uuid(self) -> UUID:
        return self._record.uuid

    @property
    def observation(self) -> Observation:
        return self._observation

    @property
    def deleted(self) -> bool:
        return self._deleted

    @deleted.setter
    def deleted(self, value: bool) -> None:
        self._deleted = value

    @property
    def dirty_concept(self) -> bool:
        return self._dirty_concept

    @property
    def dirty_localization(self) -> bool:
        return self._dirty_localization

    @property
    def dirty(self) -> bool:
        return self._dirty_concept or self._dirty_localization

    def clear_dirty_concept(self) -> None:
        """The concept was saved."""
        self._saved_concept = self._observation.concept
        self._dirty_concept = False

    def discard_concept_edit(self) -> None:
        """Go back to the last saved concept (its save was refused)."""
        self._observation.concept = self._saved_concept
        self._dirty_concept = False

    def apply_server_record(self, record: LocalizationRecord) -> None:
        """Replace the record with the server's (after a save or a conflict)."""
        self._record = record
        self._dirty_localization = False

    # ── Geometry ──────────────────────────────────────────────────────────────

    @property
    def normalized(self) -> NormalizedBox:
        r = self._record
        return NormalizedBox(r.x, r.y, r.width, r.height)

    @property
    def frame(self) -> FrameSize:
        return self._frame

    def rebind_frame(self, frame: FrameSize) -> None:
        """Show the box on media of another size; the geometry is unchanged."""
        self._frame = frame

    def pixels_for(self, width: int, height: int) -> PixelBox:
        """Float pixel box in a frame of the given size."""
        return self.normalized.to_pixels(width, height)

    @property
    def crop_region(self) -> CropRegion:
        return self.normalized.crop_region(*self._frame)

    @property
    def x(self) -> int:
        return self.crop_region.x0

    @property
    def y(self) -> int:
        return self.crop_region.y0

    @property
    def width(self) -> int:
        return self.crop_region.width

    @property
    def height(self) -> int:
        return self.crop_region.height

    @property
    def xf(self) -> int:
        return self.crop_region.x1

    @property
    def yf(self) -> int:
        return self.crop_region.y1

    @property
    def pixel_corners(self) -> tuple[float, float, float, float]:
        """Exact corners ``(x, y, xf, yf)`` in the bound frame, for editors: drawing
        at the whole-pixel crop would put a near-edge box on the edge."""
        p = self.pixels_for(*self._frame)
        return p.x, p.y, p.x + p.width, p.y + p.height

    @property
    def box(self) -> tuple[int, int, int, int]:
        """Whole-pixel corners ``(x, y, xf, yf)`` in the bound frame."""
        region = self.crop_region
        return region.x0, region.y0, region.x1, region.y1

    def set_pixel_box(self, x: float, y: float, width: float, height: float) -> None:
        """Set the geometry from a pixel box in the bound frame.

        No-op when it quantizes to the current box. An edge newly on the frame
        boundary means the editor clamped the box, so ``truncated`` is set; it
        is never cleared here.

        Raises:
            CoordinateError: The box has no area inside the frame.
        """
        new = NormalizedBox.from_pixels(x, y, width, height, *self._frame)
        if new.crop_region(*self._frame) == self.crop_region:
            return
        newly_on_edge = new.boundary_edges() - self.normalized.boundary_edges()
        self._update(
            x=new.x,
            y=new.y,
            width=new.width,
            height=new.height,
            truncated=self._record.truncated or bool(newly_on_edge),
        )

    # ── Labels ────────────────────────────────────────────────────────────────

    @property
    def concept(self) -> str:
        return self._observation.concept

    @property
    def part(self) -> str:
        """Knowledge-base part; ``"self"`` when the box covers the whole organism."""
        return self._record.part or WHOLE_PART

    @property
    def text_label(self) -> str:
        if self._record.part is None:
            return self.concept
        return f"{self.concept} {self._record.part}"

    def set_concept(self, concept: str | None, part: str | None) -> None:
        """Set concept and/or part; ``None`` leaves that field unchanged."""
        if concept is not None and concept != self.concept:
            self._observation.concept = concept
            self._dirty_concept = True
        if part is not None:
            stored = None if part == WHOLE_PART else part
            self._update(part=stored)

    def set_verified_concept(
        self, concept: str | None, part: str | None, verifier: str
    ) -> None:
        """Relabel and verify: any change records the verifier and time."""
        before = (self.concept, self._record.part)
        self.set_concept(concept, part)
        changed = (self.concept, self._record.part) != before
        if changed or self._record.verifier != verifier:
            self._update(verifier=verifier, verification_timestamp=self._clock())

    # ── Verification and flags ────────────────────────────────────────────────

    @property
    def verifier(self) -> str | None:
        return self._record.verifier

    @property
    def verified(self) -> bool:
        return self._record.verifier is not None

    @property
    def verification_timestamp(self) -> datetime | None:
        return self._record.verification_timestamp

    def verify(self, verifier: str) -> None:
        if self._record.verifier != verifier:
            self._update(verifier=verifier, verification_timestamp=self._clock())

    def unverify(self) -> None:
        self._update(verifier=None, verification_timestamp=None)

    @property
    def is_training(self) -> bool:
        return self._record.training

    def mark_for_training(self) -> None:
        self._update(training=True)

    def unmark_for_training(self) -> None:
        self._update(training=False)

    @property
    def truncated(self) -> bool:
        return self._record.truncated

    def set_truncated(self, value: bool) -> None:
        self._update(truncated=value)

    @property
    def difficult(self) -> bool:
        return self._record.difficult

    def set_difficult(self, value: bool) -> None:
        self._update(difficult=value)

    @property
    def confidence(self) -> float | None:
        return self._record.confidence

    @property
    def generator(self) -> str | None:
        return self._record.generator

    # ── Display ───────────────────────────────────────────────────────────────

    @property
    def flags(self) -> list[str]:
        """Names of the flags set on the box, for badges and labels."""
        return [
            name
            for name, on in (
                ("truncated", self._record.truncated),
                ("difficult", self._record.difficult),
            )
            if on
        ]

    @property
    def flagged_label(self) -> str:
        """The label with its flags, e.g. ``"Pyrosoma (truncated)"``."""
        flags = self.flags
        return f"{self.text_label} ({', '.join(flags)})" if flags else self.text_label

    def info(self) -> dict[str, str]:
        """Ordered, human-readable fields for the info panel."""
        r = self._record

        def text(value: object) -> str:
            if value is None:
                return ""
            if isinstance(value, bool):
                return "yes" if value else "no"
            if isinstance(value, datetime):
                return format_timestamp(value)
            return str(value)

        w, h = self._frame
        return {
            "Type": r.localization_type,
            "Localization UUID": str(r.uuid),
            "Observation UUID": str(r.observation_uuid),
            "Normalized": f"x={r.x:.6f} y={r.y:.6f} w={r.width:.6f} h={r.height:.6f}",
            "Pixels": f"x={self.x} y={self.y} w={self.width} h={self.height} in {w}x{h}",
            "Part": text(r.part),
            "Generator": text(r.generator),
            "Confidence": text(r.confidence),
            "Observer": text(r.observer),
            "Drawn": text(r.observation_timestamp),
            "Verifier": text(r.verifier),
            "Verified": text(r.verification_timestamp),
            "Training": text(r.training),
            "Truncated": text(r.truncated),
            "Difficult": text(r.difficult),
            "Comment": text(r.comment),
            "Last updated": text(r.last_updated_time),
        }

    # ── Internals ─────────────────────────────────────────────────────────────

    def _update(self, **changes: object) -> None:
        current = self._record.model_dump()
        if all(current[key] == value for key, value in changes.items()):
            return
        self._record = self._record.model_copy(update=changes)
        self._dirty_localization = True


__all__ = [
    "BOUNDING_BOX",
    "WHOLE_PART",
    "BoundingBoxLocalization",
    "FrameSize",
    "LocalizationRecord",
    "format_timestamp",
    "utc_now",
]
