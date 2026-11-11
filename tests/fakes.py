"""In-memory stand-ins for M3 services, shared by service and server tests."""

from __future__ import annotations

import json
from uuid import UUID

import requests

from vars_gridview.lib.annotation.association import BoundingBoxAssociation
from vars_gridview.lib.annotation.observation import Observation
from vars_gridview.services.query_rows import QUERY_SELECT_COLUMNS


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


class FakeAnnosaurus:
    """Records writes; UUIDs in ``fail`` get a 500 on any write."""

    def __init__(self, rows: list[dict] | None = None) -> None:
        self.rows = rows or []
        self.fail: set[str] = set()
        self.writes: list[tuple] = []
        self.observation_boxes: dict[str, list[str]] = {}

    def _write(self, kind: str, uuid: str, data=None) -> FakeResponse:
        self.writes.append((kind, uuid, data))
        return FakeResponse({}, status=500 if uuid in self.fail else 200)

    def update_observation(self, uuid: str, data: dict) -> FakeResponse:
        return self._write("update_observation", uuid, data)

    def update_association(self, uuid: str, data: dict) -> FakeResponse:
        return self._write("update_association", uuid, data)

    def delete_association(self, uuid: str) -> FakeResponse:
        return self._write("delete_association", uuid)

    def delete_observation(self, uuid: str) -> FakeResponse:
        return self._write("delete_observation", uuid)

    def get_observation(self, uuid: str) -> FakeResponse:
        boxes = self.observation_boxes.get(uuid, [])
        return FakeResponse(
            {"associations": [{"uuid": b, "link_name": "bounding box"} for b in boxes]}
        )

    def get_image_reference(self, uuid: str) -> FakeResponse:
        return FakeResponse({"url": f"https://images.example/{uuid}.png"})

    def query_count(self, request) -> FakeResponse:
        return FakeResponse({"count": len(self.rows)})

    def query_download(self, request) -> FakeResponse:
        page = self.rows[request.offset : request.offset + request.limit]
        lines = ["\t".join(QUERY_SELECT_COLUMNS)]
        for row in page:
            lines.append("\t".join(str(row.get(c, "")) for c in QUERY_SELECT_COLUMNS))
        return FakeResponse(text="\n".join(lines) + "\n")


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
        "observation_uuid": observation or association_uuid[:-4] + "0b5e",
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
