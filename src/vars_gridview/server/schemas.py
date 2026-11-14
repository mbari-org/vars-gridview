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


class VectorQuery(BaseModel):
    """Find boxes by meaning: a description, or boxes like some examples.

    The nearest *limit* boxes in Qdrant (narrowed by the constraints it can
    apply) become the result, then the query's constraints still apply.
    """

    model: str = "siglip2"
    text: str | None = Field(default=None, max_length=500)
    uuids: list[UUID] = Field(default_factory=list, max_length=500)
    limit: int = Field(default=500, ge=1, le=5000)
    min_score: float | None = None


class QueryRequest(BaseModel):
    constraints: list[Constraint] = Field(default_factory=list)
    vector: VectorQuery | None = None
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
    # The still image, or the (web-playable) video the frame comes from.
    media_url: str | None = None
    # identity-reference on the observation: which individual it is.
    identity: str | None = None
    # population-quantity on the observation: a box around a group ("999" is
    # "a bunch"). None for a single animal.
    population: str | None = None
    # How well it matched a description or example search, when there was one.
    score: float | None = None


class SkippedBox(BaseModel):
    """A box in the results that could not be shown, and why."""

    reason: str
    stage: Literal["row", "box", "frame"]
    detail: str = ""
    association_uuid: UUID | None = None
    observation_uuid: UUID | None = None
    imaged_moment_uuid: UUID | None = None
    concept: str | None = None
    observer: str | None = None
    video_sequence_name: str | None = None
    recorded_timestamp: str | None = None
    image_url: str | None = None
    video_uri: str | None = None
    link_value: str | None = None
    # A corrected box GridView can save for you, when the fault is safe to fix.
    repair: Box | None = None


class QueryPage(BaseModel):
    total: int
    offset: int
    limit: int
    localizations: list[Localization]
    skipped: int
    skipped_boxes: list[SkippedBox] = Field(default_factory=list)
    # Boxes left out as on frames already signed off for the query's classes.
    covered: int = 0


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


class ModelChoice(BaseModel):
    model: str = "dinov3"


class SimilarityRequest(ModelChoice):
    """Score boxes against example boxes, or against a description."""

    uuids: list[UUID] = Field(min_length=1)
    anchors: list[UUID] = Field(default_factory=list, max_length=500)
    text: str | None = Field(default=None, max_length=500)


class ClassifyRequest(ModelChoice):
    uuids: list[UUID] = Field(min_length=1, max_length=5000)
    k: int = Field(default=25, ge=3, le=200)
    threshold: float = Field(default=0.6, gt=0, le=1)


class MapRequest(ModelChoice):
    uuids: list[UUID] = Field(min_length=1, max_length=20000)


class DuplicatesRequest(ModelChoice):
    """Look across VARS for boxes nearly identical to these."""

    uuids: list[UUID] = Field(min_length=1, max_length=5000)
    threshold: float = Field(default=0.95, ge=0.5, le=1)
    k: int = Field(default=10, ge=1, le=100)


class DuplicatePair(BaseModel):
    a: UUID
    b: UUID
    score: float


class DuplicatesResult(BaseModel):
    pairs: list[DuplicatePair]
    # Copies found outside what the client has loaded.
    boxes: list[Localization]


class FramesRequest(BaseModel):
    source_ids: list[str] = Field(min_length=1, max_length=5000)


class CoverageLookup(BaseModel):
    moments: list[UUID] = Field(max_length=50000)


class ActivityEntry(BaseModel):
    """One change someone made, and the boxes it touched."""

    id: int
    at: str
    username: str
    action: str
    detail: str
    boxes: list[UUID]


class ActivityPage(BaseModel):
    entries: list[ActivityEntry]
    # Everyone with an entry, for choosing whose work to see.
    users: list[str]


class BalanceRequest(BaseModel):
    """Count training boxes within these constraints (none: all of VARS)."""

    constraints: list[Constraint] = Field(default_factory=list)


class ConceptBalanceInfo(BaseModel):
    concept: str
    training: int
    verified: int
    # Frames (imaged moments) signed off for the concept: boxed, or absent.
    exhaustive: int = 0
    negative: int = 0


class SignOffRequest(BaseModel):
    """Concepts checked on a frame, each matched exactly."""

    concepts: list[str] = Field(min_length=1, max_length=200)


class SignOffInfo(BaseModel):
    """Someone checked a frame for one concept: every object of it is boxed,
    or none is there when *boxes* is empty."""

    moments: list[UUID]
    concept: str
    username: str
    signed_at: str
    boxes: list[UUID]


class Arrangement(BaseModel):
    outlier: float | None
    order: int
    cluster: int


class Vote(BaseModel):
    name: str
    p: float


class RankVote(Vote):
    rank: str


class Suggestion(BaseModel):
    concepts: list[Vote]
    ranks: list[RankVote]
    suggestion: Vote | None
    suggestion_rank: str | None
    agreement: float
    neighbors: int
    relation: str = "none"


class IdentityRequest(SelectionRequest):
    """Link boxes' observations as one individual: a number, a new one, or
    none (unlink)."""

    value: str | None = Field(default=None, max_length=64)
    new: bool = False


class PopulationRequest(SelectionRequest):
    """Mark boxes' observations as groups of this many (999: a bunch), or
    as single animals (None)."""

    value: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,5}$")


class IdentityNumber(BaseModel):
    value: str
    concepts: dict[str, int]


class DiveIdentitiesInfo(BaseModel):
    sequence: str
    by_observation: dict[str, str]
    numbers: list[IdentityNumber]
    next: int


class AssociationInfo(BaseModel):
    uuid: UUID | None = None
    link_name: str
    to_concept: str | None = None
    link_value: str | None = None
    mime_type: str | None = None


class ObservationInfo(BaseModel):
    """An observation as VARS has it now, with its other associations."""

    uuid: UUID
    concept: str
    observer: str | None = None
    group: str | None = None
    activity: str | None = None
    observation_timestamp: str | None = None
    duration_millis: int | None = None
    associations: list[AssociationInfo]
    boxes: int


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


class RepairResult(BaseModel):
    repaired: list[UUID] = Field(default_factory=list)
    failures: list[Failure] = Field(default_factory=list)


class CreateRequest(BaseModel):
    """A new box drawn on a loaded frame."""

    source_id: str
    concept: str = Field(min_length=1)
    part: str | None = None
    box: Box


class MutationResult(BaseModel):
    created: list[Localization] = Field(default_factory=list)
    updated: list[Localization] = Field(default_factory=list)
    deleted: list[UUID] = Field(default_factory=list)
    restored: list[Restored] = Field(default_factory=list)
    failures: list[Failure] = Field(default_factory=list)
    concept_remapped: ConceptRemap | None = None
    # Identity references now on observations, after an identity change.
    identities: dict[str, str | None] = Field(default_factory=dict)
    # Population quantities now on observations, after a population change.
    populations: dict[str, str | None] = Field(default_factory=dict)
    # Id to undo (or redo) this change with; None when nothing changed.
    change: str | None = None


# Saved queries. The body is the web app's query document; the server checks
# its shape so a bad import can't store something the app can't open.


class QueryFilterDoc(BaseModel):
    kind: str = Field(min_length=1, max_length=64)
    values: list[str] = Field(default_factory=list, max_length=20_000)
    min: float | None = None
    max: float | None = None
    expanded: list[str] | None = Field(default=None, max_length=20_000)


class ExampleDoc(BaseModel):
    uuid: UUID
    concept: str = ""
    source_id: str | None = None
    box: Box | None = None


class VectorDoc(BaseModel):
    model: str = Field(min_length=1, max_length=64)
    text: str | None = Field(default=None, max_length=1000)
    examples: list[ExampleDoc] = Field(default_factory=list, max_length=50)


class QueryBody(BaseModel):
    filters: list[QueryFilterDoc] = Field(default_factory=list, max_length=100)
    vector: VectorDoc | None = None
    page_size: int = Field(default=2000, ge=1, le=20_000)


class NewQuery(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=4000)
    body: QueryBody


class QueryImport(BaseModel):
    queries: list[NewQuery] = Field(min_length=1, max_length=500)


class QueryPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    body: QueryBody | None = None


class QueryOrder(BaseModel):
    ids: list[str] = Field(max_length=2000)


class StoredQueryInfo(BaseModel):
    id: str
    kind: Literal["saved", "recent"]
    name: str
    description: str
    body: QueryBody
    created_at: str
    updated_at: str
    last_run_at: str | None
    run_count: int


class QueryLibrary(BaseModel):
    saved: list[StoredQueryInfo]
    recent: list[StoredQueryInfo]


class PrefsPatch(BaseModel):
    """Preferences to merge; null removes a key."""

    values: dict[str, Any] = Field(max_length=200)


__all__ = [
    "ActivityEntry",
    "ActivityPage",
    "Arrangement",
    "AssociationInfo",
    "BalanceRequest",
    "Box",
    "ClassifyRequest",
    "ConceptBalanceInfo",
    "ConceptRemap",
    "Constraint",
    "CoverageLookup",
    "CreateRequest",
    "DeletePlan",
    "DeleteRequest",
    "DiveIdentitiesInfo",
    "DuplicatePair",
    "DuplicatesRequest",
    "DuplicatesResult",
    "ExampleDoc",
    "Failure",
    "FramesRequest",
    "IdentityNumber",
    "IdentityRequest",
    "LabelRequest",
    "Localization",
    "LoginRequest",
    "MapRequest",
    "ModelChoice",
    "MutationResult",
    "NewQuery",
    "ObservationInfo",
    "PopulationRequest",
    "PrefsPatch",
    "QueryBody",
    "QueryFilterDoc",
    "QueryImport",
    "QueryLibrary",
    "QueryOrder",
    "QueryPage",
    "QueryPatch",
    "QueryRequest",
    "RankVote",
    "RepairResult",
    "Restored",
    "SelectionRequest",
    "SessionInfo",
    "SignOffInfo",
    "SignOffRequest",
    "SimilarityRequest",
    "SkippedBox",
    "StoredQueryInfo",
    "Suggestion",
    "TrainingRequest",
    "VectorDoc",
    "VectorQuery",
    "VerifyRequest",
    "Vote",
]
