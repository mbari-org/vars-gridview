from __future__ import annotations

from threading import Event
from types import SimpleNamespace
from uuid import UUID

import pytest
from fake_media import FakeCatalog, image, row_values, tsv_row, video

from vars_gridview.services.localization_query import PAGE_COLUMNS, LocalizationRow
from vars_gridview.services.mosaic_pipeline import MosaicPipeline


def test_build_localization_state_builds_store_and_rows() -> None:
    pipeline = MosaicPipeline()
    moment = UUID("22222222-2222-2222-2222-222222222222")
    png = image(moment)
    catalog = FakeCatalog([video()], [png])
    cached_urls = {png.uuid: png.url}
    cached_sequences = {"seq-a": {"id": 1}}

    rows, store = pipeline.build_localization_state(
        query_rows=[tsv_row(row_values(imaged_moment_uuid=moment))],
        row_parser=lambda row: LocalizationRow.parse(list(PAGE_COLUMNS), row),
        media_catalog=catalog,
        cached_image_reference_urls=cached_urls,
        cached_video_sequences_by_name=cached_sequences,
        cancel_event=Event(),
        progress_callback=lambda _current, _total: None,
        cancelled_message="cancelled",
    )

    assert len(rows) == 1 and rows[0].image_reference_uuid == png.uuid
    assert store.image_reference_urls == cached_urls
    assert store.video_sequences_by_name == cached_sequences
    assert list(store.association_groups) == [(moment, png.uuid)]


def test_build_localization_state_cancelled() -> None:
    pipeline = MosaicPipeline()
    cancel_event = Event()
    cancel_event.set()

    with pytest.raises(RuntimeError, match="cancelled"):
        pipeline.build_localization_state(
            query_rows=[["one"]],
            row_parser=lambda _row: object(),
            media_catalog=FakeCatalog(),
            cached_image_reference_urls={},
            cached_video_sequences_by_name={},
            cancel_event=cancel_event,
            progress_callback=lambda _current, _total: None,
            cancelled_message="cancelled",
        )


def test_build_proxy_mapping_delegates_to_roi_loader() -> None:
    pipeline = MosaicPipeline()

    seen = {}

    class _FakeRoiLoader:
        def map_proxy_data(self, **kwargs):
            seen.update(kwargs)
            kwargs["moment_proxy_data"][
                UUID("11111111-1111-1111-1111-111111111111")
            ] = {"video_reference": {"uri": "https://example/proxy.mp4"}}

    proxy_data, timestamps = pipeline.build_proxy_mapping(
        rows=[
            SimpleNamespace(
                imaged_moment_uuid=UUID("11111111-1111-1111-1111-111111111111")
            )
        ],
        existing_moment_proxy_data={},
        existing_moment_timestamps={},
        video_sequences_by_name={},
        roi_loader=_FakeRoiLoader(),
        cancel_event=Event(),
        progress_callback=lambda _current, _total: None,
    )

    assert "rows" in seen
    assert UUID("11111111-1111-1111-1111-111111111111") in proxy_data
    assert isinstance(timestamps, dict)
