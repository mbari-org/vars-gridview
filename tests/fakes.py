"""In-memory stand-ins for M3 services, shared by service and server tests."""

from __future__ import annotations

import json
from uuid import UUID

import requests

from vars_gridview.lib.annotation.association import BoundingBoxAssociation
from vars_gridview.lib.annotation.observation import Observation
from vars_gridview.server.memory import InMemoryAnnosaurus, MemoryResponse


class FakeResponse:
    def __init__(
        self, payload=None, *, status: int = 200, text: str = "", content=b""
    ) -> None:
        self._payload = payload
        self.status_code = status
        self.text = text
        self.content = content
        self.headers: dict[str, str] = {}

    def json(self):
        return self._payload

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            response = requests.Response()
            response.status_code = self.status_code
            raise requests.HTTPError(f"HTTP {self.status_code}", response=response)


def make_association(
    uuid: str,
    *,
    observation_uuid: str = "00000000-0000-0000-0000-0000000000b0",
    concept: str = "Aegina",
    box: dict | None = None,
) -> BoundingBoxAssociation:
    observation = Observation(
        uuid=UUID(observation_uuid),
        concept=concept,
        observer="someone",
        group="ROV",
        imaged_moment_uuid=UUID("00000000-0000-0000-0000-0000000000c0"),
    )
    return BoundingBoxAssociation(
        UUID(uuid),
        dict(box or {"x": 10, "y": 20, "width": 30, "height": 40}),
        observation,
        "self",
    )


class FakeAnnosaurus(InMemoryAnnosaurus):
    """In-memory Annosaurus; UUIDs in ``fail`` get a 500 on any write."""

    def __init__(self, rows: list[dict] | None = None) -> None:
        self.fail: set[str] = set()
        self.writes: list[tuple] = []
        super().__init__(rows)

    def _before_write(self, kind: str, uuid: str, data=None) -> MemoryResponse | None:
        self.writes.append((kind, uuid, data))
        return MemoryResponse({}, status=500) if uuid in self.fail else None

    def track(self, *associations: BoundingBoxAssociation) -> None:
        """Make the server know these locally built associations."""
        for a in associations:
            self.add_row(
                {
                    "imaged_moment_uuid": str(a.observation.imaged_moment_uuid),
                    "observation_uuid": str(a.observation.uuid),
                    "association_uuid": str(a.uuid),
                    "observer": a.observation.observer,
                    "concept": a.concept,
                    "observation_group": a.observation.group,
                    "to_concept": a.part,
                    "link_value": json.dumps(a.data),
                    "image_reference_uuid": "00000000-0000-0000-0000-0000000000d0",
                }
            )


class FakeKnowledgeBase:
    def __init__(
        self, concepts: list[str] | None = None, aliases: dict | None = None
    ) -> None:
        self.concepts = concepts or ["Aegina", "Bathochordaeus", "Nanomia"]
        self.aliases = aliases or {}

    def get_concepts(self) -> dict[str, str | None]:
        return dict.fromkeys(self.concepts)

    def get_concept_name(self, concept: str) -> str | None:
        concept = self.aliases.get(concept, concept)
        return concept if concept in self.concepts else None

    def get_parts(self) -> list[str]:
        return ["self", "tentacle"]

    def get_descendants(self, concept: str) -> list[str]:
        return [concept, f"{concept} sp. A"]

    def get_video_sequence_names(self) -> list[str]:
        return ["Doc Ricketts 1234"]


def image_row(
    association_uuid: str,
    *,
    moment: str = "00000000-0000-0000-0000-0000000000c1",
    image_reference: str = "00000000-0000-0000-0000-0000000000d1",
    observation: str | None = None,
    concept: str = "Aegina",
    box: dict | None = None,
) -> dict:
    """One query row for a box drawn on a still image."""
    return {
        "video_reference_uuid": "00000000-0000-0000-0000-0000000000e1",
        "imaged_moment_uuid": moment,
        "observation_uuid": observation or "b5e" + association_uuid[3:],
        "association_uuid": association_uuid,
        "image_reference_uuid": image_reference,
        "video_sequence_name": "Doc Ricketts 1234",
        "video_start_timestamp": "2024-01-01T00:00:00Z",
        "video_uri": "https://videos.example/master.mov",
        "video_width": 1920,
        "video_height": 1080,
        "index_recorded_timestamp": "2024-01-01T00:00:05Z",
        "image_url": f"https://images.example/{image_reference}.png",
        "observer": "someone",
        "concept": concept,
        "observation_group": "ROV",
        "link_name": "bounding box",
        "to_concept": "self",
        "link_value": json.dumps(
            {
                **(box or {"x": 10, "y": 20, "width": 30, "height": 40}),
                "image_reference_uuid": image_reference,
            }
        ),
        "depth_meters": 812.5,
    }


__all__ = [
    "FakeAnnosaurus",
    "FakeKnowledgeBase",
    "FakeResponse",
    "image_row",
    "make_association",
]
