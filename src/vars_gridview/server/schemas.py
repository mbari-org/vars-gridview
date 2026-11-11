"""Request and response models for the HTTP API.

Mirrored by hand in ``web/src/api/types.ts``; keep the two in sync.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator


class LoginRequest(BaseModel):
    username: str = Field(min_length=1)
    password: str = Field(min_length=1)


class SessionInfo(BaseModel):
    username: str


class Box(BaseModel):
    x: int = Field(ge=0)
    y: int = Field(ge=0)
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class Constraint(BaseModel):
    """One Annosaurus query constraint; ``in`` is spelled ``in_`` in Python."""

    model_config = {"populate_by_name": True}

    column: str = Field(pattern=r"^[a-z_]+$")
    equals: str | None = None
    in_: list[str] | None = Field(default=None, alias="in")
    like: str | None = None
    notlike: str | None = None
    contains: str | None = None
    min: float | None = None
    max: float | None = None
    minmax: list[float] | None = None
    isnull: bool | None = None


class QueryRequest(BaseModel):
    constraints: list[Constraint] = Field(default_factory=list)
    limit: int = Field(default=1000, ge=1)
    offset: int = Field(default=0, ge=0)
    # Total when the current page loaded; set when paging forward so boxes
    # edited out of the results on that page don't make the next page skip.
    previous_total: int | None = Field(default=None, ge=0)


class Localization(BaseModel):
    uuid: UUID
    observation_uuid: UUID
    imaged_moment_uuid: UUID
    image_reference_uuid: str | None
    concept: str
    part: str
    observer: str
    group: str
    box: Box
    verifier: str | None
    training: bool
    confidence: float | None
    generator: str | None
    extra: dict[str, Any]
    source_id: str
    source_kind: Literal["image", "video"]
    scale: tuple[float, float]
    recorded_timestamp: datetime | None
    video_sequence_name: str | None
    video_reference_uuid: str | None
    elapsed_time_millis: int | None
    ancillary: dict[str, Any]


class QueryPage(BaseModel):
    total: int
    offset: int
    limit: int
    localizations: list[Localization]
    skipped: int


class SelectionRequest(BaseModel):
    uuids: list[UUID] = Field(min_length=1)


class LabelRequest(SelectionRequest):
    concept: str | None = None
    part: str | None = None

    @field_validator("concept", "part")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        value = value.strip() if value is not None else None
        return value or None


class VerifyRequest(SelectionRequest):
    verified: bool


class TrainingRequest(SelectionRequest):
    training: bool


class DeleteRequest(SelectionRequest):
    delete_dangling_observations: bool = False


class DeletePlan(BaseModel):
    dangling_observations: int


class Failure(BaseModel):
    uuid: UUID
    error: str


class ConceptRemap(BaseModel):
    requested: str
    canonical: str


class Restored(BaseModel):
    """A deleted box brought back by undo, possibly under a new UUID."""

    previous_uuid: UUID
    localization: Localization


class MutationResult(BaseModel):
    updated: list[Localization] = Field(default_factory=list)
    deleted: list[UUID] = Field(default_factory=list)
    restored: list[Restored] = Field(default_factory=list)
    failures: list[Failure] = Field(default_factory=list)
    concept_remapped: ConceptRemap | None = None
    # Id to undo (or redo) this change with; None when nothing changed.
    change: str | None = None


__all__ = [
    "Box",
    "ConceptRemap",
    "Constraint",
    "DeletePlan",
    "DeleteRequest",
    "Failure",
    "LabelRequest",
    "Localization",
    "LoginRequest",
    "MutationResult",
    "QueryPage",
    "QueryRequest",
    "Restored",
    "SelectionRequest",
    "SessionInfo",
    "TrainingRequest",
    "VerifyRequest",
]
