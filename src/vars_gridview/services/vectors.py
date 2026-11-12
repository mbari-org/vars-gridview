"""Clients for the embedding model server and the Qdrant vector store.

The Qdrant collection holds one point per VARS bounding box, keyed by the
box's association UUID, with a named vector per image model and a nested
payload (``observation.concept``, ``taxonomy.genus``, ``box.x``, ...).
The embedding server turns image crops or text into vectors in the same
spaces, so boxes Qdrant lacks (new, moved) and text queries can be matched
against it.

Vectors are returned as float32 numpy arrays, L2-normalized: the server
returns raw encoder outputs and Qdrant compares by cosine.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Any

import httpx
import numpy as np

TAXONOMY_RANKS = ("kingdom", "phylum", "class", "order", "family", "genus", "species")


@dataclass(frozen=True)
class ModelFamily:
    """One model, as Qdrant names its vector and the server names its encoders."""

    key: str
    label: str
    image_model: str
    vector_name: str
    text_model: str | None = None
    blurb: str = ""


# Models with vectors in Qdrant; keys are what the web app sends.
MODELS: dict[str, ModelFamily] = {
    m.key: m
    for m in (
        ModelFamily(
            "dinov3",
            "DINOv3",
            "dinov3",
            "dinov3",
            None,
            "Visual likeness: shape, texture, pose. Best for finding look-alikes.",
        ),
        ModelFamily(
            "bioclip2",
            "BioCLIP 2",
            "bioclip2-image",
            "bioclip2-image",
            "bioclip2-text",
            "Trained on the tree of life. Best for taxonomy; text search by taxon names.",
        ),
        ModelFamily(
            "siglip2",
            "SigLIP 2",
            "siglip2-image",
            "siglip2-image",
            "siglip2-text",
            "General vision-language. Best for describing what you want in words.",
        ),
    )
}


class VectorServiceError(RuntimeError):
    """The embedding server or Qdrant failed or is not configured."""


def normalize(vectors: np.ndarray) -> np.ndarray:
    vectors = np.asarray(vectors, dtype=np.float32)
    norms = np.linalg.norm(vectors, axis=-1, keepdims=True)
    return vectors / np.maximum(norms, 1e-12)


def _chunks(items: Sequence, size: int) -> Iterable[Sequence]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


class EmbeddingClient:
    """The multi-model embedding server (``/embed/image/{model}`` etc.)."""

    def __init__(
        self, base_url: str, timeout: float = 60.0, batch_size: int = 64
    ) -> None:
        if not base_url:
            raise VectorServiceError("No embedding server is configured")
        self.base_url = base_url.rstrip("/")
        self._batch = batch_size
        self._http = httpx.Client(base_url=self.base_url, timeout=timeout)

    def _call(self, method: str, path: str, **kwargs) -> Any:
        try:
            response = self._http.request(method, path, **kwargs)
            response.raise_for_status()
            return response.json()
        except httpx.HTTPError as exc:
            raise VectorServiceError(f"Embedding server: {exc}") from exc

    def health(self) -> dict:
        return self._call("GET", "/health")

    def models(self) -> dict:
        return self._call("GET", "/models").get("models", {})

    def embed_images(self, model: str, images: Sequence[bytes]) -> np.ndarray:
        """Embed encoded images (PNG/JPEG bytes), in order."""
        out = []
        for batch in _chunks(list(images), self._batch):
            files = [
                ("files", (f"roi_{i}.png", data, "application/octet-stream"))
                for i, data in enumerate(batch)
            ]
            body = self._call("POST", f"/embed/image/{model}", files=files)
            out.extend(body["embeddings"])
        return normalize(np.array(out)) if out else np.zeros((0, 0), np.float32)

    def embed_texts(self, model: str, texts: Sequence[str]) -> np.ndarray:
        body = self._call("POST", f"/embed/text/{model}", json={"texts": list(texts)})
        return normalize(np.array(body["embeddings"]))


@dataclass
class Hit:
    """One point found by a search."""

    id: str
    score: float
    payload: dict = field(default_factory=dict)


class VectorStore:
    """The Qdrant collection of box embeddings (REST API, Qdrant >= 1.10)."""

    def __init__(
        self,
        base_url: str,
        collection: str,
        api_key: str | None = None,
        timeout: float = 60.0,
    ) -> None:
        if not base_url:
            raise VectorServiceError("No Qdrant server is configured")
        self.base_url = base_url.rstrip("/")
        self.collection = collection
        headers = {"api-key": api_key} if api_key else {}
        self._http = httpx.Client(
            base_url=self.base_url, timeout=timeout, headers=headers
        )

    def _call(self, method: str, path: str, **kwargs) -> Any:
        try:
            response = self._http.request(method, path, **kwargs)
            response.raise_for_status()
            return response.json()["result"]
        except httpx.HTTPError as exc:
            raise VectorServiceError(f"Qdrant: {exc}") from exc

    @property
    def _base(self) -> str:
        return f"/collections/{self.collection}"

    def info(self) -> dict:
        return self._call("GET", self._base)

    def vectors(
        self, ids: Sequence[str], vector_name: str, payload: Sequence[str] = ()
    ) -> dict[str, tuple[np.ndarray, dict]]:
        """Stored vector (normalized) and chosen payload fields, by point id."""
        found: dict[str, tuple[np.ndarray, dict]] = {}
        for batch in _chunks(list(ids), 500):
            points = self._call(
                "POST",
                f"{self._base}/points",
                json={
                    "ids": list(batch),
                    "with_vector": [vector_name],
                    "with_payload": list(payload) or False,
                },
            )
            for point in points:
                vector = (point.get("vector") or {}).get(vector_name)
                if vector:
                    found[str(point["id"])] = (
                        normalize(np.array(vector)),
                        point.get("payload") or {},
                    )
        return found

    def search(
        self,
        vector_name: str,
        query: np.ndarray | str,
        limit: int,
        query_filter: dict | None = None,
        payload: Sequence[str] | bool = True,
    ) -> list[Hit]:
        """Nearest points to a vector, or to a stored point (pass its id)."""
        return self.search_many(vector_name, [query], limit, query_filter, payload)[0]

    def search_many(
        self,
        vector_name: str,
        queries: Sequence[np.ndarray | str],
        limit: int,
        query_filter: dict | Sequence[dict | None] | None = None,
        payload: Sequence[str] | bool = True,
    ) -> list[list[Hit]]:
        """Many searches in few requests; one filter, or one per query."""
        filters = (
            list(query_filter)
            if isinstance(query_filter, (list, tuple))
            else [query_filter] * len(queries)
        )
        with_payload = list(payload) if not isinstance(payload, bool) else payload
        results: list[list[Hit]] = []
        for start in range(0, len(queries), 64):
            searches = []
            for query, flt in zip(
                queries[start : start + 64], filters[start : start + 64], strict=True
            ):
                search = {
                    "query": query
                    if isinstance(query, str)
                    else [float(v) for v in query],
                    "using": vector_name,
                    "limit": limit,
                    "with_payload": with_payload,
                }
                if flt:
                    search["filter"] = flt
                searches.append(search)
            body = self._call(
                "POST", f"{self._base}/points/query/batch", json={"searches": searches}
            )
            for response in body:
                results.append(
                    [
                        Hit(str(p["id"]), float(p["score"]), p.get("payload") or {})
                        for p in response.get("points", [])
                    ]
                )
        return results


def get_path(payload: dict, dotted: str) -> Any:
    """``payload["a"]["b"]`` for ``"a.b"``; None when any part is missing."""
    value: Any = payload
    for part in dotted.split("."):
        if not isinstance(value, dict):
            return None
        value = value.get(part)
    return value


__all__ = [
    "MODELS",
    "TAXONOMY_RANKS",
    "EmbeddingClient",
    "Hit",
    "ModelFamily",
    "VectorServiceError",
    "VectorStore",
    "get_path",
    "normalize",
]
