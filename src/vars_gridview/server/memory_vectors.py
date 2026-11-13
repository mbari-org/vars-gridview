"""In-memory stand-ins for the embedding server and Qdrant.

Used by the demo server and the tests. Image "embeddings" are simple color
and shape features, enough to make similar crops land near each other; text
embeddings are the mean of boxes whose concept a description names. The
store supports the Qdrant filters the app uses.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Sequence
from typing import Any

import cv2
import numpy as np

from vars_gridview.services.vectors import (
    MODELS,
    Hit,
    VectorServiceError,
    get_path,
    normalize,
)

DIM = 64
# A fixed random projection of a crop's layout into the spare dimensions.
_LAYOUT = np.random.default_rng(0).normal(size=(DIM, 256)).astype(np.float32)
LAYOUT_WEIGHT = 5.0


def image_features(data: bytes) -> np.ndarray:
    """A small descriptor of a crop: hue/saturation histogram, brightness, shape."""
    image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise VectorServiceError("Not an image")
    h, w = image.shape[:2]
    hsv = cv2.cvtColor(cv2.resize(image, (32, 32)), cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [12, 4], [0, 180, 0, 256]).ravel()
    extra = [
        hsv[..., 2].mean() / 255,
        np.log(max(w, 1) / max(h, 1)),
        np.log1p(w * h) / 15,
    ]
    vector = np.zeros(DIM, np.float32)
    vector[: hist.size] = hist / max(hist.sum(), 1)
    vector[hist.size : hist.size + 3] = extra
    # Where light and dark fall, so only copies of one picture match closely,
    # as with a real model.
    gray = cv2.resize(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), (16, 16)).astype(
        np.float32
    )
    layout = _LAYOUT @ (gray - gray.mean()).ravel()
    norm = np.linalg.norm(layout)
    if norm > 0:
        rest = vector[hist.size + 3 :]
        rest[:] = layout[: rest.size] / norm * LAYOUT_WEIGHT * np.linalg.norm(vector)
    return normalize(vector)


class MemoryEmbedder:
    """Same interface as EmbeddingClient."""

    base_url = "memory://embeddings"

    def __init__(self, store: MemoryStore | None = None) -> None:
        self.store = store

    def health(self) -> dict:
        return {
            "status": "healthy",
            "ready": {m.image_model: True for m in MODELS.values()},
        }

    def models(self) -> dict:
        return {m.image_model: {"input_type": "image"} for m in MODELS.values()}

    def embed_images(self, model: str, images: Sequence[bytes]) -> np.ndarray:
        return np.stack([image_features(i) for i in images])

    def embed_texts(self, model: str, texts: Sequence[str]) -> np.ndarray:
        out = []
        for text in texts:
            words = text.lower()
            matches = (
                [
                    v
                    for v, payload in self.store.points.values()
                    if str(get_path(payload, "observation.concept")).lower() in words
                    or any(
                        str(t).lower() in words
                        for t in (get_path(payload, "taxonomy") or {}).values()
                    )
                ]
                if self.store
                else []
            )
            if matches:
                out.append(normalize(np.mean(matches, axis=0)))
            else:
                seed = abs(hash(words)) % (2**32)
                out.append(normalize(np.random.default_rng(seed).normal(size=DIM)))
        return np.stack(out)


def _matches(payload: dict, condition: dict, point_id: str) -> bool:
    if "has_id" in condition:
        return point_id in {str(i) for i in condition["has_id"]}
    value = get_path(payload, condition["key"])
    if "match" in condition:
        match = condition["match"]
        if "value" in match:
            return str(value) == str(match["value"])
        return str(value) in {str(v) for v in match.get("any", [])}
    if "range" in condition and value is not None:
        r = condition["range"]
        return all(
            (
                ("gte" not in r or value >= r["gte"]),
                ("lte" not in r or value <= r["lte"]),
            )
        )
    return False


def _passes(payload: dict, flt: dict | None, point_id: str) -> bool:
    if not flt:
        return True
    must = all(_matches(payload, c, point_id) for c in flt.get("must", []))
    must_not = not any(_matches(payload, c, point_id) for c in flt.get("must_not", []))
    return must and must_not


def _pick(payload: dict, fields: Sequence[str] | bool) -> dict:
    if fields is True:
        return payload
    if not fields:
        return {}
    out: dict[str, Any] = {}
    for field in fields:
        value = get_path(payload, field)
        if value is None:
            continue
        node = out
        parts = field.split(".")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = value
    return out


class MemoryStore:
    """Same interface as VectorStore; one vector per point, used for every model.

    *build* fills the store on first use (the demo renders crops lazily).
    """

    base_url = "memory://qdrant"
    collection = "memory"

    def __init__(self, build: Callable[[MemoryStore], None] | None = None) -> None:
        self.points: dict[str, tuple[np.ndarray, dict]] = {}
        self._build = build
        self._lock = threading.Lock()

    def add(self, point_id: str, vector: np.ndarray, payload: dict) -> None:
        self.points[str(point_id)] = (normalize(vector), payload)

    def _ready(self) -> None:
        with self._lock:
            if self._build is not None:
                build, self._build = self._build, None
                build(self)

    def info(self) -> dict:
        self._ready()
        return {
            "status": "green",
            "points_count": len(self.points),
            "config": {
                "params": {"vectors": {m.vector_name: {} for m in MODELS.values()}}
            },
        }

    def vectors(self, ids, vector_name, payload=()):
        self._ready()
        return {
            i: (self.points[i][0], _pick(self.points[i][1], list(payload)))
            for i in map(str, ids)
            if i in self.points
        }

    def search(self, vector_name, query, limit, query_filter=None, payload=True):
        return self.search_many(vector_name, [query], limit, query_filter, payload)[0]

    def search_many(self, vector_name, queries, limit, query_filter=None, payload=True):
        self._ready()
        filters = (
            list(query_filter)
            if isinstance(query_filter, (list, tuple))
            else [query_filter] * len(queries)
        )
        out = []
        for query, flt in zip(queries, filters, strict=True):
            vector = (
                self.points[query][0] if isinstance(query, str) else normalize(query)
            )
            scored = [
                (float(v @ vector), pid, p)
                for pid, (v, p) in self.points.items()
                if _passes(p, flt, pid)
            ]
            scored.sort(key=lambda t: -t[0])
            out.append([Hit(pid, s, _pick(p, payload)) for s, pid, p in scored[:limit]])
        return out


__all__ = ["MemoryEmbedder", "MemoryStore", "image_features"]
