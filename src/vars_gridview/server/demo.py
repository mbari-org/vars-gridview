"""Self-contained demo backend: ``vars-gridview-server --demo``.

Stands in for every M3 service with in-memory data and synthetic frames,
so the web app can be developed and shown without VARS access. Any
username and password sign in. Edits persist until the server stops.
"""

from __future__ import annotations

import json
import random
import threading
import zlib
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid5

import cv2
import numpy as np
import requests

from vars_gridview.lib.m3.query import QueryRequest
from vars_gridview.server.session import Services
from vars_gridview.services.annotation_operations import AnnotationOperations
from vars_gridview.services.annotation_service import AnnotationService
from vars_gridview.services.query_rows import QUERY_SELECT_COLUMNS

_NS = UUID("6f1c2d3e-0000-4000-8000-000000000000")
CONCEPTS = [
    "Aegina citrea",
    "Bathochordaeus stygius",
    "Chiroteuthis calyx",
    "Nanomia bijuga",
    "Poeobius meseres",
    "Solmissus",
    "Vampyroteuthis infernalis",
    "Beroe",
    "Apolemia",
    "Tomopteris",
    "Sergestes similis",
    "Physonectae",
]
PARTS = ["self", "tentacle", "bell", "house", "fin"]
USERS = ["brian", "kakani", "kevin", "lonny", "nancy", "susan"]
SEQUENCES = ["Doc Ricketts 1544", "Doc Ricketts 1601", "Ventana 4410"]
FRAME_W, FRAME_H = 1920, 1080


class _Response:
    def __init__(self, payload=None, status: int = 200, text: str = "") -> None:
        self._payload = payload
        self.status_code = status
        self.text = text
        self.headers: dict[str, str] = {}

    def json(self):
        return self._payload

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            response = requests.Response()
            response.status_code = self.status_code
            raise requests.HTTPError(f"HTTP {self.status_code}", response=response)


def _id(*parts: object) -> str:
    return str(uuid5(_NS, "/".join(map(str, parts))))


class DemoAnnosaurus:
    """Query and edit a generated set of boxes held in memory."""

    def __init__(self, frames: int = 260, seed: int = 7) -> None:
        rng = random.Random(seed)
        self._lock = threading.Lock()
        self.rows: dict[str, dict] = {}
        start = datetime(2024, 5, 14, 17, 0, tzinfo=UTC)
        for f in range(frames):
            moment = _id("moment", f)
            image_ref = _id("image", f)
            when = start + timedelta(seconds=37 * f)
            sequence = SEQUENCES[f * len(SEQUENCES) // frames]
            depth = round(200 + 6 * f + rng.random() * 20, 1)
            for b in range(rng.choice([1, 1, 2, 3, 4])):
                w = rng.randint(70, 360)
                h = int(w * rng.uniform(0.5, 1.6))
                box = {
                    "x": rng.randint(0, FRAME_W - w),
                    "y": rng.randint(0, FRAME_H - min(h, FRAME_H - 1) - 1),
                    "width": w,
                    "height": min(h, FRAME_H - 1),
                    "image_reference_uuid": image_ref,
                }
                if rng.random() < 0.45:
                    box["verifier"] = rng.choice(USERS)
                if rng.random() < 0.25:
                    box["tags"] = ["training"]
                if rng.random() < 0.6:
                    box["generator"] = "yolo11x-midwater"
                    box["confidence"] = round(rng.uniform(0.3, 0.99), 3)
                association = _id("assoc", f, b)
                self.rows[association] = {
                    "video_reference_uuid": _id("video", sequence),
                    "imaged_moment_uuid": moment,
                    "observation_uuid": _id("obs", f, b),
                    "association_uuid": association,
                    "image_reference_uuid": image_ref,
                    "video_sequence_name": sequence,
                    "camera_platform": sequence.split()[0]
                    + (" Ricketts" if sequence.startswith("Doc") else ""),
                    "video_start_timestamp": start.isoformat(),
                    "video_uri": f"https://demo.invalid/{sequence}.mov",
                    "video_width": FRAME_W,
                    "video_height": FRAME_H,
                    "index_recorded_timestamp": when.isoformat(),
                    "image_url": f"demo://frame/{f}",
                    "observer": rng.choice(USERS),
                    "concept": rng.choice(CONCEPTS),
                    "observation_group": "ROV",
                    "link_name": "bounding box",
                    "to_concept": "self",
                    "link_value": json.dumps(box),
                    "depth_meters": depth,
                    "latitude": 36.7 + rng.random() / 10,
                    "longitude": -122.05 - rng.random() / 10,
                    "temperature_celsius": round(4 + rng.random() * 6, 2),
                    "oxygen_ml_per_l": round(0.3 + rng.random(), 2),
                }

    # Queries

    def _matching(self, request: QueryRequest) -> list[dict]:
        rows = list(self.rows.values())
        for c in request.where or []:
            values = {c.equals} if c.equals is not None else set(c.in_ or []) or None
            if values is not None and c.column in QUERY_SELECT_COLUMNS:
                rows = [r for r in rows if str(r.get(c.column)) in values]
            elif c.column == "link_value" and (c.like or c.notlike):
                key = (c.like or c.notlike).split('"')[1]
                rows = [r for r in rows if (key in r["link_value"]) == bool(c.like)]
            elif c.column == "depth_meters":
                lo = c.minmax[0] if c.minmax else c.min
                hi = c.minmax[1] if c.minmax else c.max
                rows = [
                    r
                    for r in rows
                    if (lo is None or r["depth_meters"] >= lo)
                    and (hi is None or r["depth_meters"] <= hi)
                ]
        return sorted(rows, key=lambda r: r["index_recorded_timestamp"])

    def query_count(self, request: QueryRequest) -> _Response:
        with self._lock:
            return _Response({"count": len(self._matching(request))})

    def query_download(self, request: QueryRequest) -> _Response:
        with self._lock:
            page = self._matching(request)[
                request.offset : request.offset + request.limit
            ]
            lines = ["\t".join(QUERY_SELECT_COLUMNS)]
            lines += [
                "\t".join(str(r.get(c, "")) for c in QUERY_SELECT_COLUMNS) for r in page
            ]
        return _Response(text="\n".join(lines) + "\n")

    # Edits

    def update_observation(self, uuid: str, data: dict) -> _Response:
        with self._lock:
            for row in self.rows.values():
                if row["observation_uuid"] == uuid:
                    row["concept"] = data.get("concept", row["concept"])
        return _Response({})

    def update_association(self, uuid: str, data: dict) -> _Response:
        with self._lock:
            row = self.rows.get(uuid)
            if row is None:
                return _Response(None, 404)
            row["to_concept"] = data.get("to_concept", row["to_concept"])
            row["link_value"] = data.get("link_value", row["link_value"])
        return _Response({})

    def delete_association(self, uuid: str) -> _Response:
        with self._lock:
            self.rows.pop(uuid, None)
        return _Response(None, 204)

    def delete_observation(self, uuid: str) -> _Response:
        with self._lock:
            for key in [
                k for k, r in self.rows.items() if r["observation_uuid"] == uuid
            ]:
                del self.rows[key]
        return _Response(None, 204)

    def get_observation(self, uuid: str) -> _Response:
        with self._lock:
            rows = [r for r in self.rows.values() if r["observation_uuid"] == uuid]
            if not rows:
                return _Response(None, 404)
            return _Response(
                {
                    "uuid": uuid,
                    "concept": rows[0]["concept"],
                    "associations": [
                        {
                            "uuid": r["association_uuid"],
                            "link_name": "bounding box",
                            "to_concept": r["to_concept"],
                            "link_value": r["link_value"],
                        }
                        for r in rows
                    ],
                }
            )

    def get_image_reference(self, uuid: str) -> _Response:
        return _Response(None, 404)


class DemoKnowledgeBase:
    def get_concepts(self) -> dict[str, str | None]:
        return dict.fromkeys(CONCEPTS)

    def get_concept_name(self, concept: str) -> str | None:
        lookup = {c.lower(): c for c in CONCEPTS}
        return lookup.get(concept.strip().lower())

    def get_parts(self) -> list[str]:
        return list(PARTS)

    def get_descendants(self, concept: str) -> list[str]:
        return [c for c in CONCEPTS if c.split()[0] == concept.split()[0]]

    def get_video_sequence_names(self) -> list[str]:
        return list(SEQUENCES)


class DemoVampireSquid:
    def get_video_sequence_by_name(self, name: str) -> _Response:
        return _Response(None, 404)


class DemoUsers:
    def get_all_users(self) -> _Response:
        return _Response([{"username": u} for u in USERS])


class DemoFrames:
    """Draws a deterministic midwater-looking frame for each demo image."""

    def __init__(self, annosaurus: DemoAnnosaurus) -> None:
        self._annosaurus = annosaurus

    def fetch_full_image(self, url, elapsed_time_millis=None, should_cancel=None):
        seed = zlib.crc32(url.encode())
        rng = np.random.default_rng(seed)
        y = np.linspace(0, 1, FRAME_H, dtype=np.float32)[:, None]
        base = np.empty((FRAME_H, FRAME_W, 3), np.float32)
        base[..., 0] = 38 + 30 * y  # BGR: deep blue water
        base[..., 1] = 22 + 18 * y
        base[..., 2] = 6 + 6 * y
        noise = rng.normal(0, 4, (FRAME_H // 4, FRAME_W // 4, 1)).astype(np.float32)
        base += cv2.resize(noise, (FRAME_W, FRAME_H))[..., None]
        frame = np.clip(base, 0, 255).astype(np.uint8)
        for _ in range(140):  # marine snow
            cv2.circle(
                frame,
                (int(rng.integers(FRAME_W)), int(rng.integers(FRAME_H))),
                int(rng.integers(1, 4)),
                (150, 160, 165),
                -1,
                cv2.LINE_AA,
            )
        with self._annosaurus._lock:
            rows = [r for r in self._annosaurus.rows.values() if r["image_url"] == url]
        for row in rows:
            box = json.loads(row["link_value"])
            hue = zlib.crc32(row["concept"].encode()) % 180
            color = cv2.cvtColor(np.uint8([[[hue, 120, 235]]]), cv2.COLOR_HSV2BGR)[0, 0]
            center = (box["x"] + box["width"] // 2, box["y"] + box["height"] // 2)
            axes = (max(box["width"] // 2 - 6, 4), max(box["height"] // 2 - 6, 4))
            glow = frame.copy()
            cv2.ellipse(glow, center, axes, 0, 0, 360, color.tolist(), -1, cv2.LINE_AA)
            frame = cv2.addWeighted(glow, 0.55, frame, 0.45, 0)
            cv2.ellipse(frame, center, axes, 0, 0, 360, (235, 240, 240), 2, cv2.LINE_AA)
        return cv2.GaussianBlur(frame, (3, 3), 0)


def demo_login():
    """Return a login function whose users all share one demo dataset."""
    annosaurus = DemoAnnosaurus()
    kb = DemoKnowledgeBase()
    frames = DemoFrames(annosaurus)

    def login(_raziel_url: str, username: str, _password: str) -> Services:
        return Services(
            annosaurus=annosaurus,
            vampire_squid=DemoVampireSquid(),
            users=DemoUsers(),
            knowledge_base=kb,
            roi=frames,
            operations=AnnotationOperations(
                AnnotationService(annosaurus, default_observer=username), kb
            ),
        )

    return login


__all__ = ["demo_login"]
