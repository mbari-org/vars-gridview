"""An Annosaurus stand-in that keeps everything in memory.

Backs the demo server and the tests. It models the parts of Annosaurus
GridView relies on: imaged moments hold observations, observations hold
associations, updates without an ``observation_timestamp`` reset it to now,
and deleting the last observation of an imaged moment without images
deletes the moment too.
"""

from __future__ import annotations

import json
import re
import threading
import uuid as uuid_lib
from datetime import UTC, datetime

import requests

from vars_gridview.lib.m3.query import QueryRequest
from vars_gridview.services.query_rows import QUERY_SELECT_COLUMNS

OBSERVATION_COLUMNS = {
    "observation_uuid": "uuid",
    "observer": "observer",
    "concept": "concept",
    "observation_group": "group",
}
ASSOCIATION_COLUMNS = ("association_uuid", "link_name", "to_concept", "link_value")


class MemoryResponse:
    """The slice of :class:`requests.Response` the services use."""

    def __init__(self, payload=None, status: int = 200, text: str = "") -> None:
        self._payload = payload
        self.status_code = status
        self.text = text
        self.content = text.encode()
        self.headers: dict[str, str] = {}

    def json(self):
        return self._payload

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            response = requests.Response()
            response.status_code = self.status_code
            raise requests.HTTPError(f"HTTP {self.status_code}", response=response)


def _now() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


class InMemoryAnnosaurus:
    """Thread-safe in-memory Annosaurus.

    Load it with :meth:`add_row`, one localization query row per box.
    Subclasses can override :meth:`_before_write` to fail or record writes.
    """

    def __init__(self, rows: list[dict] | None = None) -> None:
        self._lock = threading.RLock()
        # Imaged moments keep their query columns after deletion, so a
        # recreated moment can be served again.
        self.moments: dict[str, dict] = {}
        self.deleted_moments: set[str] = set()
        self.observations: dict[str, dict] = {}
        self.associations: dict[str, dict] = {}
        for row in rows or []:
            self.add_row(row)

    # Loading

    def add_row(self, row: dict) -> None:
        with self._lock:
            moment = str(row["imaged_moment_uuid"])
            observation = str(row["observation_uuid"])
            static = {
                k: v
                for k, v in row.items()
                if k not in OBSERVATION_COLUMNS and k not in ASSOCIATION_COLUMNS
            }
            self.moments.setdefault(moment, static)
            self.observations.setdefault(
                observation,
                {
                    "imaged_moment_uuid": moment,
                    "concept": row["concept"],
                    "observer": row.get("observer", ""),
                    "group": row.get("observation_group", ""),
                    "activity": None,
                    "observation_timestamp": row.get(
                        "observation_timestamp", "2024-01-01T00:00:00Z"
                    ),
                },
            )
            self.associations[str(row["association_uuid"])] = {
                "observation_uuid": observation,
                "link_name": row.get("link_name", "bounding box"),
                "to_concept": row.get("to_concept", "self"),
                "link_value": row["link_value"],
                "mime_type": "application/json",
            }

    def concept_of(self, association_uuid: str) -> str:
        with self._lock:
            association = self.associations[association_uuid]
            return self.observations[association["observation_uuid"]]["concept"]

    # Queries

    def _rows(self) -> list[dict]:
        rows = []
        # Every association, like the annotations view; queries for boxes
        # constrain link_name themselves.
        for key, association in self.associations.items():
            observation = self.observations[association["observation_uuid"]]
            moment = observation["imaged_moment_uuid"]
            rows.append(
                {
                    **self.moments[moment],
                    "imaged_moment_uuid": moment,
                    "observation_uuid": association["observation_uuid"],
                    "association_uuid": key,
                    "observer": observation["observer"],
                    "concept": observation["concept"],
                    "observation_group": observation["group"],
                    "link_name": association["link_name"],
                    "to_concept": association["to_concept"],
                    "link_value": association["link_value"],
                }
            )
        return rows

    def _matching(self, request: QueryRequest) -> list[dict]:
        rows = self._rows()
        for c in request.where or []:
            values = {c.equals} if c.equals is not None else set(c.in_ or []) or None
            if values is not None and c.column in QUERY_SELECT_COLUMNS:
                rows = [r for r in rows if str(r.get(c.column)) in values]
            elif c.column == "link_value" and (c.like or c.notlike):
                pattern = _like(c.like or c.notlike)
                rows = [
                    r
                    for r in rows
                    if bool(pattern.fullmatch(r["link_value"])) == bool(c.like)
                ]
            elif c.min is not None or c.max is not None or c.minmax:
                lo = c.minmax[0] if c.minmax else c.min
                hi = c.minmax[1] if c.minmax else c.max
                rows = [
                    r
                    for r in rows
                    if r.get(c.column) is not None
                    and (lo is None or r[c.column] >= lo)
                    and (hi is None or r[c.column] <= hi)
                ]
        # Stable, unique order, so pages never overlap.
        return sorted(
            rows,
            key=lambda r: (
                str(r.get("index_recorded_timestamp", "")),
                r["association_uuid"],
            ),
        )

    def query_count(self, request: QueryRequest) -> MemoryResponse:
        with self._lock:
            return MemoryResponse({"count": len(self._matching(request))})

    def query_download(self, request: QueryRequest) -> MemoryResponse:
        with self._lock:
            page = self._matching(request)[
                request.offset : request.offset + request.limit
            ]
        lines = ["\t".join(QUERY_SELECT_COLUMNS)]
        lines += [
            "\t".join(
                "" if r.get(c) is None else str(r[c]) for c in QUERY_SELECT_COLUMNS
            )
            for r in page
        ]
        return MemoryResponse(text="\n".join(lines) + "\n")

    # Reads

    def _observation_json(self, uuid: str) -> dict:
        observation = self.observations[uuid]
        return {
            "uuid": uuid,
            **{k: v for k, v in observation.items() if v is not None},
            "associations": [
                {
                    "uuid": k,
                    **{
                        f: a[f]
                        for f in ("link_name", "to_concept", "link_value", "mime_type")
                    },
                }
                for k, a in self.associations.items()
                if a["observation_uuid"] == uuid
            ],
        }

    def get_observation(self, uuid: str) -> MemoryResponse:
        with self._lock:
            if uuid not in self.observations:
                return MemoryResponse(None, 404)
            return MemoryResponse(self._observation_json(uuid))

    def get_imaged_moment(self, uuid: str) -> MemoryResponse:
        with self._lock:
            if uuid not in self.moments or uuid in self.deleted_moments:
                return MemoryResponse(None, 404)
            static = self.moments[uuid]
            image = static.get("image_reference_uuid")
            return MemoryResponse(
                {
                    "uuid": uuid,
                    "video_reference_uuid": static.get("video_reference_uuid"),
                    "recorded_timestamp": static.get("index_recorded_timestamp"),
                    "elapsed_time_millis": static.get("index_elapsed_time_millis")
                    or None,
                    "observations": [
                        self._observation_json(k)
                        for k, o in self.observations.items()
                        if o["imaged_moment_uuid"] == uuid
                    ],
                    "image_references": (
                        [{"uuid": image, "url": static.get("image_url")}]
                        if image
                        else []
                    ),
                }
            )

    def get_image_reference(self, uuid: str) -> MemoryResponse:
        with self._lock:
            for static in self.moments.values():
                if str(static.get("image_reference_uuid")) == uuid and static.get(
                    "image_url"
                ):
                    return MemoryResponse({"uuid": uuid, "url": static["image_url"]})
        return MemoryResponse(None, 404)

    # Writes

    def _before_write(self, kind: str, uuid: str, data=None) -> MemoryResponse | None:
        """Hook run before every write; a returned response replaces it."""
        return None

    def update_observation(self, uuid: str, data: dict) -> MemoryResponse:
        if blocked := self._before_write("update_observation", uuid, data):
            return blocked
        with self._lock:
            observation = self.observations.get(uuid)
            if observation is None:
                return MemoryResponse(None, 404)
            for key in ("concept", "observer", "group", "activity"):
                if data.get(key) is not None:
                    observation[key] = data[key]
            # Annosaurus does this too: no timestamp sent means "now".
            observation["observation_timestamp"] = (
                data.get("observation_timestamp") or _now()
            )
            return MemoryResponse(self._observation_json(uuid))

    def update_association(self, uuid: str, data: dict) -> MemoryResponse:
        if blocked := self._before_write("update_association", uuid, data):
            return blocked
        with self._lock:
            association = self.associations.get(uuid)
            if association is None:
                return MemoryResponse(None, 404)
            for key in ("to_concept", "link_value"):
                if data.get(key) is not None:
                    association[key] = data[key]
            return MemoryResponse({"uuid": uuid, **association})

    def create_association(self, data: dict) -> MemoryResponse:
        observation = str(data.get("observation_uuid"))
        if blocked := self._before_write("create_association", observation, data):
            return blocked
        with self._lock:
            if observation not in self.observations:
                return MemoryResponse(None, 404)
            key = str(uuid_lib.uuid4())
            self.associations[key] = {
                "observation_uuid": observation,
                "link_name": data["link_name"],
                "to_concept": data.get("to_concept") or "self",
                "link_value": data.get("link_value", ""),
                "mime_type": data.get("mime_type"),
            }
            return MemoryResponse({"uuid": key, **self.associations[key]})

    def delete_association(self, uuid: str) -> MemoryResponse:
        return self.delete_associations([uuid])

    def delete_associations(self, uuids: list[str]) -> MemoryResponse:
        for uuid in uuids:
            if blocked := self._before_write("delete_association", uuid):
                return blocked
        with self._lock:
            for uuid in uuids:
                self.associations.pop(uuid, None)
        return MemoryResponse(None, 204)

    def delete_observation(self, uuid: str) -> MemoryResponse:
        return self.delete_observations([uuid])

    def delete_observations(self, uuids: list[str]) -> MemoryResponse:
        for uuid in uuids:
            if blocked := self._before_write("delete_observation", uuid):
                return blocked
        with self._lock:
            for uuid in uuids:
                observation = self.observations.pop(uuid, None)
                if observation is None:
                    continue
                for key in [
                    k
                    for k, a in self.associations.items()
                    if a["observation_uuid"] == uuid
                ]:
                    del self.associations[key]
                moment = observation["imaged_moment_uuid"]
                others = any(
                    o["imaged_moment_uuid"] == moment
                    for o in self.observations.values()
                )
                if not others and not self.moments[moment].get("image_reference_uuid"):
                    self.deleted_moments.add(moment)
        return MemoryResponse(None, 204)

    def create_annotations(self, annotations: list[dict]) -> MemoryResponse:
        """Like Annosaurus: UUIDs sent are ignored (new ones are generated),
        and the reply lists every observation on the moments touched."""
        for annotation in annotations:
            key = str(annotation.get("observation_uuid", ""))
            if blocked := self._before_write("create_annotation", key, annotation):
                return blocked
        touched: list[str] = []
        with self._lock:
            for annotation in annotations:
                moment = str(annotation.get("imaged_moment_uuid") or uuid_lib.uuid4())
                if moment not in self.moments:
                    return MemoryResponse({"message": "Unknown imaged moment"}, 400)
                self.deleted_moments.discard(moment)
                observation = str(uuid_lib.uuid4())
                self.observations[observation] = {
                    "imaged_moment_uuid": moment,
                    "concept": annotation["concept"],
                    "observer": annotation.get("observer", ""),
                    "group": annotation.get("group", ""),
                    "activity": annotation.get("activity"),
                    "observation_timestamp": annotation.get("observation_timestamp")
                    or _now(),
                }
                for association in annotation.get("associations", []):
                    self.associations[str(uuid_lib.uuid4())] = {
                        "observation_uuid": observation,
                        "link_name": association["link_name"],
                        "to_concept": association.get("to_concept") or "self",
                        "link_value": association.get("link_value", ""),
                        "mime_type": association.get("mime_type"),
                    }
                if moment not in touched:
                    touched.append(moment)
            created = [
                {
                    "observation_uuid": key,
                    **{
                        k: v
                        for k, v in self._observation_json(key).items()
                        if k != "uuid"
                    },
                }
                for moment in touched
                for key, o in self.observations.items()
                if o["imaged_moment_uuid"] == moment
            ]
        return MemoryResponse(created)

    # Helpers for tests and the demo

    def box(self, association_uuid: str) -> dict:
        """Parsed ``link_value`` of a box."""
        with self._lock:
            return json.loads(self.associations[association_uuid]["link_value"])


__all__ = ["InMemoryAnnosaurus", "MemoryResponse"]


def _like(pattern: str) -> re.Pattern:
    """SQL LIKE as a regex: % is any run, _ any one character."""
    parts = (
        ".*" if ch == "%" else "." if ch == "_" else re.escape(ch) for ch in pattern
    )
    return re.compile("".join(parts), re.DOTALL)
