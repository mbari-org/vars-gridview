"""Embeddings for loaded boxes, and what the app does with them.

A box's vector comes from Qdrant when Qdrant's copy of the box matches
(same geometry); otherwise its crop is embedded by the model server, cut
exactly as Qdrant's were (the tight box, no padding). Vectors are cached by
box geometry, so moving a box naturally invalidates its vector.
"""

from __future__ import annotations

import logging
import threading
from collections import OrderedDict
from collections.abc import Callable, Sequence
from uuid import UUID

import numpy as np

from vars_gridview.server.registry import LocalizationRecord
from vars_gridview.services.classify import Classification, classify
from vars_gridview.services.vectors import (
    MODELS,
    EmbeddingClient,
    Hit,
    ModelFamily,
    VectorServiceError,
    VectorStore,
    get_path,
    normalize,
)

_log = logging.getLogger(__name__)

# Encoded tight crop of a record's box, or None if its frame is unavailable.
CropLoader = Callable[[LocalizationRecord], bytes | None]
CLASSIFY_PAYLOAD = ["observation.concept", "taxonomy"]
BOX_PAYLOAD = ["box.x", "box.y", "box.width", "box.height"]


def family(key: str) -> ModelFamily:
    try:
        return MODELS[key]
    except KeyError:
        raise VectorServiceError(f"Unknown model '{key}'") from None


def _geometry(record: LocalizationRecord) -> tuple[int, int, int, int]:
    a = record.association
    return (a.x, a.y, a.width, a.height)


def _same_box(payload: dict, geometry: tuple[int, int, int, int]) -> bool:
    stored = [get_path(payload, f"box.{k}") for k in ("x", "y", "width", "height")]
    if any(v is None for v in stored):
        return True  # Nothing to compare; trust the stored vector.
    return all(round(float(s)) == g for s, g in zip(stored, geometry, strict=True))


class VectorService:
    """Box embeddings from Qdrant or the model server, cached in memory."""

    def __init__(
        self,
        embedder: EmbeddingClient | None,
        store: VectorStore | None,
        cache_entries: int = 50_000,
    ) -> None:
        self.embedder = embedder
        self.store = store
        self._limit = cache_entries
        self._cache: dict[str, OrderedDict[tuple, np.ndarray]] = {}
        self._lock = threading.Lock()

    # Status

    def status(self) -> dict:
        out: dict = {"models": [], "embeddings": None, "qdrant": None}
        for m in MODELS.values():
            out["models"].append(
                {
                    "key": m.key,
                    "label": m.label,
                    "blurb": m.blurb,
                    "text": bool(m.text_model),
                }
            )
        if self.embedder is not None:
            try:
                health = self.embedder.health()
                out["embeddings"] = {
                    "url": self.embedder.base_url,
                    "ok": health.get("status") == "healthy",
                    "ready": health.get("ready", {}),
                }
            except VectorServiceError as exc:
                out["embeddings"] = {
                    "url": self.embedder.base_url,
                    "ok": False,
                    "error": str(exc),
                }
        if self.store is not None:
            try:
                info = self.store.info()
                out["qdrant"] = {
                    "url": self.store.base_url,
                    "collection": self.store.collection,
                    "ok": info.get("status") == "green",
                    "points": info.get("points_count"),
                    "vectors": sorted(
                        (info["config"]["params"]["vectors"] or {}).keys()
                    ),
                }
            except (VectorServiceError, KeyError) as exc:
                out["qdrant"] = {
                    "url": self.store.base_url,
                    "ok": False,
                    "error": str(exc),
                }
        return out

    def _need_store(self) -> VectorStore:
        if self.store is None:
            raise VectorServiceError("Qdrant is not configured on this server")
        return self.store

    def _need_embedder(self) -> EmbeddingClient:
        if self.embedder is None:
            raise VectorServiceError("The embedding server is not configured")
        return self.embedder

    # Vectors

    def _cached(self, model: str, key: tuple) -> np.ndarray | None:
        with self._lock:
            cache = self._cache.get(model)
            if cache is None or key not in cache:
                return None
            cache.move_to_end(key)
            return cache[key]

    def _remember(self, model: str, key: tuple, vector: np.ndarray) -> None:
        with self._lock:
            cache = self._cache.setdefault(model, OrderedDict())
            cache[key] = vector
            while len(cache) > self._limit:
                cache.popitem(last=False)

    def vectors(
        self, records: Sequence[LocalizationRecord], model: str, crop: CropLoader
    ) -> tuple[dict[UUID, np.ndarray], set[UUID]]:
        """Vectors by box UUID, and which boxes Qdrant has as they are now.

        *crop* cuts boxes Qdrant lacks from their frames (the frame loader
        belongs to the signed-in user). Boxes with no crop are left out.
        """
        m = family(model)
        found: dict[UUID, np.ndarray] = {}
        stored: set[UUID] = set()
        todo: list[LocalizationRecord] = []
        for record in records:
            key = (record.association.uuid, _geometry(record))
            vector = self._cached(model, key)
            if vector is not None:
                found[record.association.uuid] = vector
            else:
                todo.append(record)
        if todo and self.store is not None:
            try:
                hits = self.store.vectors(
                    [str(r.association.uuid) for r in todo], m.vector_name, BOX_PAYLOAD
                )
            except VectorServiceError as exc:
                _log.warning("Qdrant lookup failed, embedding instead: %s", exc)
                hits = {}
            rest = []
            for record in todo:
                hit = hits.get(str(record.association.uuid))
                if hit is not None and _same_box(hit[1], _geometry(record)):
                    found[record.association.uuid] = hit[0]
                    stored.add(record.association.uuid)
                    self._remember(
                        model, (record.association.uuid, _geometry(record)), hit[0]
                    )
                else:
                    rest.append(record)
            todo = rest
        if todo:
            embedder = self._need_embedder()
            crops = [(r, crop(r)) for r in todo]
            crops = [(r, c) for r, c in crops if c]
            if crops:
                vectors = embedder.embed_images(m.image_model, [c for _, c in crops])
                for (record, _), vector in zip(crops, vectors, strict=True):
                    found[record.association.uuid] = vector
                    self._remember(
                        model, (record.association.uuid, _geometry(record)), vector
                    )
        return found, stored

    def text_vector(self, text: str, model: str) -> np.ndarray:
        m = family(model)
        if not m.text_model:
            raise VectorServiceError(
                f"{m.label} can't search by text; pick another model"
            )
        return self._need_embedder().embed_texts(m.text_model, [text])[0]

    # Uses

    def similarity(
        self,
        records: Sequence[LocalizationRecord],
        anchors: Sequence[LocalizationRecord],
        model: str,
        crop: CropLoader,
        text: str | None = None,
    ) -> dict[UUID, float]:
        """Each box's cosine similarity to the closest anchor, or to *text*."""
        vectors, _ = self.vectors([*records, *anchors], model, crop)
        if text:
            anchor_matrix = self.text_vector(text, model)[None, :]
        else:
            anchor_vectors = [
                vectors[a.association.uuid]
                for a in anchors
                if a.association.uuid in vectors
            ]
            if not anchor_vectors:
                raise VectorServiceError("No embedding for the chosen boxes")
            anchor_matrix = np.stack(anchor_vectors)
        out = {}
        for record in records:
            vector = vectors.get(record.association.uuid)
            if vector is not None:
                out[record.association.uuid] = float((anchor_matrix @ vector).max())
        return out

    def query_vector(
        self,
        model: str,
        crop: CropLoader,
        text: str | None = None,
        anchors: Sequence[LocalizationRecord] = (),
    ) -> np.ndarray:
        """What to search for: a description, or the mean of example boxes."""
        if text:
            return self.text_vector(text, model)
        vectors, _ = self.vectors(anchors, model, crop)
        if not vectors:
            raise VectorServiceError("No embedding for the chosen boxes")
        return normalize(np.mean(np.stack(list(vectors.values())), axis=0))

    def search(
        self, query: np.ndarray, model: str, limit: int, query_filter: dict | None
    ) -> list[Hit]:
        return self._need_store().search(
            family(model).vector_name, query, limit, query_filter, payload=False
        )

    def classify(
        self,
        records: Sequence[LocalizationRecord],
        model: str,
        crop: CropLoader,
        k: int = 25,
        threshold: float = 0.6,
        is_concept: Callable[[str], bool] | None = None,
    ) -> dict[UUID, Classification]:
        """Label suggestions for each box from its nearest neighbors in VARS.

        A box Qdrant holds as-is is searched by its stored point (cheap);
        others by their freshly computed vector. The box itself and the
        rest of its observation never vote.
        """
        store = self._need_store()
        m = family(model)
        vectors, stored = self.vectors(records, model, crop)
        queries: list[np.ndarray | str] = []
        filters: list[dict] = []
        voting: list[LocalizationRecord] = []
        for record in records:
            uuid = record.association.uuid
            if uuid not in vectors:
                continue
            queries.append(str(uuid) if uuid in stored else vectors[uuid])
            filters.append(
                {
                    "must_not": [
                        {"has_id": [str(uuid)]},
                        {
                            "key": "observation.uuid",
                            "match": {
                                "value": str(record.association.observation.uuid)
                            },
                        },
                    ]
                }
            )
            voting.append(record)
        results = store.search_many(
            m.vector_name, queries, k, filters, CLASSIFY_PAYLOAD
        )
        return {
            record.association.uuid: classify(
                hits, record.association.concept, threshold, is_concept=is_concept
            )
            for record, hits in zip(voting, results, strict=True)
        }

    def near_duplicates(
        self,
        records: Sequence[LocalizationRecord],
        model: str,
        crop: CropLoader,
        threshold: float = 0.95,
        k: int = 10,
    ) -> list[tuple[UUID, str, float]]:
        """Pairs of boxes whose crops are nearly identical, anywhere in VARS.

        Each box is matched against its *k* nearest neighbors in Qdrant, and
        against the other boxes given (which Qdrant may not hold yet). Returns
        (box, other box's UUID, similarity) for each pair at or above
        *threshold*, each pair once.
        """
        store = self._need_store()
        m = family(model)
        vectors, stored = self.vectors(records, model, crop)
        present = [r for r in records if r.association.uuid in vectors]
        if not present:
            return []
        pairs: dict[frozenset[str], tuple[UUID, str, float]] = {}

        def keep(a: UUID, b: str, score: float) -> None:
            key = frozenset((str(a), b))
            if len(key) < 2 or score < threshold:
                return
            if key not in pairs or pairs[key][2] < score:
                pairs[key] = (a, b, score)

        queries = [
            str(r.association.uuid)
            if r.association.uuid in stored
            else vectors[r.association.uuid]
            for r in present
        ]
        filters = [
            {"must_not": [{"has_id": [str(r.association.uuid)]}]} for r in present
        ]
        results = store.search_many(m.vector_name, queries, k, filters, payload=False)
        for record, hits in zip(present, results, strict=True):
            for hit in hits:
                keep(record.association.uuid, str(hit.id), float(hit.score))
        # The given boxes against each other, for ones Qdrant lacks.
        matrix = np.stack([vectors[r.association.uuid] for r in present])
        sims = matrix @ matrix.T
        for i, j in zip(*np.nonzero(np.triu(sims >= threshold, 1)), strict=True):
            keep(
                present[i].association.uuid,
                str(present[j].association.uuid),
                float(sims[i, j]),
            )
        return list(pairs.values())

    def arrange(
        self, records: Sequence[LocalizationRecord], model: str, crop: CropLoader
    ) -> dict[UUID, dict]:
        """For each box: how atypical it is for its label, and its place in
        a similarity order that keeps look-alikes together.

        ``outlier`` is the cosine distance from the mean of the boxes with
        the same label (None when it is the only one); ``order`` follows the
        leaves of an average-linkage tree, so neighbors in the order look
        alike; ``cluster`` numbers the groups that tree splits into.
        """
        vectors, _ = self.vectors(records, model, crop)
        present = [r for r in records if r.association.uuid in vectors]
        if not present:
            return {}
        matrix = np.stack([vectors[r.association.uuid] for r in present])

        by_label: dict[str, list[int]] = {}
        for i, r in enumerate(present):
            by_label.setdefault(r.association.concept, []).append(i)
        outlier: dict[int, float | None] = {}
        for members in by_label.values():
            if len(members) < 2:
                outlier[members[0]] = None
                continue
            center = normalize(matrix[members].mean(axis=0))
            for i in members:
                outlier[i] = float(1.0 - matrix[i] @ center)

        order, cluster = _similarity_order(matrix)
        return {
            r.association.uuid: {
                "outlier": outlier[i],
                "order": int(order[i]),
                "cluster": int(cluster[i]),
            }
            for i, r in enumerate(present)
        }

    def project(
        self, records: Sequence[LocalizationRecord], model: str, crop: CropLoader
    ) -> dict[UUID, tuple[float, float]]:
        """2D layout of boxes by embedding (UMAP when available, else PCA)."""
        vectors, _ = self.vectors(records, model, crop)
        uuids = list(vectors)
        if len(uuids) < 3:
            return {u: (0.0, 0.0) for u in uuids}
        matrix = np.stack([vectors[u] for u in uuids])
        coords = _layout(matrix)
        # Scale into [0, 1] for the client.
        lo, hi = coords.min(axis=0), coords.max(axis=0)
        coords = (coords - lo) / np.maximum(hi - lo, 1e-9)
        return {
            u: (float(x), float(y)) for u, (x, y) in zip(uuids, coords, strict=True)
        }


def _layout(matrix: np.ndarray) -> np.ndarray:
    try:
        import umap  # Heavy; only loaded for the map.

        neighbors = max(2, min(15, len(matrix) - 1))
        reducer = umap.UMAP(
            n_neighbors=neighbors, metric="cosine", compatibility_layout=True
        )
        return reducer.fit_transform(matrix)
    except ImportError:
        centered = matrix - matrix.mean(axis=0)
        _, _, vt = np.linalg.svd(centered, full_matrices=False)
        return centered @ vt[:2].T


# Average-linkage clustering needs n^2 memory; beyond this, order by the
# leaves of a tree over a sample and place the rest by nearest sample.
MAX_TREE = 4000
CLUSTER_DISTANCE = 0.35


def _similarity_order(matrix: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(position of each row in a look-alikes-together order, cluster id)."""
    from scipy.cluster.hierarchy import fcluster, leaves_list, linkage

    n = len(matrix)
    if n < 3:
        return np.arange(n), np.zeros(n, int)
    sample = np.arange(n)
    if n > MAX_TREE:
        sample = np.random.default_rng(0).choice(n, MAX_TREE, replace=False)
    tree = linkage(matrix[sample], method="average", metric="cosine")
    leaves = leaves_list(tree)
    rank_of_sample = np.empty(len(sample), int)
    rank_of_sample[leaves] = np.arange(len(sample))
    groups = fcluster(tree, CLUSTER_DISTANCE, criterion="distance")
    if n == len(sample):
        return rank_of_sample, groups
    # Everything else goes beside its nearest sampled box.
    nearest = np.argmax(matrix @ matrix[sample].T, axis=1)
    keys = rank_of_sample[nearest] + 0.5 * (~np.isin(np.arange(n), sample))
    order = np.empty(n, int)
    order[np.argsort(keys, kind="stable")] = np.arange(n)
    return order, groups[nearest]


def warm_up() -> None:
    """Compile UMAP once in the background; its first run takes ~20 s."""

    def run() -> None:
        try:
            _layout(np.random.default_rng(0).normal(size=(64, 16)).astype(np.float32))
        except Exception:  # noqa: BLE001
            _log.debug("UMAP warm-up failed", exc_info=True)

    threading.Thread(target=run, name="umap-warm-up", daemon=True).start()


def payload_filter(constraints) -> dict | None:
    """Qdrant filter for the query constraints that map onto its payload.

    The rest still apply afterwards, in the VARS query.
    """
    must: list[dict] = []
    for c in constraints:
        values = [c.equals] if c.equals is not None else list(c.in_ or [])
        key = {
            "concept": "observation.concept",
            "video_sequence_name": "media.video_sequence_name",
            "observer": "observation.observer",
            "observation_group": "observation.group",
            "imaged_moment_uuid": "imaged_moment.uuid",
            "observation_uuid": "observation.uuid",
        }.get(c.column)
        if key and values:
            must.append({"key": key, "match": {"any": values}})
        elif c.column == "depth_meters" and (
            c.min is not None or c.max is not None or c.minmax
        ):
            lo = c.minmax[0] if c.minmax else c.min
            hi = c.minmax[1] if c.minmax else c.max
            rng = {k: v for k, v in (("gte", lo), ("lte", hi)) if v is not None}
            must.append({"key": "ancillary.depth", "range": rng})
    return {"must": must} if must else None


__all__ = ["CropLoader", "VectorService", "family", "payload_filter", "warm_up"]
