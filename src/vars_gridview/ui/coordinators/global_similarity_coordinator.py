"""Find similar across every page of a query, not only the page on screen.

A query is shown a page at a time, so ranking only the loaded tiles left the
best matches on other pages out of sight. When the query has more than one
page, this ranks its whole result instead:

1. every row's box and label are fetched (one light query, split like any
   long query -- see :func:`~vars_gridview.lib.m3.split_query.fetch_all`),
   on the query's first Find similar; later ones on the same query reuse
   them (each Annosaurus request costs ~4 s);
2. the VARS vector database scores them all against the clicked tile on its
   own server (:meth:`~vars_gridview.lib.vision.vector_store.VarsVectorStore.rank`:
   ~0.4 s and 5 MB for 50,000 boxes, where downloading their vectors to rank
   here was ~100 MB); tiles on screen that computed their own embedding are
   scored here;
3. the query controller pages through that ranking from page 1
   (:meth:`~vars_gridview.controllers.query_controller.QueryController.show_ranked`).
   Each page is still fetched from VARS when shown, so edits and deletes made
   meanwhile show as they are now.

"Same label only" puts other labels after the matching ones, and rows with no
stored vector (not yet in the vector database, or box edited since it was
indexed) can't be scored without downloading their images, so they go last;
the status line says how many.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from concurrent.futures import Future, InvalidStateError
from uuid import UUID

import numpy as np
from PyQt6 import QtCore, QtWidgets

from vars_gridview.lib.annotation.coordinates import CoordinateError, NormalizedBox
from vars_gridview.lib.annotation.localization import FrameSize
from vars_gridview.lib.m3 import split_query
from vars_gridview.lib.runtime.log import LOGGER
from vars_gridview.lib.runtime.runnables import Worker
from vars_gridview.services.localization_query import LocalizationQueryClient
from vars_gridview.services.localization_store import frames_by_moment

COLUMNS = [
    "concept",
    "imaged_moment_uuid",
    "video_reference_uuid",
    "x",
    "y",
    "width",
    "height",
]

PAGE_ONLY_NOTE = (
    "this page only: turn on the VARS vector database in Settings to rank all pages"
)

# (columns, rows, frame by moment) from fetch_rows
Rows = tuple[list[str], list[list[str]], dict]


def rank_rows(
    columns: list[str],
    rows: list[list[str]],
    scores: dict[str, float],
    query_label: str,
    same_class_only: bool,
) -> tuple[list[str], int, int]:
    """Row keys (localization UUIDs) from most to least similar.

    *scores* maps lower-case localization UUIDs to cosine similarity. Rows of
    another label (with *same_class_only*) come after the ranked ones, rows
    with no score last; both keep their time order. Returns ``(keys,
    missing, ranked)``: *missing* rows had no score, *ranked* is how many
    were ranked."""
    a = columns.index(split_query.LOCALIZATION)
    c = columns.index("concept")

    def key(k: int) -> tuple[int, float]:
        score = scores.get(rows[k][a].lower())
        if score is None:
            return 2, 0.0
        if same_class_only and rows[k][c] != query_label:
            return 1, 0.0
        return 0, -score

    order = sorted(range(len(rows)), key=key)  # stable: ties keep time order
    groups = [key(k)[0] for k in range(len(rows))]
    missing, ranked = groups.count(2), groups.count(0)
    return [rows[k][a] for k in order], missing, ranked


def _box_queries(
    columns: list[str],
    rows: list[list[str]],
    frames: dict[UUID, FrameSize | None],
    skip: set[str],
):
    """One query per localization: its box in pixels of the media it is shown
    on, as tiles are cropped (the stored vector is used only if it matches)."""
    from vars_gridview.lib.vision.vector_store import BoxQuery

    index = {name: columns.index(name) for name in COLUMNS}
    a = columns.index(split_query.LOCALIZATION)
    queries: dict[str, BoxQuery] = {}
    for row in rows:
        uuid = row[a].lower()
        if uuid in skip or uuid in queries:
            continue
        try:
            frame = frames.get(UUID(row[index["imaged_moment_uuid"]]))
            if frame is None:
                continue
            box = NormalizedBox(
                *(float(row[index[k]]) for k in ("x", "y", "width", "height"))
            ).to_pixels(*frame)
        except (ValueError, CoordinateError):
            continue
        queries[uuid] = BoxQuery(UUID(uuid), box.x, box.y, box.width, box.height)
    return list(queries.values())


def fetch_rows(client, request, catalog, total: int | None):
    """Every row of the query, and the shown-media size of each moment."""
    columns, rows = split_query.fetch_all(client, request, COLUMNS, None, total)
    m, v = columns.index("imaged_moment_uuid"), columns.index("video_reference_uuid")
    moments: dict[UUID, UUID] = {}
    for row in rows:
        try:
            moments.setdefault(UUID(row[m]), UUID(row[v]))
        except ValueError:
            continue
    return columns, rows, frames_by_moment(moments, catalog)


class GlobalSimilarityCoordinator(QtCore.QObject):
    """Rank a multi-page query's whole result by similarity to a tile."""

    def __init__(
        self,
        *,
        parent: QtCore.QObject,
        query_controller,
        vector_source_getter: Callable[[], tuple[object, str] | None],
        media_catalog_getter: Callable[[], object | None],
        show_ranked: Callable[[list[tuple[str, str]]], None],
        status_callback: Callable[[str], None],
        failed_callback: Callable[[str], None],
    ) -> None:
        super().__init__(parent)
        self._query_controller = query_controller
        self._vector_source_getter = vector_source_getter
        self._media_catalog_getter = media_catalog_getter
        self._show_ranked = show_ranked
        self._status_callback = status_callback
        self._failed_callback = failed_callback
        self._request = 0
        self.summary: str | None = None  # status line for the ranked pages
        # The rows of the query on screen, fetched on its first Find similar:
        # (query id, future of (columns, rows)). A new query (or re-running
        # one) gets a new id, so edits made since are picked up then; rows
        # deleted meanwhile are simply missing from the pages
        # (split_query.fetch_page).
        self._rows: tuple[int, Future] | None = None
        self._closed = False
        self._busy = False
        app = QtCore.QCoreApplication.instance()
        if app is not None:
            app.aboutToQuit.connect(self.shutdown)

    def shutdown(self) -> None:
        """Stop waiting for a row fetch, so quitting doesn't hang on it: a
        ranking waiting for the rows fails at once, and the fetch's daemon
        thread is left to end with the app."""
        self._closed = True
        self._request += 1  # any ranking under way is dropped
        self._set_busy(False)
        rows, self._rows = self._rows, None
        if rows is not None:
            rows[1].cancel()

    def _set_busy(self, busy: bool) -> None:
        if busy == self._busy:
            return
        self._busy = busy
        if busy:
            QtWidgets.QApplication.setOverrideCursor(QtCore.Qt.CursorShape.BusyCursor)
        else:
            QtWidgets.QApplication.restoreOverrideCursor()

    def _rows_future(self) -> Future | None:
        """The (possibly still running) fetch of this query's rows."""
        controller = self._query_controller
        request, client = controller.last_request, controller.annosaurus_client
        catalog = self._media_catalog_getter()
        if request is None or client is None or catalog is None:
            return None
        client = LocalizationQueryClient(client)
        query_id = controller.query_id
        if self._rows is None or self._rows[0] != query_id:
            total = controller.total_rows or None
            future: Future = Future()  # left pending, so shutdown can cancel it

            def fetch() -> None:
                try:
                    result = fetch_rows(client, request, catalog, total)
                except BaseException as exc:  # noqa: BLE001 -- handed to the waiter
                    try:
                        future.set_exception(exc)
                    except InvalidStateError:
                        pass  # canceled at quit
                    return
                try:
                    future.set_result(result)
                except InvalidStateError:
                    pass  # canceled at quit

            # A daemon thread: a fetch under way when the app quits (it can
            # take minutes) doesn't keep the process alive.
            threading.Thread(target=fetch, name="similarity-rows", daemon=True).start()
            self._rows = (query_id, future)
        return self._rows[1]

    def try_start(
        self,
        query: np.ndarray,
        query_label: str,
        same_class_only: bool,
        local_vectors: dict[str, np.ndarray],
    ) -> bool | str:
        """Rank the whole result if the query has more than one page and the
        vector database is configured: ``True``. Otherwise the page is ranked
        instead: ``False``, or a note for its status line when the query has
        more pages."""
        controller = self._query_controller
        if controller.total_pages <= 1 or self._closed:
            return False
        source = self._vector_source_getter()
        if source is None:
            return PAGE_ONLY_NOTE
        rows = self._rows_future()
        if rows is None:
            return False
        store, space = source
        self._request += 1
        token = (self._request, controller.query_id)
        self._set_busy(True)
        self._status_callback(
            f"Find similar: ranking all {controller.total_rows:,} boxes "
            f"({controller.total_pages} pages) by similarity..."
        )
        worker = Worker(
            self._rank,
            rows,
            store,
            space,
            np.asarray(query, np.float32),
            query_label,
            same_class_only,
            dict(local_vectors),
        )
        worker.signals.result.connect(lambda result: self._on_ranked(token, result))
        worker.signals.error.connect(lambda err: self._on_failed(token, err))
        QtCore.QThreadPool.globalInstance().start(worker)
        return True

    @staticmethod
    def _rank(rows_future, store, space, query, query_label, same_class_only, local):
        columns, rows, frames = rows_future.result()
        scored, _stale = store.rank(
            _box_queries(columns, rows, frames, set(local)), query, space
        )
        scores = {str(k).lower(): s for k, s in scored.items()}
        q = query / (np.linalg.norm(query) or 1.0)
        for uuid, vector in local.items():  # the tiles on screen
            v = np.asarray(vector, np.float32).ravel()
            scores[uuid] = float(v @ q / (np.linalg.norm(v) or 1.0))
        return rank_rows(columns, rows, scores, query_label, same_class_only)

    def _current(self, token: tuple[int, int]) -> bool:
        """The ranking is still wanted: no newer Find similar, and the query
        it ranks is still the one on screen."""
        request, query_id = token
        return request == self._request and query_id == self._query_controller.query_id

    def _on_ranked(self, token: tuple[int, int], result: tuple) -> None:
        if token[0] == self._request:
            self._set_busy(False)
        if not self._current(token):
            return  # replaced by a newer Find similar or another query
        keys, _missing, ranked = result
        total = len(keys)
        if ranked == 0:
            self._failed_callback(
                "None of this query's boxes has an embedding in the VARS vector "
                "database yet, so the other pages can't be ranked."
            )
            return
        rest = total - ranked
        self.summary = (
            f"Sorted by similarity across all pages: {ranked:,} of {total:,} ranked"
            + (
                f"; {rest:,} (other labels or no stored embedding) after them"
                if rest
                else ""
            )
        )
        LOGGER.info(self.summary)
        self._show_ranked(keys)

    def _on_failed(self, token: tuple[int, int], err: tuple) -> None:
        rows = self._rows
        if (
            rows is not None
            and rows[1].done()
            and (rows[1].cancelled() or rows[1].exception() is not None)
        ):
            self._rows = None  # the row fetch failed: fetch again next time
        if token[0] == self._request:
            self._set_busy(False)
        if not self._current(token):
            return
        message = f"Could not rank all pages: {err[1]}"
        LOGGER.warning(message)
        self._failed_callback(message)


__all__ = ["GlobalSimilarityCoordinator", "rank_rows"]
