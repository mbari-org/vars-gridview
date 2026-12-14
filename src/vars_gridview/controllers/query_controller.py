"""Query controller — runs VARS queries and manages paging.

:class:`QueryController` owns query lifecycle: it wraps the blocking
``query_count`` / ``query_download`` calls in a :class:`~vars_gridview.lib.runtime.runnables.Worker`
(thread-pool) and emits typed Qt signals so the UI layer never blocks.

Typical usage::

    ctrl = QueryController(parent=window)
    ctrl.results_ready.connect(mosaic.populate)
    ctrl.query_failed.connect(status_bar.show_error)
    ctrl.execute(constraints, limit=100, offset=0)
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Sequence

from PyQt6.QtCore import QObject, QThreadPool, pyqtSignal

from vars_gridview.lib.common.tsv import parse_tsv
from vars_gridview.lib.m3 import split_query
from vars_gridview.lib.m3.clients import AnnosaurusClient
from vars_gridview.lib.m3.query import (
    QueryConstraint,
    QueryRequest,
    merge_constraints,
)
from vars_gridview.lib.m3.split_query import SplitPlan
from vars_gridview.lib.runtime.runnables import Worker
from vars_gridview.services.localization_query import (
    PAGE_COLUMNS,
    LocalizationQueryClient,
    NothingMatches,
    Resolver,
    build_request,
    rewrite_constraints,
)

_LOG = logging.getLogger(__name__)


class _NoResolver:
    """Stands in until a media catalog is attached (after sign-in)."""

    def _fail(self, *_args):
        raise RuntimeError("Media catalog unavailable: sign in to VARS first")

    video_references_for_sequences = _fail
    video_references_for_cameras = _fail
    imaged_moments_for_images = _fail


class QueryController(QObject):
    """Manages VARS database queries and result paging.

    All network I/O is performed off the Qt main thread via the global
    :class:`~PyQt6.QtCore.QThreadPool`.

    Signals:
        query_started: Emitted just before I/O begins.
        query_stage_started: Emitted with the stage key ("count", "download",
            or "parse") just before that stage's work begins.
        results_ready: Emitted on success.  Arguments are ``(headers, rows,
            page_number, total_pages, total_rows)``.
        query_failed: Emitted on any error with a human-readable message.
        query_cancelled: Emitted when a cancelled query stops before finishing.
    """

    query_started = pyqtSignal()
    query_stage_started = pyqtSignal(str)  # stage key
    results_ready = pyqtSignal(
        list, list, int, int, int
    )  # headers, rows, page, total_pages, total_rows
    query_failed = pyqtSignal(str)
    query_cancelled = pyqtSignal()

    def __init__(self, parent: QObject | None = None) -> None:
        super().__init__(parent)
        self._last_request: QueryRequest | None = None
        self._total_rows: int = 0
        self._request_generation: int = 0
        self._annosaurus_client: AnnosaurusClient | None = None
        self._resolver: Resolver = _NoResolver()
        self._cancel_event: threading.Event = threading.Event()
        # Reused by the pages of a split query; see _fetch_count.
        self._split_plan: SplitPlan | None = None
        # True while the pages show the whole result in a given order (a
        # similarity ranking across all pages) instead of time order.
        self._ranked = False
        # The plan and ranked flag of the load in flight: (generation, plan,
        # ranked). They replace the two above only when its page arrives, so
        # a load that fails or is canceled leaves the pages on screen as
        # they were (Next keeps paging what's shown).
        self._pending: tuple[int, SplitPlan | None, bool] | None = None
        # Bumped by each new query (not by paging), so results of an earlier
        # one can be told apart -- e.g. cached rows for Find similar.
        self._query_id = 0

    @property
    def query_id(self) -> int:
        return self._query_id

    @property
    def total_rows(self) -> int:
        """Rows in the whole result of the query on screen."""
        return self._total_rows

    @property
    def last_request(self) -> QueryRequest | None:
        """The request of the page on screen, or ``None``."""
        return self._last_request

    @property
    def annosaurus_client(self) -> AnnosaurusClient | None:
        return self._annosaurus_client

    @property
    def is_ranked(self) -> bool:
        """True while the pages are in a ranked order (see :meth:`show_ranked`)."""
        return self._ranked

    @property
    def is_loading_ranked(self) -> bool:
        """True while the page being loaded is one of a ranked order."""
        pending = self._pending
        if pending is None or pending[0] != self._request_generation:
            return False
        return pending[2]

    def show_ranked(self, keys: list[str]) -> None:
        """Page through the last query's rows in the order of *keys*
        (localization UUIDs), from page 1, e.g. the
        whole result ranked by similarity. A new query ends it."""
        last = self._last_request
        if last is None or not keys:
            return
        self._dispatch(
            QueryRequest(
                select=last.select,
                where=last.where,
                order_by=last.order_by,
                limit=last.limit,
                offset=0,
            ),
            split_query.ranked_plan(last.where or [], keys),
            ranked=True,
        )

    @property
    def cancel_event(self) -> threading.Event:
        """The cancellation token for the most recently dispatched query."""
        return self._cancel_event

    def cancel(self) -> None:
        """Request cancellation of the in-flight query pipeline, if any."""
        self._cancel_event.set()

    def set_annosaurus_client(self, client: AnnosaurusClient) -> None:
        """Attach the authenticated Annosaurus client for future queries."""
        self._annosaurus_client = client

    def set_resolver(self, resolver: Resolver) -> None:
        """Attach what resolves sequence, camera and image filters (MediaCatalog)."""
        self._resolver = resolver

    # ── Queries ────────────────────────────────────────────────────────────────

    @property
    def has_results(self) -> bool:
        """``True`` when a successful query has been loaded."""
        return self._last_request is not None and self._total_rows > 0

    @property
    def current_page(self) -> int:
        """1-based current page number, or 0 when nothing is loaded."""
        if self._last_request is None:
            return 0
        return 1 + self._last_request.offset // self._last_request.limit

    @property
    def total_pages(self) -> int:
        """Total number of pages for the current query, or 0."""
        if self._last_request is None:
            return 0
        limit = self._last_request.limit
        return self._total_rows // limit + (1 if self._total_rows % limit else 0)

    # ── Commands ───────────────────────────────────────────────────────────────

    def execute(
        self,
        constraints: Sequence[QueryConstraint],
        limit: int,
        offset: int = 0,
    ) -> None:
        """Run a new query asynchronously.

        Builds a :class:`~vars_gridview.lib.m3.query.QueryRequest` from
        *constraints* and dispatches the download to a worker thread.  Emits
        :attr:`query_started` immediately, then either :attr:`results_ready`
        or :attr:`query_failed` once the worker returns.

        Args:
            constraints: Sequence of :class:`~vars_gridview.lib.m3.query.QueryConstraint`
                objects that express the filter.
            limit: Maximum number of rows per page.
            offset: Row offset for the first page (default ``0``).
        """
        self._query_id += 1
        merged = merge_constraints(list(constraints))
        # Constraints the view lacks are rewritten in the count worker (they
        # need network lookups); the rewritten request is the one paged.
        request = build_request(merged, limit=limit, offset=offset)
        # A new query is counted afresh.
        self._dispatch(request, None, ranked=False, rewrite=True)

    def has_next_page(self) -> bool:
        """True when a later page of the last query exists."""
        if self._last_request is None:
            return False
        limit = max(1, self._last_request.limit or 1)
        return self._last_request.offset + limit < self._total_rows

    def has_previous_page(self) -> bool:
        """True when an earlier page of the last query exists."""
        return self._last_request is not None and (self._last_request.offset or 0) > 0

    def next_page(self) -> None:
        """Fetch the next page of the last query.

        No-op if already on the last page or nothing is loaded.
        """
        if self._last_request is None:
            return
        limit = self._last_request.limit
        if self._last_request.offset >= self._total_rows - limit:
            return
        request = QueryRequest(
            select=self._last_request.select,
            where=self._last_request.where,
            order_by=self._last_request.order_by,
            limit=limit,
            offset=self._last_request.offset + limit,
        )
        self._dispatch(request)

    def previous_page(self) -> None:
        """Fetch the previous page of the last query.

        No-op if already on the first page or nothing is loaded.
        """
        if self._last_request is None or self._last_request.offset == 0:
            return
        limit = self._last_request.limit
        new_offset = max(0, self._last_request.offset - limit)
        request = QueryRequest(
            select=self._last_request.select,
            where=self._last_request.where,
            order_by=self._last_request.order_by,
            limit=limit,
            offset=new_offset,
        )
        self._dispatch(request)

    # ── Private helpers ────────────────────────────────────────────────────────

    _KEEP = object()  # _dispatch: page the query on screen as it is

    def _dispatch(
        self,
        request: QueryRequest,
        plan=_KEEP,
        *,
        ranked: bool | None = None,
        rewrite: bool = False,
    ) -> None:
        """Dispatch *request* to a thread-pool worker.

        Args:
            request: The query to run.
            plan: The split plan to load it with; by default the one of the
                pages on screen (paging).
            ranked: Whether its pages are in a ranked order; by default as
                the pages on screen.
            rewrite: Rewrite the constraints for the localization view first
                (a new query).
        """
        if self._annosaurus_client is None:
            self.query_failed.emit("Query service is unavailable: no Annosaurus client")
            return

        self._request_generation += 1
        generation = self._request_generation
        self._cancel_event = threading.Event()
        if plan is self._KEEP:
            plan = self._split_plan
        self._pending = (
            generation,
            plan,
            self._ranked if ranked is None else ranked,
        )

        self.query_started.emit()
        self.query_stage_started.emit("count")

        worker = Worker(
            self._fetch_count,
            LocalizationQueryClient(self._annosaurus_client),
            request,
            generation,
            plan,
            self._resolver if rewrite else None,
        )
        worker.signals.result.connect(self._on_count_result)
        worker.signals.error.connect(
            lambda error, generation=generation: self._on_error(error, generation)
        )
        QThreadPool.globalInstance().start(worker)

    @staticmethod
    def _fetch_count(
        client: split_query.QueryClient,
        request: QueryRequest,
        generation: int,
        cached: SplitPlan | None = None,
        resolver: Resolver | None = None,
    ) -> tuple[QueryRequest, int, int, SplitPlan | None]:
        """Count matching rows in a worker thread.

        A query whose ``in`` list is too long for one database statement is
        planned as a split query (see :mod:`~vars_gridview.lib.m3.split_query`)
        when it's first run; its later pages reuse that plan.

        Args:
            request: Query parameters.
            generation: Request generation token.
            cached: The plan of the last split query, if any.
            resolver: Rewrites the constraints first when given (a new query).

        Returns:
            A tuple ``(request, total_rows, generation, plan)``; *plan* is
            ``None`` unless the query is split.

        Raises:
            Exception: Any network error.
        """
        if resolver is not None:
            where = [c for c in request.where or [] if c.column != "localization_type"]
            try:
                where = rewrite_constraints(where, resolver)
            except NothingMatches:
                return request, 0, generation, None
            request = build_request(where, limit=request.limit, offset=request.offset)
        if cached is not None and cached.where == request.where:
            return request, cached.total, generation, cached
        split = split_query.plan(client, request)
        if split is not None:
            return request, split.total, generation, split
        response = client.query_count(request)
        response.raise_for_status()
        return request, response.json()["count"], generation, None

    @staticmethod
    def _fetch_download(
        client: split_query.QueryClient,
        request: QueryRequest,
        total_rows: int,
        generation: int,
        split: SplitPlan | None = None,
    ) -> tuple[QueryRequest, int, int, str]:
        """Download raw TSV payload in a worker thread.

        Args:
            request: Query parameters.
            total_rows: Precomputed total row count.
            generation: Request generation token.
            split: The plan of a split query, from :meth:`_fetch_count`.

        Returns:
            A tuple ``(request, total_rows, generation, raw_tsv)``.

        Raises:
            Exception: Any network error.
        """
        if total_rows == 0:
            raw = "\t".join(request.select or PAGE_COLUMNS) + "\n"
        elif split is not None:
            raw = split_query.fetch_page(client, request, split)
        else:
            response = client.query_download(request)
            response.raise_for_status()
            raw = response.text
        return request, total_rows, generation, raw

    @staticmethod
    def _parse_download(
        request: QueryRequest,
        total_rows: int,
        generation: int,
        raw_tsv: str,
    ) -> tuple[QueryRequest, int, int, list, list]:
        """Parse TSV payload off the UI thread.

        Args:
            request: Query parameters.
            total_rows: Precomputed total row count.
            generation: Request generation token.
            raw_tsv: Downloaded TSV text.

        Returns:
            A tuple ``(request, total_rows, generation, headers, rows)``.

        Raises:
            Exception: Any network or parsing error.
        """
        headers, rows = parse_tsv(raw_tsv)
        return request, total_rows, generation, headers, rows

    def _on_count_result(self, payload: tuple) -> None:
        request, total_rows, generation, split = payload
        if generation != self._request_generation:
            return
        if self._pending is not None and self._pending[0] == generation:
            self._pending = (generation, split, self._pending[2])
        if self._cancel_event.is_set():
            self._pending = None
            self.query_cancelled.emit()
            return

        self.query_stage_started.emit("download")
        if self._annosaurus_client is None:
            self._pending = None
            self.query_failed.emit("Query service is unavailable: no Annosaurus client")
            return
        worker = Worker(
            self._fetch_download,
            LocalizationQueryClient(self._annosaurus_client),
            request,
            total_rows,
            generation,
            split,
        )
        worker.signals.result.connect(self._on_download_result)
        worker.signals.error.connect(
            lambda error, generation=generation: self._on_error(error, generation)
        )
        QThreadPool.globalInstance().start(worker)

    def _on_download_result(self, payload: tuple) -> None:
        request, total_rows, generation, raw_tsv = payload
        if generation != self._request_generation:
            return
        if self._cancel_event.is_set():
            self._pending = None
            self.query_cancelled.emit()
            return

        self.query_stage_started.emit("parse")
        worker = Worker(
            self._parse_download,
            request,
            total_rows,
            generation,
            raw_tsv,
        )
        worker.signals.result.connect(self._on_result)
        worker.signals.error.connect(
            lambda error, generation=generation: self._on_error(error, generation)
        )
        QThreadPool.globalInstance().start(worker)

    def _on_result(self, payload: tuple) -> None:
        """Handle successful query completion.

        Args:
            payload: ``(request, total_rows, generation, headers, rows)``.
        """
        request, total, generation, headers, rows = payload
        if generation != self._request_generation:
            return
        if self._cancel_event.is_set():
            self._pending = None
            self.query_cancelled.emit()
            return

        pending = self._pending
        if pending is not None and pending[0] == generation:
            _gen, self._split_plan, self._ranked = pending
        self._pending = None
        self._last_request = request
        self._total_rows = total
        limit = max(1, request.limit or 1)
        page = 1 + request.offset // limit
        total_pages = total // limit + (1 if total % limit else 0)
        _LOG.info("Query complete: %d total rows, page %d/%d", total, page, total_pages)
        self.results_ready.emit(headers, rows, page, total_pages, total)

    def _on_error(self, error: tuple, generation: int | None = None) -> None:
        """Handle a query failure.

        Args:
            error: ``(exc_type, exc_value, traceback)`` from the worker.
            generation: Request generation the failing worker belonged to;
                failures of superseded queries are ignored.
        """
        if generation is not None and generation != self._request_generation:
            return
        self._pending = None
        exc_type, exc_value, _tb = error
        msg = f"{exc_type.__name__}: {exc_value}"
        _LOG.error("Query failed: %s", msg)
        self.query_failed.emit(msg)


__all__ = ["QueryController"]
