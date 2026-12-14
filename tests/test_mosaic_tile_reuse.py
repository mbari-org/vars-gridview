"""A ranked reload of the same query keeps tiles whose rows are unchanged and
builds only the rest (big pages: building and loading tiles is most of the
wait), while anything that changed in VARS is rebuilt from the fresh rows."""

from __future__ import annotations

import threading
import uuid
from types import SimpleNamespace

import pytest
from fake_media import FakeCatalog, image, row_values, tsv_row, video
from PyQt6 import QtCore, QtWidgets

import vars_gridview.lib.annotation  # noqa: F401  (import order)
from vars_gridview.lib.config.settings import AppSettings
from vars_gridview.services.localization_query import PAGE_COLUMNS
from vars_gridview.services.roi_loader import RoiLoadResult
from vars_gridview.ui.mosaic.image_mosaic import Cancelled, ImageMosaic

_app = QtWidgets.QApplication.instance() or QtWidgets.QApplication([])

HEADERS = list(PAGE_COLUMNS)
# The media the boxes are shown on: one PNG framegrab per image, 1920x1080.
CATALOG = FakeCatalog([video()])


class _Box:
    """One box of the fake query result (one row)."""

    def __init__(self, moment: str, image: str, n: int) -> None:
        self.moment, self.image = moment, image
        self.observation, self.association = str(uuid.uuid4()), str(uuid.uuid4())
        self.concept, self.x, self.verifier = "Paragorgia", n, None

    def row(self) -> list[str]:
        values = row_values(
            localization_uuid=self.association,
            observation_uuid=self.observation,
            imaged_moment_uuid=self.moment,
            concept=self.concept,
            x=self.x / 1920,
            y=1 / 1080,
            width=10 / 1920,
            height=10 / 1080,
        )
        if self.verifier:
            values["verifier"] = self.verifier
        return tsv_row(values)


def _boxes(n_images: int, per_image: int = 1) -> list[_Box]:
    boxes = []
    for k in range(n_images):
        moment = uuid.uuid4()
        ref = image(moment)
        CATALOG.add_image(ref)
        boxes += [
            _Box(str(moment), str(ref.uuid), k * 10 + j) for j in range(per_image)
        ]
    return boxes


@pytest.fixture
def mosaic(tmp_path, monkeypatch):
    settings = AppSettings(
        QtCore.QSettings(str(tmp_path / "s.ini"), QtCore.QSettings.Format.IniFormat)
    )
    view = QtWidgets.QGraphicsView()
    m = ImageMosaic(view, lambda *a: None, settings=settings)
    m._annosaurus_client = object()
    m._roi_service = object()
    m._media_catalog = CATALOG
    built: list = []  # tiles made, per populate
    proxied: list = []  # rows given to proxy mapping, per populate
    disposed: list = []
    loading: list = []

    def run_stage(**kw):
        return kw["worker_factory"](kw["cancel_event"], lambda *a: None)

    def create_specs(*, association_groups, **_kw):
        specs = [
            SimpleNamespace(associations=list(group), association_index=i)
            for group in association_groups.values()
            for i in range(len(group))
        ]
        return RoiLoadResult(specs, len(association_groups), len(specs), [])

    def build(load_result):
        tiles = [
            SimpleNamespace(
                association_uuid=s.associations[s.association_index].uuid,
                association=s.associations[s.association_index],
                roi_loaded=False,
            )
            for s in load_result.widget_specs
        ]
        built.append(tiles)
        return tiles, []

    def start_loading(*, rect_widgets, on_complete, cancel_event):
        loading.append(list(rect_widgets))
        for tile in rect_widgets:
            tile.roi_loaded = True
        on_complete()

    monkeypatch.setattr(m, "_run_cancellable_stage", run_stage)
    monkeypatch.setattr(m, "_fetch_video_sequence_data", lambda **kw: None)
    monkeypatch.setattr(m, "_map_proxy_data", lambda rows, **kw: proxied.append(rows))
    monkeypatch.setattr(m._roi_loader, "create_widget_specs", create_specs)
    monkeypatch.setattr(m, "_build_rect_widgets_from_specs", build)
    monkeypatch.setattr(m._roi_loading, "start_loading", start_loading)
    monkeypatch.setattr(m._mosaic_view, "dispose", lambda tiles: disposed.extend(tiles))
    monkeypatch.setattr(m, "fetch_stored_embeddings", lambda: None)
    yield SimpleNamespace(
        m=m, built=built, proxied=proxied, disposed=disposed, loading=loading
    )
    view.removeEventFilter(m)


def _populate(m, boxes, **kw) -> None:
    m.populate(
        HEADERS,
        [b.row() for b in boxes],
        cancel_event=threading.Event(),
        **kw,
    )


def _uuids(tiles) -> set[str]:
    return {str(t.association_uuid) for t in tiles}


def test_ranked_reload_keeps_unchanged_tiles(mosaic) -> None:
    boxes = _boxes(10)
    _populate(mosaic.m, boxes[:7])
    first = list(mosaic.m.get_all_rect_widgets())
    assert len(first) == 7

    # Ranked page: 5 of the 7 on screen plus 3 others.
    page = boxes[2:10]
    _populate(mosaic.m, page, reuse_tiles=True)
    tiles = mosaic.m.get_all_rect_widgets()
    assert _uuids(tiles) == {b.association for b in page}
    kept = [t for t in tiles if any(t is f for f in first)]
    assert _uuids(kept) == {b.association for b in boxes[2:7]}  # same objects
    assert _uuids(mosaic.built[-1]) == {b.association for b in boxes[7:10]}
    assert _uuids(mosaic.disposed) == {b.association for b in boxes[:2]}
    assert _uuids(mosaic.loading[-1]) == {b.association for b in boxes[7:10]}
    # Proxy data is worked out only for the images to build.
    assert {str(r.localization_uuid) for r in mosaic.proxied[-1]} == {
        b.association for b in boxes[7:10]
    }
    assert mosaic.m.n_localizations == 8 and mosaic.m.n_images == 8


def test_changed_rows_are_rebuilt(mosaic) -> None:
    boxes = _boxes(4)
    _populate(mosaic.m, boxes)
    first = {str(t.association_uuid): t for t in mosaic.m.get_all_rect_widgets()}
    boxes[0].concept = "Funiculina"  # relabelled since
    boxes[1].verifier = "tester"  # verified since
    boxes[2].x += 3  # box moved since
    _populate(mosaic.m, boxes, reuse_tiles=True)
    rebuilt = _uuids(mosaic.built[-1])
    assert rebuilt == {b.association for b in boxes[:3]}
    tiles = {str(t.association_uuid): t for t in mosaic.m.get_all_rect_widgets()}
    assert tiles[boxes[3].association] is first[boxes[3].association]
    assert tiles[boxes[0].association].association.observation.concept == "Funiculina"
    assert _uuids(mosaic.disposed) == {b.association for b in boxes[:3]}


def test_a_changed_image_group_rebuilds_all_its_tiles(mosaic) -> None:
    # Two boxes on one image are drawn together, so a box added to (or gone
    # from) that image rebuilds both; the other image's tiles are kept.
    boxes = _boxes(2, per_image=2)
    _populate(mosaic.m, boxes[:3])  # the 2nd image's 2nd box not on the page
    _populate(mosaic.m, boxes, reuse_tiles=True)
    assert _uuids(mosaic.built[-1]) == {b.association for b in boxes[2:]}
    assert _uuids(mosaic.disposed) == {boxes[2].association}


def test_nothing_new_finishes_without_loading(mosaic) -> None:
    boxes = _boxes(3)
    _populate(mosaic.m, boxes)
    _populate(mosaic.m, boxes[::-1], reuse_tiles=True)
    assert mosaic.built[-1] == [] and len(mosaic.loading) == 1
    assert mosaic.m._all_rois_loaded
    assert len(mosaic.m.get_all_rect_widgets()) == 3


def test_normal_paging_rebuilds_everything(mosaic) -> None:
    boxes = _boxes(3)
    _populate(mosaic.m, boxes)
    _populate(mosaic.m, boxes)  # not a ranked reload
    assert len(mosaic.built[-1]) == 3 and len(mosaic.disposed) == 3


def test_cancelled_reload_drops_held_tiles(mosaic, monkeypatch) -> None:
    # Cancelled while building: tiles held back for reuse are deleted (none
    # left orphaned off-grid), and the next ranked reload builds afresh.
    boxes = _boxes(4)
    _populate(mosaic.m, boxes)

    def cancel(*_a, **_kw):
        raise Cancelled

    monkeypatch.setattr(mosaic.m, "_map_proxy_data", cancel)
    _populate(mosaic.m, boxes[1:] + _boxes(1), reuse_tiles=True)
    assert mosaic.m.get_all_rect_widgets() == []
    assert _uuids(mosaic.disposed) == {b.association for b in boxes}


def test_server_changes_redraw_reloaded_and_drop_gone_tiles(
    mosaic, monkeypatch
) -> None:
    boxes = _boxes(3)
    _populate(mosaic.m, boxes)
    monkeypatch.setattr(mosaic.m, "render_mosaic", lambda: None)
    tiles = {str(t.association_uuid): t for t in mosaic.m.get_all_rect_widgets()}
    redrawn = []
    for tile in tiles.values():
        tile.request_roi_refresh = lambda t=tile: redrawn.append(t)
        tile.update = lambda: None
    reloaded = tiles[boxes[0].association]
    gone = tiles[boxes[1].association]

    mosaic.m.apply_server_changes([reloaded.association], [gone.association])

    assert redrawn == [reloaded]
    assert _uuids(mosaic.m.get_all_rect_widgets()) == {
        boxes[0].association,
        boxes[2].association,
    }
