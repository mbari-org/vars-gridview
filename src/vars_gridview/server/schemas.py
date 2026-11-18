"""Request and response models for the HTTP API.

Mirrored by hand in ``web/src/api/types.ts``; keep the two in sync.
"""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field


class LoginRequest(BaseModel):
    username: str = Field(min_length=1)
    password: str = Field(min_length=1)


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


class SignOffInfo(BaseModel):
    """Someone checked a frame for one concept: every object of it is boxed,
    or none is there when *boxes* is empty."""

    moments: list[UUID]
    concept: str
    username: str
    signed_at: str
    boxes: list[UUID]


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


# Thin server: sign-in hands the browser its M3 endpoints; the browser does
# the rest and reports sign-offs and activity here.


class EndpointInfo(BaseModel):
    name: str
    url: str
    secret: str | None = None


class VectorSettings(BaseModel):
    qdrant_url: str
    qdrant_collection: str
    qdrant_api_key: str | None = None
    embeddings_url: str


class DetectorInfo(BaseModel):
    """An ONNX object detector for proposals, run in the browser."""

    name: str
    url: str
    input_size: int


class SessionDetails(BaseModel):
    username: str
    endpoints: list[EndpointInfo]
    vectors: VectorSettings | None = None
    detector: DetectorInfo | None = None


class SignFrameRequest(BaseModel):
    """A frame checked for some concepts: each with the boxes of it there."""

    moments: list[UUID] = Field(min_length=1, max_length=50)
    boxes: dict[str, list[UUID]] = Field(min_length=1, max_length=200)


class ReopenRequest(BaseModel):
    moments: list[UUID] = Field(min_length=1, max_length=50)
    concepts: list[str] = Field(min_length=1, max_length=200)
    # The frame's boxes, so the activity entry opens the frame.
    boxes: list[UUID] = Field(default_factory=list, max_length=5000)


class SignedForRequest(BaseModel):
    concepts: list[str] = Field(min_length=1, max_length=200)


class CoverageCount(BaseModel):
    concept: str
    exhaustive: int
    negative: int


class NewActivity(BaseModel):
    action: str
    boxes: list[UUID] = Field(min_length=1, max_length=50000)
    detail: str = Field(default="", max_length=2000)


__all__ = [
    "ActivityEntry",
    "ActivityPage",
    "Box",
    "Constraint",
    "CoverageCount",
    "CoverageLookup",
    "DetectorInfo",
    "EndpointInfo",
    "ExampleDoc",
    "LoginRequest",
    "NewActivity",
    "NewQuery",
    "PrefsPatch",
    "QueryBody",
    "QueryFilterDoc",
    "QueryImport",
    "QueryLibrary",
    "QueryOrder",
    "QueryPatch",
    "QueryRequest",
    "ReopenRequest",
    "SessionDetails",
    "SignFrameRequest",
    "SignOffInfo",
    "SignedForRequest",
    "StoredQueryInfo",
    "VectorDoc",
    "VectorQuery",
    "VectorSettings",
]
