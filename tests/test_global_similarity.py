"""Find similar on a multi-page query ranks every page, not just the one on
screen: the whole result is ranked and paged in that order."""

from __future__ import annotations

import itertools
import json
import uuid

import numpy as np
import pytest
from PyQt6 import QtWidgets
from PyQt6.QtCore import QThreadPool
from test_long_query_lists import _FakeAnnosaurus, _rows

from vars_gridview.controllers.query_controller import QueryController
from vars_gridview.lib.m3 import split_query
from vars_gridview.lib.m3.query import QueryConstraint, QueryRequest
from vars_gridview.ui.coordinators.global_similarity_coordinator import (
    GlobalSimilarityCoordinator,
    rank_rows,
)


class _Server(_FakeAnnosaurus):
    """The fake server, with a box and a label per row."""

    def __init__(self, uuids: list[str], labels: list[str] | None = None) -> None:
        super().__init__(uuids)
        for row in self.rows:
            n = int(row["image_reference_uuid"].split("-")[1])
            row["concept"] = labels[n] if labels else "Pyrosoma"
            row["link_value"] = json.dumps({"x": n, "y": 0, "width": 10, "height": 10})


class _Store:
    """Stored vectors by association UUID (2-D, so similarity is easy to set)."""

    def __init__(self, vectors: dict[str, np.ndarray]) -> None:
        self.vectors = vectors
        self.asked = 0

    def fetch(self, boxes, vector_name):
        boxes = list(boxes)
        self.asked += len(boxes)
        found = {
            b.association_uuid: self.vectors[str(b.association_uuid)]
            for b in boxes
            if str(b.association_uuid) in self.vectors
        }
        return found, 0

    def rank(self, boxes, query, vector_name):
        """What the vector database's server-side query returns: cosine scores."""
        boxes = list(boxes)
        self.asked += len(boxes)
        self.rank_calls = getattr(self, "rank_calls", 0) + 1
        q = np.asarray(query, float) / np.linalg.norm(query)
        return {
            b.association_uuid: float(
                self.vectors[str(b.association_uuid)]
                @ q
                / np.linalg.norm(self.vectors[str(b.association_uuid)])
            )
            for b in boxes
            if str(b.association_uuid) in self.vectors
        }, 0


_APP = None


@pytest.fixture
def inline(monkeypatch):
    global _APP  # kept alive: the busy cursor needs a QApplication
    _APP = QtWidgets.QApplication.instance() or QtWidgets.QApplication([])

    class _Inline:
        def start(self, worker) -> None:
            worker.run()

    pool = _Inline()
    monkeypatch.setattr(QThreadPool, "globalInstance", lambda: pool)


def _controller(server, where, limit):
    ctrl = QueryController()
    ctrl.set_annosaurus_client(server)
    pages: list = []
    ctrl.results_ready.connect(lambda *payload: pages.append(payload))
    ctrl.query_failed.connect(pytest.fail)
    ctrl.execute(where, limit=limit)
    return ctrl, pages


def _all_keys(server) -> list[tuple[str, str]]:
    return [
        (r["association_uuid"], r["image_reference_uuid"])
        for r in sorted(
            server.rows,
            key=lambda r: (
                r["index_recorded_timestamp"],
                r["association_uuid"],
                r["image_reference_uuid"],
            ),
        )
    ]


@pytest.mark.parametrize("n", [2_500, 5_000])  # one statement / split list
def test_ranked_order_pages_across_the_whole_result(inline, n) -> None:
    uuids = [str(uuid.uuid4()) for _ in range(n)]
    server = _Server(uuids)
    where = [QueryConstraint("association_uuid", in_=uuids)]
    ctrl, pages = _controller(server, where, limit=1_000)
    keys = _all_keys(server)[::-1]  # any order: here time reversed

    ctrl.show_ranked(keys)
    assert ctrl.is_ranked and ctrl.current_page == 1
    first = len(pages) - 1
    while ctrl.has_next_page():
        ctrl.next_page()
    got = [k for page in pages[first:] for k in _rows(page)]
    assert got == keys  # every row once, in the ranked order, across pages
    assert [p[2] for p in pages[first:]] == list(range(1, ctrl.total_pages + 1))

    ctrl.previous_page()
    assert (
        _rows(pages[-1])
        == keys[(ctrl.total_pages - 2) * 1_000 : (ctrl.total_pages - 1) * 1_000]
    )

    ctrl.execute(where, limit=1_000)  # a new query is in time order again
    assert not ctrl.is_ranked
    assert _rows(pages[-1]) == _all_keys(server)[:1_000]


def test_fetch_all_returns_every_row_with_box_and_label() -> None:
    uuids = [str(uuid.uuid4()) for _ in range(4_100)]
    server = _Server(uuids)
    request = QueryRequest(
        where=[QueryConstraint("association_uuid", in_=uuids)],
        order_by=split_query.KEY_COLUMNS,
        limit=10,
        offset=20,
    )
    columns, rows = split_query.fetch_all(server, request, ["concept", "link_value"])
    a, i = columns.index("association_uuid"), columns.index("image_reference_uuid")
    assert [(r[a], r[i]) for r in rows] == _all_keys(server)
    assert all(json.loads(r[columns.index("link_value")])["width"] == 10 for r in rows)
    with pytest.raises(ValueError, match="to rank at once"):
        split_query.fetch_all(server, request, ["concept"], max_rows=100)


def test_rank_rows_same_label_and_missing_go_last() -> None:
    columns = [
        "index_recorded_timestamp",
        "association_uuid",
        "image_reference_uuid",
        "concept",
    ]
    rows = [
        ["t1", "A", "i", "x"],
        ["t2", "B", "i", "y"],
        ["t3", "C", "i", "x"],
        ["t4", "D", "i", "x"],
    ]
    scores = {"a": 0.0, "b": 1.0, "c": 0.99}
    keys, missing, ranked = rank_rows(columns, rows, scores, "x", False)
    assert [k[0] for k in keys] == ["B", "C", "A", "D"] and missing == 1 and ranked == 3
    keys, _m, ranked = rank_rows(columns, rows, scores, "x", True)
    assert [k[0] for k in keys] == ["C", "A", "B", "D"] and ranked == 2


def test_find_similar_ranks_every_page(inline) -> None:
    n = 2_400
    uuids = [str(uuid.uuid4()) for _ in range(n)]
    labels = ["Pyrosoma" if k % 3 else "Salpida" for k in range(n)]
    server = _Server(uuids, labels)
    ctrl, pages = _controller(
        server, [QueryConstraint("concept", in_=["Pyrosoma", "Salpida"])], 500
    )
    rng = np.random.default_rng(0)
    angle = {u: rng.uniform(0, np.pi) for u in uuids}
    vectors = {u: np.array([np.cos(a), np.sin(a)]) for u, a in angle.items()}
    del vectors[uuids[7]]  # one not in the vector database yet
    on_screen = {
        uuids[11].lower(): np.array([1.0, 0.0])
    }  # computed by the app: best match
    store = _Store(vectors)
    failed: list[str] = []
    coord = GlobalSimilarityCoordinator(
        parent=None,
        query_controller=ctrl,
        vector_source_getter=lambda: (store, "dinov3"),
        show_ranked=ctrl.show_ranked,
        status_callback=lambda _t: None,
        failed_callback=failed.append,
    )

    before = len(pages)
    assert coord.try_start(np.array([1.0, 0.0]), "Pyrosoma", False, on_screen)
    assert not failed and ctrl.is_ranked and len(pages) == before + 1
    while ctrl.has_next_page():
        ctrl.next_page()
    got = [a for page in pages[before:] for a, _i in _rows(page)]
    assert len(got) == len(server.rows)
    assert got[0] == uuids[11]  # the best match overall, from any page
    assert got[-1] == uuids[7]  # no embedding: last
    sims = [1.0 if a == uuids[11] else np.cos(angle[a]) for a in got[:-1]]
    assert all(x >= y - 1e-6 for x, y in itertools.pairwise(sims))  # most similar first
    assert "of" in coord.summary and str(len(server.rows)) in coord.summary.replace(
        ",", ""
    )
    assert QtWidgets.QApplication.overrideCursor() is None  # busy cursor cleared


def test_find_similar_doesnt_recount_and_reuses_rows(inline) -> None:
    # Each Annosaurus request costs seconds, so: no count (paging already
    # counted), and a second Find similar on the same query no download.
    uuids = [str(uuid.uuid4()) for _ in range(1_200)]
    server = _Server(uuids)
    where = [QueryConstraint("concept", equals="Pyrosoma")]
    ctrl, pages = _controller(server, where, 500)
    angles = np.linspace(0, 0.9 * np.pi / 2, len(uuids))  # well apart in float32
    store = _Store(
        {
            u: np.array([np.cos(t), np.sin(t)])
            for u, t in zip(uuids, angles, strict=True)
        }
    )
    coord = GlobalSimilarityCoordinator(
        parent=None,
        query_controller=ctrl,
        vector_source_getter=lambda: (store, "dinov3"),
        show_ranked=ctrl.show_ranked,
        status_callback=lambda _t: None,
        failed_callback=pytest.fail,
    )
    counts, downloads = server.counts, server.downloads
    assert coord.try_start(np.array([1.0, 0.0]), "Pyrosoma", False, {})
    assert server.counts == counts  # nothing counted again
    assert server.downloads == downloads + 2  # all rows, then ranked page 1

    assert coord.try_start(np.array([0.0, 1.0]), "Pyrosoma", False, {})
    assert server.downloads == downloads + 3  # only the new page 1
    assert _rows(pages[-1])[0][0] == uuids[-1]  # re-ranked: the widest angle first

    ctrl.execute(where, limit=500)  # a new query fetches its rows again
    downloads = server.downloads
    assert coord.try_start(np.array([1.0, 0.0]), "Pyrosoma", False, {})
    assert server.downloads == downloads + 2


def test_fetch_all_with_known_total_doesnt_count() -> None:
    uuids = [str(uuid.uuid4()) for _ in range(4_100)]  # a split list
    server = _Server(uuids)
    request = QueryRequest(
        where=[QueryConstraint("association_uuid", in_=uuids)],
        order_by=split_query.KEY_COLUMNS,
    )
    _cols, rows = split_query.fetch_all(
        server, request, ["concept"], known_total=len(server.rows)
    )
    assert server.counts == 0 and len(rows) == len(server.rows)


def test_one_page_or_no_vector_database_ranks_the_page(inline) -> None:
    uuids = [str(uuid.uuid4()) for _ in range(300)]
    server = _Server(uuids)
    ctrl, _pages = _controller(
        server, [QueryConstraint("concept", equals="Pyrosoma")], 500
    )
    coord = GlobalSimilarityCoordinator(
        parent=None,
        query_controller=ctrl,
        vector_source_getter=lambda: (_Store({}), "dinov3"),
        show_ranked=ctrl.show_ranked,
        status_callback=lambda _t: None,
        failed_callback=pytest.fail,
    )
    assert not coord.try_start(np.array([1.0, 0.0]), "Pyrosoma", False, {})  # one page

    ctrl.execute([QueryConstraint("concept", equals="Pyrosoma")], limit=100)
    coord._vector_source_getter = lambda: None
    assert not coord.try_start(np.array([1.0, 0.0]), "Pyrosoma", False, {})
    assert not ctrl.is_ranked


def test_prefetched_rows_are_used(inline) -> None:
    # Rows fetched in the background when the page loaded: Find similar then
    # only asks the vector database and loads page 1.
    uuids = [str(uuid.uuid4()) for _ in range(1_200)]
    server = _Server(uuids)
    ctrl, _pages = _controller(
        server, [QueryConstraint("concept", equals="Pyrosoma")], 500
    )
    store = _Store({u: np.array([1.0, 0.5]) for u in uuids})
    coord = GlobalSimilarityCoordinator(
        parent=None,
        query_controller=ctrl,
        vector_source_getter=lambda: (store, "dinov3"),
        show_ranked=ctrl.show_ranked,
        status_callback=lambda _t: None,
        failed_callback=pytest.fail,
    )
    downloads = server.downloads
    coord.prefetch()
    coord._rows[1].result()  # the background fetch finished
    assert server.downloads == downloads + 1
    assert coord.try_start(np.array([1.0, 0.0]), "Pyrosoma", False, {})
    assert server.downloads == downloads + 2  # + page 1 only
    assert store.rank_calls == 1 and ctrl.is_ranked
    coord.prefetch()  # ranked pages of the same query: nothing more to fetch
    assert server.downloads == downloads + 2
