"""The image view also shows the frame's boxes that the query didn't return
("other boxes"): grey and dashed, resizable, relabelable, saved like the rest."""

from types import SimpleNamespace
from uuid import uuid4

import pyqtgraph as pg
import pytest
from fake_media import make_localization
from PyQt6 import QtCore, QtWidgets

from vars_gridview.lib.annotation.box_handler import BoxHandler
from vars_gridview.lib.annotation.localization import FrameSize
from vars_gridview.lib.config.settings import AppSettings
from vars_gridview.services.localization_loader import load_frame_boxes
from vars_gridview.ui.coordinators.detail_pane_coordinator import DetailPaneCoordinator
from vars_gridview.ui.mosaic.bounding_box import OTHER_BOX_COLOR

_app = QtWidgets.QApplication.instance() or QtWidgets.QApplication([])

IM = uuid4()
IMG = uuid4()


def _assoc(concept: str, x: int = 10, **fields):
    return make_localization(
        x, 10, 20, 20, concept=concept, frame=(100, 100), moment=IM, **fields
    )


# -- fetching a frame's boxes ---------------------------------------------------


class _Client:
    def __init__(self, moment: dict) -> None:
        self.moment = moment
        self.asked = []

    def get_imaged_moment(self, uuid: str):
        self.asked.append(uuid)
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: self.moment)


def _box_json(uuid, kind="bounding_box", **kw):
    return {
        "uuid": str(uuid),
        "localization_type": kind,
        "x": 0.1,
        "y": 0.2,
        "width": 0.3,
        "height": 0.4,
        **kw,
    }


def test_load_frame_boxes_reads_bounding_box_localizations() -> None:
    first, second = uuid4(), uuid4()
    moment = {
        "observations": [
            {
                "uuid": str(uuid4()),
                "concept": "Munida",
                "observer": "lonny",
                "group": "g",
                "associations": [{"uuid": str(uuid4()), "link_name": "comment"}],
                "localizations": [
                    _box_json(first, verifier="lonny", truncated=True),
                    _box_json(uuid4(), kind="point"),
                ],
            },
            {
                "uuid": str(uuid4()),
                "concept": "Farrea",
                "localizations": [
                    _box_json(second),
                    _box_json(uuid4(), x=2.0),  # invalid: skipped
                ],
            },
            {"concept": "no uuid"},
        ]
    }
    client = _Client(moment)
    boxes = load_frame_boxes(client, IM, FrameSize(1000, 500))

    assert client.asked == [str(IM)]
    assert [b.uuid for b in boxes] == [first, second]
    assert [b.concept for b in boxes] == ["Munida", "Farrea"]
    munida = boxes[0]
    assert munida.verifier == "lonny" and munida.truncated
    assert munida.observation.imaged_moment_uuid == IM
    assert munida.record.observation_uuid == munida.observation.uuid
    assert (munida.x, munida.y, munida.width, munida.height) == (100, 100, 300, 200)


# -- showing them -----------------------------------------------------------------


def _handler(callback=None) -> BoxHandler:
    settings = AppSettings(QtCore.QSettings())
    return BoxHandler(
        pg.GraphicsView(),
        SimpleNamespace(),
        settings=settings,
        change_other_concept_callback=callback,
    )


def _rect(associations, index=0):
    return SimpleNamespace(
        associations=associations,
        localization_index=index,
        association=associations[index],
        is_selected=True,
        image_width=100,
        image_height=100,
    )


def test_other_boxes_skip_what_the_query_shows() -> None:
    queried = [_assoc("Munida"), _assoc("Munida", x=40)]
    other = _assoc("Farrea", x=60)
    rect = _rect(queried)
    handler = _handler()
    handler.add_annotation(0, rect)

    assert handler.add_other_boxes(rect, [*queried, other], 100, 100) == 1
    assert handler.add_other_boxes(rect, [*queried, other], 100, 100) == 0  # once
    others = [b for b in handler.boxes if b.other]
    assert [b.association for b in others] == [other]
    assert others[0].color == OTHER_BOX_COLOR
    assert others[0].pen.style() == QtCore.Qt.PenStyle.DashLine
    assert others[0].zValue() < next(b for b in handler.boxes if not b.other).zValue()
    assert handler.has_other_boxes()


def test_selecting_another_tile_of_the_frame_keeps_the_other_boxes() -> None:
    queried = [_assoc("Munida"), _assoc("Munida", x=40)]
    other = _assoc("Farrea", x=60)
    handler = _handler()
    handler.add_annotation(0, _rect(queried, 0))
    handler.add_other_boxes(_rect(queried, 0), [other], 100, 100)

    second = _rect(queried, 1)
    assert handler.retarget_annotations_for_same_source(second) is True
    assert sum(b.other for b in handler.boxes) == 1
    assert all(b.rect_widget is second for b in handler.boxes)


def test_resized_other_box_is_saved_with_the_rest() -> None:
    other = _assoc("Farrea", x=60)
    rect = _rect([_assoc("Munida")])
    handler = _handler()
    handler.add_annotation(0, rect)
    handler.add_other_boxes(rect, [other], 100, 100)
    box = next(b for b in handler.boxes if b.other)

    box.setSize([30, 25])
    box.update_association_box()  # (what sigRegionChangeFinished runs)

    assert handler.get_dirty_associations() == [other]
    assert (other.width, other.height) == (30, 25)
    assert other.dirty_localization


def test_other_box_relabel_from_its_menu() -> None:
    other = _assoc("Farrea", x=60)

    def relabel(assoc):
        assoc.set_verified_concept("Heterochone calyx", None, "lonny")
        return "Heterochone calyx"

    rect = _rect([_assoc("Munida")])
    handler = _handler(relabel)
    handler.add_annotation(0, rect)
    handler.add_other_boxes(rect, [other], 100, 100)
    box = next(b for b in handler.boxes if b.other)

    assert [a.text() for a in box._menu.actions()] == ["Edit label..."]
    box._do_change_other_concept()

    assert box.dirty and box.label == "Heterochone calyx"
    assert other.concept == "Heterochone calyx" and other.verifier == "lonny"
    assert handler.get_dirty_associations() == [other]


def test_cancelled_relabel_changes_nothing() -> None:
    other = _assoc("Farrea", x=60)
    rect = _rect([_assoc("Munida")])
    handler = _handler(lambda assoc: None)
    handler.add_annotation(0, rect)
    handler.add_other_boxes(rect, [other], 100, 100)
    box = next(b for b in handler.boxes if b.other)
    box._do_change_other_concept()
    assert not box.dirty and handler.get_dirty_associations() == []


# -- fetched on a worker, dropped if the view moved on ------------------------------


class _InlinePool:
    def start(self, worker) -> None:
        worker.run()


class _Handler:
    def __init__(self) -> None:
        self.added = []

    def add_other_boxes(self, rect, associations, height, width) -> int:
        self.added.append((rect, associations, height, width))
        return len(associations)


def _frame_rect(url):
    return SimpleNamespace(
        source_url=url,
        elapsed_time_millis=None,
        scale_x=1.0,
        scale_y=1.0,
        association=SimpleNamespace(uuid="u"),
    )


def _coordinator(selected, show=True):
    handler = _Handler()
    loaded = []
    boxes = [_assoc("Farrea")]

    def loader(rect):
        loaded.append(rect)
        return boxes

    coordinator = DetailPaneCoordinator(
        box_handler_getter=lambda: handler,
        selected_rect_getter=lambda: selected[0],
        thread_pool_getter=lambda: _InlinePool(),
        frame_boxes_loader=loader,
        show_other_boxes_getter=lambda: show,
    )
    return coordinator, handler, loaded, boxes


def test_other_boxes_are_added_for_the_shown_frame() -> None:
    rect = _frame_rect("http://a")
    coordinator, handler, loaded, boxes = _coordinator([rect])
    coordinator._detail_request_generation = 3
    coordinator._load_other_boxes(rect, 3, 100, 200)
    assert loaded == [rect]
    assert handler.added == [(rect, boxes, 100, 200)]


def test_other_boxes_for_an_old_request_or_frame_are_dropped() -> None:
    rect = _frame_rect("http://a")
    selected = [rect]
    coordinator, handler, _loaded, _boxes = _coordinator(selected)

    coordinator._detail_request_generation = 4  # a newer load started
    coordinator._load_other_boxes(rect, 3, 100, 200)
    assert handler.added == []

    selected[0] = _frame_rect("http://b")  # another frame selected
    coordinator._load_other_boxes(rect, 4, 100, 200)
    assert handler.added == []


def test_other_boxes_off_in_settings_fetches_nothing() -> None:
    rect = _frame_rect("http://a")
    coordinator, handler, loaded, _boxes = _coordinator([rect], show=False)
    coordinator._load_other_boxes(rect, 0, 100, 200)
    assert loaded == [] and handler.added == []


def test_other_box_is_locked_until_clicked() -> None:
    a, b = _assoc("Farrea", x=40), _assoc("Porifera", x=70)
    rect = _rect([_assoc("Munida")])
    handler = _handler()
    handler.add_annotation(0, rect)
    handler.add_other_boxes(rect, [a, b], 100, 100)
    query_box = next(x for x in handler.boxes if not x.other)
    first, second = [x for x in handler.boxes if x.other]

    def shown(box):
        return [h.isVisible() for h in box.getHandles()]

    assert not any(shown(first)) and not any(shown(second))
    assert not first.editable and not first.resizable and not second.editable
    assert all(shown(query_box)) and query_box.editable

    first._activate()
    assert all(shown(first)) and not any(shown(second))
    assert first.editable and first.resizable and not second.editable
    second._activate()
    assert not any(shown(first)) and all(shown(second))
    assert not first.editable and not first.resizable and second.editable
    assert all(shown(query_box))


class _Drag:
    """The parts of pyqtgraph's MouseDragEvent that ROI.mouseDragEvent reads."""

    def __init__(self, modifiers=QtCore.Qt.KeyboardModifier.NoModifier):
        self._mods, self.accepted = modifiers, None

    def isStart(self):
        return True

    def isFinish(self):
        return False

    def button(self):
        return QtCore.Qt.MouseButton.LeftButton

    def modifiers(self):
        return self._mods

    def buttonDownPos(self, *_):
        return QtCore.QPointF(1, 1)

    def pos(self):
        return QtCore.QPointF(1, 1)

    def accept(self):
        self.accepted = True

    def ignore(self):
        self.accepted = False


def test_drag_on_a_locked_other_box_is_left_to_the_view() -> None:
    rect = _rect([_assoc("Munida")])
    handler = _handler()
    handler.add_annotation(0, rect)
    handler.add_other_boxes(rect, [_assoc("Farrea", x=60)], 100, 100)
    box = next(b for b in handler.boxes if b.other)

    for mods in (
        QtCore.Qt.KeyboardModifier.NoModifier,
        QtCore.Qt.KeyboardModifier.ControlModifier,
    ):
        drag = _Drag(mods)
        box.mouseDragEvent(drag)
        assert drag.accepted is False  # not taken: the view pans

    box._activate()
    drag = _Drag()
    box.mouseDragEvent(drag)
    assert drag.accepted is True


def test_boxes_rebind_to_the_decoded_frame_size() -> None:
    from vars_gridview.ui.coordinators.detail_pane_coordinator import rebind_to_decoded

    a, b = _assoc("Munida", x=10), _assoc("Farrea", x=50)  # bound to 100x100
    refreshed = []
    rect = SimpleNamespace(
        associations=[a, b],
        association=a,
        request_roi_refresh=lambda: refreshed.append(True),
        set_tile_frame=lambda frame: setattr(rect, "tile_frame", frame),
    )
    sibling = SimpleNamespace(
        association=b,
        request_roi_refresh=lambda: refreshed.append("sibling"),
        set_tile_frame=lambda frame: setattr(sibling, "tile_frame", frame),
    )
    elsewhere = SimpleNamespace(association=_assoc("Munida"))  # another frame
    tiles = [rect, sibling, elsewhere]
    assert not rebind_to_decoded(rect, 100, 100, tiles)
    assert rebind_to_decoded(rect, 200, 100, tiles)
    assert a.frame == FrameSize(200, 100) and refreshed == [True, "sibling"]
    assert rect.tile_frame == sibling.tile_frame == FrameSize(200, 100)
    assert a.box == (20, 10, 60, 30)  # same place on the frame, new pixels


def test_reload_moves_and_drops_detail_boxes_without_writing_back() -> None:
    from vars_gridview.lib.annotation.localization import LocalizationRecord

    kept, reloaded, gone = _assoc("Munida"), _assoc("Munida", x=40), _assoc("Farrea")
    handler = _handler()
    handler.add_annotation(0, _rect([kept, reloaded, gone]))
    reloaded.apply_server_record(
        LocalizationRecord.model_validate(
            {**reloaded.record.model_dump(), "x": 0.5, "y": 0.6, "truncated": True}
        )
    )

    handler.sync_from_models([reloaded], [gone])

    assert [b.association for b in handler.boxes] == [kept, reloaded]
    box = handler.boxes[1]
    assert box.get_box() == [50, 60, 20, 20]
    assert not box.dirty and not reloaded.dirty  # no edit recorded
    assert "truncated" in box.label


def test_dragging_a_near_edge_box_does_not_mark_it_truncated() -> None:
    # Right edge at 99.4 px of a 100 px frame: its crop reaches 100.
    near = _assoc("Munida", x=79.4)
    handler = _handler()
    handler.add_annotation(0, _rect([near]))
    (box,) = handler.boxes
    assert box.get_box()[0] == pytest.approx(79.4)  # drawn exactly, not at the crop

    x, y, _w, _h = box.get_box()
    box.setPos([x, y + 20])  # moved down only (finish=True writes the model)

    assert near.y == 30 and not near.truncated
