"""Domain model for a VARS observation."""

from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, field_validator


class Observation(BaseModel):
    """A single VARS observation.

    An observation records *what* was seen (``concept``), *by whom*
    (``observer``), and links back to the imaged moment it belongs to.

    Attributes:
        uuid: Unique identifier of this observation in Annosaurus.
        concept: Scientific or common name of the observed organism/object.
        observer: Username of the observer who created this annotation.
        group: Observation group tag (e.g. ``"deep-sea"`` or ``"ROV"``).
        imaged_moment_uuid: UUID of the parent imaged moment.
    """

    uuid: UUID
    concept: str
    observer: str
    group: str
    imaged_moment_uuid: UUID

    @field_validator("group", mode="before")
    @classmethod
    def _no_group(cls, value: object) -> object:
        """VARS leaves the group empty (null) on many observations; that's
        no group, not an invalid observation whose boxes are dropped."""
        return "" if value is None else value


__all__ = ["Observation"]
