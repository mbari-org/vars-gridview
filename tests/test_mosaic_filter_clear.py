"""Filtering the grid by label and then clearing the filter shows every tile
again (in mbariml's review this once left the grid on the filtered list)."""

from __future__ import annotations

from types import SimpleNamespace

from PyQt6 import QtCore, QtWidgets

from vars_gridview.ui.mosaic.mosaic_view import MosaicView, MosaicVisibilityFilters

_APP = QtWidgets.QApplication.instance() or QtWidgets.QApplication([])


class _Tile(QtWidgets.QGraphicsWidget):
    def __init__(self, label: str) -> None:
        super().__init__()
        self.association = SimpleNamespace(text_label=label, verified=False)
        self.setMinimumSize(QtCore.QSizeF(100, 100))
        self.setMaximumSize(QtCore.QSizeF(100, 100))
        self.resize(100, 100)

    def boundingRect(self) -> QtCore.QRectF:  # Qt override
        return QtCore.QRectF(0, 0, 100, 100)


def _show(view: MosaicView, tiles: list, label: str | None) -> list:
    visible = view.apply_filters(
        all_widgets=tiles, filters=MosaicVisibilityFilters(label=label)
    ).visible
    view.render(all_widgets=tiles, visible_widgets=visible)
    return [t for t in tiles if t.isVisible()]


def test_clearing_a_label_filter_shows_every_tile() -> None:
    graphics_view = QtWidgets.QGraphicsView()
    graphics_view.resize(450, 450)
    view = MosaicView(graphics_view)
    tiles = [_Tile("Munida") for _ in range(3)] + [_Tile("Liparidae") for _ in range(9)]

    assert len(_show(view, tiles, None)) == 12
    filtered = _show(view, tiles, "Munida")
    assert [t.association.text_label for t in filtered] == ["Munida"] * 3
    assert len(_show(view, tiles, None)) == 12
    assert view._layout.count() == 12
