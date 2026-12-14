from vars_gridview.controllers.query_controller import QueryController
from vars_gridview.lib.m3.query import QueryConstraint


def _build_request_from_execute(ctrl: QueryController):
    captured = {}

    def _capture(request, *_args, **_kwargs):
        captured["request"] = request

    ctrl._dispatch = _capture  # type: ignore[method-assign]
    ctrl.execute([QueryConstraint("observer", equals="bob")], limit=10, offset=0)
    return captured["request"]


def test_execute_builds_query_request_with_required_fields():
    ctrl = QueryController()
    captured = {}

    def _capture(request, *_args, **_kwargs):
        captured["request"] = request

    ctrl._dispatch = _capture  # type: ignore[method-assign]

    ctrl.execute([QueryConstraint("concept", equals="A")], limit=25, offset=50)

    req = captured["request"]
    assert req.limit == 25
    assert req.offset == 50
    assert req.order_by == ["index_recorded_timestamp", "localization_uuid"]
    assert req.select is not None
    assert "localization_uuid" in req.select
    assert "link_value" not in req.select and "image_url" not in req.select
    assert req.where is not None
    assert any(
        c.column == "localization_type" and c.equals == "bounding_box"
        for c in req.where
    )
    assert any(c.column == "concept" and c.equals == "A" for c in req.where)


def test_count_rewrites_constraints_and_nothing_matching_is_empty():
    class _Resolver:
        def video_references_for_sequences(self, names):
            return set()

    class _Client:
        def query_count(self, request):
            raise AssertionError("not called when nothing can match")

    ctrl = QueryController()
    captured = {}
    ctrl._dispatch = lambda request, *_a, **_k: captured.update(r=request)
    ctrl.execute([QueryConstraint("video_sequence_name", equals="x")], limit=5)
    request, total, _gen, plan = QueryController._fetch_count(
        _Client(), captured["r"], 1, None, _Resolver()
    )
    assert total == 0 and plan is None
    _req, _total, _gen, raw = QueryController._fetch_download(
        _Client(), request, 0, 1, None
    )
    assert raw.startswith("localization_uuid\t")


def test_missing_localization_endpoint_error():
    import pytest

    from vars_gridview.lib.m3.query import QueryRequest
    from vars_gridview.services.localization_query import (
        LocalizationEndpointMissing,
        LocalizationQueryClient,
    )

    class _NotFound:
        status_code = 404

    class _Old:
        def localization_query_count(self, request):
            return _NotFound()

    with pytest.raises(LocalizationEndpointMissing, match="localizations/query/count"):
        LocalizationQueryClient(_Old()).query_count(QueryRequest())


def test_paging_carries_previous_constraints():
    ctrl = QueryController()
    requests = []

    def _capture(request, *_args, **_kwargs):
        requests.append(request)

    ctrl._dispatch = _capture  # type: ignore[method-assign]
    ctrl.execute([QueryConstraint("observer", equals="bob")], limit=10, offset=0)

    first = requests[-1]
    ctrl._last_request = first
    ctrl._total_rows = 35

    ctrl.next_page()
    second = requests[-1]
    assert second.offset == 10
    assert second.where == first.where
    assert second.select == first.select
    ctrl._last_request = second

    ctrl.previous_page()
    third = requests[-1]
    assert third.offset == 0
    assert third.where == first.where
    assert third.select == first.select


def test_on_count_result_ignores_stale_generation() -> None:
    ctrl = QueryController()
    request = _build_request_from_execute(ctrl)
    stage_calls = []
    ctrl.query_stage_started.connect(lambda key: stage_calls.append(key))

    ctrl._request_generation = 2
    ctrl._on_count_result((request, 100, 1, None))

    assert stage_calls == []


def test_on_download_result_ignores_stale_generation() -> None:
    ctrl = QueryController()
    request = _build_request_from_execute(ctrl)
    stage_calls = []
    ctrl.query_stage_started.connect(lambda key: stage_calls.append(key))

    ctrl._request_generation = 5
    ctrl._on_download_result((request, 100, 4, "h\trow"))

    assert stage_calls == []


def test_on_count_result_stops_when_cancelled() -> None:
    ctrl = QueryController()
    request = _build_request_from_execute(ctrl)
    stage_calls = []
    cancelled_calls = []
    ctrl.query_stage_started.connect(lambda key: stage_calls.append(key))
    ctrl.query_cancelled.connect(lambda: cancelled_calls.append(True))

    ctrl.cancel()
    ctrl._on_count_result((request, 100, ctrl._request_generation, None))

    assert stage_calls == []
    assert cancelled_calls == [True]


def test_on_download_result_stops_when_cancelled() -> None:
    ctrl = QueryController()
    request = _build_request_from_execute(ctrl)
    stage_calls = []
    cancelled_calls = []
    ctrl.query_stage_started.connect(lambda key: stage_calls.append(key))
    ctrl.query_cancelled.connect(lambda: cancelled_calls.append(True))

    ctrl.cancel()
    ctrl._on_download_result((request, 100, ctrl._request_generation, "h\trow"))

    assert stage_calls == []
    assert cancelled_calls == [True]


def test_on_result_ignores_stale_generation() -> None:
    ctrl = QueryController()
    request = _build_request_from_execute(ctrl)
    ready_payloads = []
    ctrl.results_ready.connect(
        lambda headers, rows, page, total_pages, total_rows: ready_payloads.append(
            (headers, rows, page, total_pages, total_rows)
        )
    )

    ctrl._request_generation = 10
    ctrl._on_result((request, 100, 9, ["a"], [["b"]]))

    assert ready_payloads == []
    assert ctrl.has_results is False
