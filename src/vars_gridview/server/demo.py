"""Self-contained demo backend: ``vars-gridview-server --demo``.

Stands in for every M3 service with in-memory data and synthetic frames,
so the web app can be developed and shown without VARS access. Any
username and password sign in. Edits persist until the server stops.
"""

from __future__ import annotations

import json
import os
import random
import time
import zlib
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid5

import cv2
import numpy as np

from vars_gridview.server.memory import InMemoryAnnosaurus, MemoryResponse
from vars_gridview.server.memory_vectors import (
    MemoryEmbedder,
    MemoryStore,
    image_features,
)
from vars_gridview.server.session import Services
from vars_gridview.server.vectors import VectorService
from vars_gridview.services.annotation_operations import AnnotationOperations
from vars_gridview.services.annotation_service import AnnotationService
from vars_gridview.services.population import MANY, POPULATION_LINK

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
# Taxonomy for the demo concepts, as Qdrant's payload would have it.
_CNIDARIA = {"kingdom": "Animalia", "phylum": "Cnidaria", "class": "Hydrozoa"}
_SIPHS = {**_CNIDARIA, "order": "Siphonophorae"}
_CEPHS = {"kingdom": "Animalia", "phylum": "Mollusca", "class": "Cephalopoda"}
TAXONOMY = {
    "Aegina citrea": {
        **_CNIDARIA,
        "order": "Narcomedusae",
        "family": "Aeginidae",
        "genus": "Aegina",
        "species": "Aegina citrea",
    },
    "Solmissus": {
        **_CNIDARIA,
        "order": "Narcomedusae",
        "family": "Cuninidae",
        "genus": "Solmissus",
    },
    "Nanomia bijuga": {
        **_SIPHS,
        "family": "Agalmatidae",
        "genus": "Nanomia",
        "species": "Nanomia bijuga",
    },
    "Apolemia": {**_SIPHS, "family": "Apolemiidae", "genus": "Apolemia"},
    "Physonectae": {**_SIPHS},
    "Chiroteuthis calyx": {
        **_CEPHS,
        "order": "Oegopsida",
        "family": "Chiroteuthidae",
        "genus": "Chiroteuthis",
        "species": "Chiroteuthis calyx",
    },
    "Vampyroteuthis infernalis": {
        **_CEPHS,
        "order": "Vampyromorphida",
        "family": "Vampyroteuthidae",
        "genus": "Vampyroteuthis",
        "species": "Vampyroteuthis infernalis",
    },
    "Bathochordaeus stygius": {
        "kingdom": "Animalia",
        "phylum": "Chordata",
        "class": "Appendicularia",
        "family": "Oikopleuridae",
        "genus": "Bathochordaeus",
        "species": "Bathochordaeus stygius",
    },
    "Beroe": {
        "kingdom": "Animalia",
        "phylum": "Ctenophora",
        "class": "Nuda",
        "order": "Beroida",
        "family": "Beroidae",
        "genus": "Beroe",
    },
    "Poeobius meseres": {
        "kingdom": "Animalia",
        "phylum": "Annelida",
        "class": "Polychaeta",
        "family": "Flabelligeridae",
        "genus": "Poeobius",
        "species": "Poeobius meseres",
    },
    "Tomopteris": {
        "kingdom": "Animalia",
        "phylum": "Annelida",
        "class": "Polychaeta",
        "family": "Tomopteridae",
        "genus": "Tomopteris",
    },
    "Sergestes similis": {
        "kingdom": "Animalia",
        "phylum": "Arthropoda",
        "class": "Malacostraca",
        "order": "Decapoda",
        "family": "Sergestidae",
        "genus": "Sergestes",
        "species": "Sergestes similis",
    },
}
PARTS = ["self", "tentacle", "bell", "house", "fin"]
USERS = ["brian", "kakani", "kevin", "lonny", "nancy", "susan"]
SEQUENCES = ["Doc Ricketts 1544", "Doc Ricketts 1601", "Ventana 4410"]
FRAME_W, FRAME_H = 1920, 1080


def _id(*parts: object) -> str:
    return str(uuid5(_NS, "/".join(map(str, parts))))


class DemoAnnosaurus(InMemoryAnnosaurus):
    """A generated set of boxes held in memory."""

    def __init__(self, frames: int = 260, seed: int = 7, latency_ms: int = 0) -> None:
        self._latency = latency_ms / 1000
        rng = random.Random(seed)
        super().__init__()
        start = datetime(2024, 5, 14, 17, 0, tzinfo=UTC)
        seeded: list[dict] = []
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
                seeded.append(
                    {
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
                )
        for row in seeded:
            self.add_row(row)
        self._break_some()
        self._decorate()
        self._copy_some(seeded, rng)
        self._crowd_some(seeded)

    def _crowd_some(self, rows: list[dict]) -> None:
        """A few boxes drawn around a group: counted, or just "a bunch"."""
        for n, row in enumerate(rows[7:120:23]):
            self.add_row(
                {
                    **row,
                    "association_uuid": _id("crowd", n),
                    "link_name": POPULATION_LINK,
                    "to_concept": "self",
                    "link_value": MANY if n % 2 == 0 else str(5 + n),
                }
            )

    def _copy_some(self, rows: list[dict], rng: random.Random) -> None:
        """Duplicates real archives have: boxes drawn twice on one frame
        (one pair disagreeing on the label), and stills uploaded twice."""
        for n, row in enumerate(rows[20:200:30]):
            box = json.loads(row["link_value"])
            box = {**box, "x": box["x"] + 4, "y": box["y"] + 3}
            box.pop("verifier", None)
            self.add_row(
                {
                    **row,
                    "observation_uuid": _id("twice-obs", n),
                    "association_uuid": _id("twice", n),
                    "observer": rng.choice(USERS),
                    "concept": "Physonectae" if n == 0 else row["concept"],
                    "link_value": json.dumps(box),
                }
            )
        by_image: dict[str, list[dict]] = {}
        for row in rows:
            by_image.setdefault(row["image_url"], []).append(row)
        for n, url in enumerate(list(by_image)[40:46:2]):
            moment, image_ref = _id("again-moment", n), _id("again-image", n)
            for b, row in enumerate(by_image[url]):
                box = {
                    **json.loads(row["link_value"]),
                    "image_reference_uuid": image_ref,
                }
                box.pop("verifier", None)
                when = datetime.fromisoformat(row["index_recorded_timestamp"])
                self.add_row(
                    {
                        **row,
                        "imaged_moment_uuid": moment,
                        "image_reference_uuid": image_ref,
                        "observation_uuid": _id("again-obs", n, b),
                        "association_uuid": _id("again", n, b),
                        "index_recorded_timestamp": (
                            when + timedelta(days=30)
                        ).isoformat(),
                        # The same picture under another address.
                        "image_url": f"{url}?copy",
                        "link_value": json.dumps(box),
                    }
                )

    def _decorate(self) -> None:
        """Associations real dives carry (surveyed), on some demo observations."""
        extras = [
            ("comment", "self", "red gut"),
            ("surface-color", "self", "transparent"),
            ("upon", "marine snow", "nil"),
            ("swimming", "nil", "nil"),
            ("life-stage", "self", "juvenile"),
            ("eating", "Euphausiacea", "nil"),
            ("sample-reference", "self", "D1544-SS3"),
            ("identity-certainty", "self", "maybe"),
            ("perspective", "self", "close-up"),
        ]
        observations = list(self.observations)
        for i, (link, to, value) in enumerate(extras * 4):
            observation = observations[(i * 13 + 5) % len(observations)]
            self.associations[_id("extra", i)] = {
                "observation_uuid": observation,
                "link_name": link,
                "to_concept": to,
                "link_value": value,
                "mime_type": "text/plain",
            }
        # A few animals seen on several frames already numbered.
        by_concept: dict[tuple[str, str], list[str]] = {}
        for key, o in self.observations.items():
            sequence = self.moments[o["imaged_moment_uuid"]].get("video_sequence_name")
            by_concept.setdefault((sequence, o["concept"]), []).append(key)
        for number, (_, keys) in enumerate(sorted(by_concept.items())[:6], start=1):
            for key in keys[:3]:
                self.associations[_id("ident", key)] = {
                    "observation_uuid": key,
                    "link_name": "identity-reference",
                    "to_concept": "self",
                    "link_value": str(number),
                    "mime_type": "text/plain",
                }

    def _break_some(self) -> None:
        """Damage a few boxes the way real data goes wrong, to show skips."""
        boxes = list(self.associations.values())
        faults = [
            lambda b: {**b, "x": -abs(b["width"]) // 4},  # hangs off the left edge
            lambda b: {**b, "y": b["y"] + 0.5, "width": b["width"] + 0.25},  # floats
            lambda b: {**b, "x": -abs(b["width"]) // 3, "height": b["height"] + 0.5},
        ]
        for i, fault in enumerate(faults):
            box = boxes[11 + 23 * i]
            box["link_value"] = json.dumps(fault(json.loads(box["link_value"])))
        boxes[90]["link_value"] = '{"x": 120, "y": 40, "width": 88'  # truncated JSON
        boxes[140]["link_value"] = json.dumps({"x": 10, "y": 10})  # no size
        # A frame whose image was never uploaded.
        moment = next(iter(list(self.moments)[37:38]))
        self.moments[moment]["image_url"] = ""

    # Optional delay per request, to see the app over a real network.

    def _before_write(self, kind: str, uuid: str, data=None) -> MemoryResponse | None:
        time.sleep(self._latency)
        return None

    def get_observation(self, uuid: str) -> MemoryResponse:
        time.sleep(self._latency)
        return super().get_observation(uuid)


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
    def get_video_sequence_by_name(self, name: str) -> MemoryResponse:
        return MemoryResponse(None, 404)


class DemoUsers:
    def get_all_users(self) -> MemoryResponse:
        return MemoryResponse([{"username": u} for u in USERS])


class DemoFrames:
    """Draws a deterministic midwater-looking frame for each demo image."""

    def __init__(self, annosaurus: DemoAnnosaurus) -> None:
        self._annosaurus = annosaurus

    def fetch_crop(self, url, left, top, right, bottom, elapsed_time_millis=None):
        """Skimmer: a crop of the drawn frame."""
        return self.fetch_full_image(url, elapsed_time_millis)[top:bottom, left:right]

    def fetch_full_image(self, url, elapsed_time_millis=None, should_cancel=None):
        url = url.split("?")[0]  # A copy draws the same picture.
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
            rows = [r for r in self._annosaurus._rows() if r["image_url"] == url]
        for row in rows:
            # Seeded broken boxes are drawn where they can be, never crash.
            try:
                raw = json.loads(row["link_value"])
                box = {k: round(float(raw[k])) for k in ("x", "y", "width", "height")}
            except (ValueError, KeyError, TypeError):
                continue
            hue = zlib.crc32(row["concept"].encode()) % 180
            color = cv2.cvtColor(np.uint8([[[hue, 120, 235]]]), cv2.COLOR_HSV2BGR)[0, 0]
            center = (box["x"] + box["width"] // 2, box["y"] + box["height"] // 2)
            axes = (max(box["width"] // 2 - 6, 4), max(box["height"] // 2 - 6, 4))
            # Each animal its own shape and markings, so no two look the same.
            marks = random.Random(zlib.crc32(row["observation_uuid"].encode()))
            angle = marks.uniform(-25, 25)
            glow = frame.copy()
            cv2.ellipse(
                glow, center, axes, angle, 0, 360, color.tolist(), -1, cv2.LINE_AA
            )
            for _ in range(marks.randint(3, 7)):
                spot = (
                    center[0] + int(marks.uniform(-0.6, 0.6) * axes[0]),
                    center[1] + int(marks.uniform(-0.6, 0.6) * axes[1]),
                )
                radius = max(int(marks.uniform(0.08, 0.3) * min(axes)), 2)
                shade = int(marks.uniform(40, 255))
                cv2.circle(
                    glow,
                    spot,
                    radius,
                    (shade, 255 - shade, shade // 2),
                    -1,
                    cv2.LINE_AA,
                )
            frame = cv2.addWeighted(glow, 0.55, frame, 0.45, 0)
            cv2.ellipse(
                frame, center, axes, angle, 0, 360, (235, 240, 240), 2, cv2.LINE_AA
            )
        return cv2.GaussianBlur(frame, (3, 3), 0)


def _index_demo_boxes(
    annosaurus: DemoAnnosaurus, frames: DemoFrames, store: MemoryStore
) -> None:
    """Embed every demo box from its crop, the way Qdrant holds VARS boxes."""
    with annosaurus._lock:
        rows = list(annosaurus._rows())
    by_url: dict[str, list[dict]] = {}
    for row in rows:
        by_url.setdefault(row["image_url"], []).append(row)
    for url, on_frame in by_url.items():
        if not url:
            continue
        frame = frames.fetch_full_image(url)
        for row in on_frame:
            try:
                box = json.loads(row["link_value"])
                x, y, w, h = (
                    round(float(box[k])) for k in ("x", "y", "width", "height")
                )
            except (ValueError, KeyError, TypeError):
                continue
            crop = frame[max(y, 0) : y + h, max(x, 0) : x + w]
            if not crop.size:
                continue
            ok, png = cv2.imencode(".png", crop)
            if not ok:
                continue
            store.add(
                row["association_uuid"],
                image_features(png.tobytes()),
                {
                    "observation": {
                        "uuid": row["observation_uuid"],
                        "concept": row["concept"],
                        "observer": row["observer"],
                    },
                    "taxonomy": TAXONOMY.get(row["concept"], {}),
                    "box": {"x": x, "y": y, "width": w, "height": h},
                    "media": {"video_sequence_name": row["video_sequence_name"]},
                    "ancillary": {"depth": row["depth_meters"]},
                },
            )


def demo_vectors(login) -> VectorService:
    """Embeddings and a vector store for the demo boxes (built on first use)."""
    annosaurus, frames = login.annosaurus, login.frames
    store = MemoryStore(lambda s: _index_demo_boxes(annosaurus, frames, s))
    return VectorService(MemoryEmbedder(store), store)


def demo_login():
    """Return a login function whose users all share one demo dataset."""
    # GRIDVIEW_DEMO_LATENCY_MS simulates a slow VARS per request.
    annosaurus = DemoAnnosaurus(
        latency_ms=int(os.environ.get("GRIDVIEW_DEMO_LATENCY_MS", "0"))
    )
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

    login.annosaurus = annosaurus
    login.frames = frames
    return login


__all__ = ["demo_login", "demo_vectors"]
