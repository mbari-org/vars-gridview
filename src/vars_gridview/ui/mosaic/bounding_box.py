"""Bounding-box overlay widget rendered on top of a pyqtgraph ``ViewBox``."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
import pyqtgraph as pg
from PyQt6 import QtCore, QtGui, QtWidgets

from vars_gridview.lib.annotation.coordinates import CoordinateError
from vars_gridview.lib.annotation.localization import BoundingBoxLocalization
from vars_gridview.lib.runtime.log import LOGGER

if TYPE_CHECKING:
    from vars_gridview.ui.mosaic.image_mosaic import ImageMosaic
    from vars_gridview.ui.mosaic.rect_widget import RectWidget


# Boxes on the frame that the query didn't return ("other boxes"): grey,
# dashed, thinner than the query's boxes and drawn under them.
OTHER_BOX_COLOR = (165, 165, 165)
OTHER_BOX_WIDTH = 2
OTHER_BOX_Z = 5  # query boxes keep pyqtgraph's ROI default (10)


class BoundingBox(pg.RectROI):
    """
    A class to represent a bounding box in an image.

    Attributes:
        view (pg.ViewBox): The view box to which the bounding box is added.
        pos (tuple): The position of the bounding box.
        size (tuple): The size of the bounding box.
        rect (RectWidget): The ROI widget tied to this bounding box.
        association (BoundingBoxLocalization): The bounding box association tied to this bounding box.
        image_mosaic (ImageMosaic): The image mosaic widget.
        color (tuple): The color of the bounding box. Default is red.
        label (str): The label of the bounding box. Default is "ROI".
    """

    def __init__(
        self,
        view: pg.ViewBox,
        pos: tuple[float, float],
        size: tuple[float, float],
        rect_widget: RectWidget,
        association: BoundingBoxLocalization,
        image_mosaic: ImageMosaic,
        max_bounds: QtCore.QRectF | None = None,
        change_concept_callback=None,
        change_part_callback=None,
        delete_callback=None,
        color: tuple[int, int, int] = (255, 0, 0),
        label: str = "ROI",
        other: bool = False,
        change_other_concept_callback=None,
        activated_callback=None,
    ) -> None:
        """Construct a bounding-box overlay.

        Args:
            view: The pyqtgraph ``ViewBox`` to which the box is added.
            pos: ``(x, y)`` position of the box origin, in image pixel space.
            size: ``(width, height)`` of the box, in image pixel space.
            rect_widget: The :class:`~vars_gridview.ui.mosaic.rect_widget.RectWidget`
                backing this box in the mosaic.
            association: Underlying :class:`~vars_gridview.lib.annotation.localization.BoundingBoxLocalization`.
            image_mosaic: The controlling :class:`~vars_gridview.ui.mosaic.image_mosaic.ImageMosaic`.
            max_bounds: Optional rectangle (image bounds) the box may not be
                dragged or resized outside of.
            change_concept_callback: Optional callback for concept changes.
            change_part_callback: Optional callback for part changes.
            delete_callback: Optional callback for deletion.
            color: RGB fill colour for the box pen. Defaults to red.
            label: Display label. Defaults to ``"ROI"``.
            other: The box is one of the frame's boxes the query didn't return
                (shown gray and dashed, under the query's boxes). Once clicked
                it can be moved, resized and relabeled, but it has no tile in
                the mosaic, so clicking it selects nothing.
            change_other_concept_callback: For an *other* box, called as
                ``(association) -> concept|None``; it asks for the concept and
                sets it on the association (saved with the next save).
            activated_callback: For an *other* box, called as ``(box)`` when
                it is clicked. Other boxes can be moved or resized only once
                clicked (see :meth:`set_editable`): a frame can have ~100 of
                them, so a drag that starts on one while panning must pan, not
                move a box that is then saved to VARS; and eight handles each
                buried the small ones. The callback locks the one clicked
                before.
        """
        if other:
            color = OTHER_BOX_COLOR
        pg.RectROI.__init__(
            self,
            pos,
            size,
            pen=pg.mkPen(
                color,
                width=OTHER_BOX_WIDTH if other else 3,
                style=QtCore.Qt.PenStyle.DashLine,
            ),
            invertible=True,
            rotatable=False,
            removable=False,
            sideScalers=True,
            maxBounds=max_bounds,
        )
        self.other = other
        self.association = association
        self.rect_widget = rect_widget
        self.image_mosaic = image_mosaic
        self._change_concept_callback = change_concept_callback
        self._change_part_callback = change_part_callback
        self._delete_callback = delete_callback
        self._change_other_concept_callback = change_other_concept_callback
        self._activated_callback = activated_callback

        # GUI things. RectROI.__init__ (with sideScalers=True) already adds
        # scale handles at the top-right corner and the top/right edge
        # midpoints; fill in the remaining corner and edge midpoints so all
        # four corners and edges can be dragged independently.
        self.addScaleHandle([1, 0], [0, 1])
        self.addScaleHandle([0, 1], [1, 0])
        self.addScaleHandle([0, 0], [1, 1])
        self.addScaleHandle([0, 0.5], [1, 0.5])
        self.addScaleHandle([0.5, 0], [0.5, 1])
        self.addTranslateHandle([0.5, 0.5])
        if other:
            self.set_editable(False)

        self.label = label
        self.color = color
        self.textItem = None

        self.view = view
        if other:
            self.setZValue(OTHER_BOX_Z)
        self.view.addItem(self)
        self.draw_name()

        self.dirty = False

        self._menu = QtWidgets.QMenu()
        self._setup_menu()

        self.setAcceptedMouseButtons(QtCore.Qt.MouseButton.LeftButton)

        self._connect()

    def _connect(self) -> None:
        """
        Connect signals and slots.

        The slots below close over ``self``, a reference cycle that only
        Python's cyclic GC can break, and a GC-driven teardown racing Qt's own
        can segfault (pyqtgraph#1628). ``remove()`` therefore disconnects them
        and hands the items to Qt's ``deleteLater``, so the C++ objects are
        destroyed on the GUI thread whenever Python frees the wrappers.

        The connections are kept so ``remove()`` can undo exactly these. A
        bare ``self.disconnect()`` also cut Qt's internal ``destroyed``
        connection, which Qt warns about once per box ("wildcard call
        disconnects from destroyed signal of BoundingBox").
        """
        self._connections = [
            (self.sigRemoveRequested, lambda _: self.remove()),
            (self.sigRegionChanged, self.draw_name),
            (self.sigRegionChanged, self._dirty),
            (self.sigRegionChangeFinished, self.update_association_box),
        ]
        if self.other:  # no tile to select: clicking shows its handles
            self._connections.append((self.sigClicked, lambda *_: self._activate()))
        else:
            self._connections.append(
                (
                    self.sigClicked,
                    lambda _, ev: self.rect_widget.clicked.emit(self.rect_widget, ev),
                )
            )
        for signal, slot in self._connections:
            signal.connect(slot)

    def set_editable(self, editable: bool) -> None:
        """Let the box be moved and resized, or not.

        Locked, its handles are hidden (hidden items get no mouse events) and
        a drag that starts on it isn't taken (pyqtgraph's ROI checks
        ``translatable`` / ``resizable``), so it falls through to the view,
        which pans. Clicks still reach the box.
        """
        self.translatable = editable
        self.resizable = editable
        for handle in self.getHandles():
            handle.setVisible(editable)

    @property
    def editable(self) -> bool:
        return self.translatable

    def _activate(self) -> None:
        """An other box was clicked: make it editable (and let the handler
        lock the box clicked before)."""
        self.set_editable(True)
        if self._activated_callback is not None:
            self._activated_callback(self)

    def _disconnect(self) -> None:
        """Undo the connections made in :meth:`_connect`, and only those."""
        connections, self._connections = self._connections, []
        for signal, slot in connections:
            try:
                signal.disconnect(slot)
            except (TypeError, RuntimeError):
                pass  # already disconnected

    def _setup_menu(self) -> None:
        """
        Set up the context menu for the bounding box.
        """
        if self.other:
            self._menu.addAction("Edit label...", self._do_change_other_concept)
            return
        self._menu.addAction("Change concept", self._do_change_concept)
        self._menu.addAction("Change part", self._do_change_part)
        self._menu.addSeparator()
        self._menu.addAction("Delete", self._do_delete)

    def contextMenuEvent(self, ev: QtGui.QContextMenuEvent) -> None:
        """
        Show the context menu.

        Args:
            ev (QtGui.QContextMenuEvent): The context menu event.
        """
        self._menu.popup(ev.screenPos())

    def _do_delete(self) -> None:
        """
        Delete the bounding box (clicked from context menu).
        """
        if self._delete_callback is not None:
            self._delete_callback(self.rect_widget)
            return
        LOGGER.error("Delete callback is not configured for BoundingBox context action")

    def _do_change_concept(self) -> None:
        """
        Change the concept of the bounding box (clicked from context menu).
        """
        if self._change_concept_callback is not None:
            concept = self._change_concept_callback(
                self.rect_widget,
                self.association.concept,
            )
            if concept:
                self.image_mosaic.select(self.rect_widget)
            return
        LOGGER.error(
            "Concept-change callback is not configured for BoundingBox context action"
        )

    def _do_change_other_concept(self) -> None:
        """Relabel an other box (context menu). Saved with the next save,
        like a resize."""
        if self._change_other_concept_callback is None:
            LOGGER.error("Concept-change callback is not configured for other boxes")
            return
        if self._change_other_concept_callback(self.association):
            self.dirty = True
            self.update_label()

    def _do_change_part(self) -> None:
        """
        Change the part of the bounding box (clicked from context menu).
        """
        if self._change_part_callback is not None:
            part = self._change_part_callback(
                self.rect_widget,
                self.association.part,
            )
            if part:
                self.image_mosaic.select(self.rect_widget)
            return
        LOGGER.error(
            "Part-change callback is not configured for BoundingBox context action"
        )

    @property
    def is_selected(self) -> bool:
        """
        bool: Whether the bounding box is selected.
        """
        return self.rect_widget.is_selected

    def _dirty(self) -> None:
        """
        Mark the bounding box as dirty (modified).
        """
        self.dirty = True

    def update_association_box(self) -> None:
        """
        Update the bounding box association's coordinates with the current bounding box coordinates.
        """
        x, y, w, h = self.get_box()
        try:
            self.association.set_pixel_box(x, y, w, h)
        except CoordinateError as exc:  # dragged wholly off the frame
            LOGGER.warning(f"Box {self.association.uuid} not moved: {exc}")
            return
        if self.other:
            return  # no tile shows it
        # The box dragged may belong to another tile of this frame than the
        # one clicked: refresh the tile(s) actually showing it.
        refresh = getattr(self.image_mosaic, "refresh_tiles_for_association", None)
        if refresh is None or not refresh(self.association):
            self.rect_widget.request_roi_refresh()

    def update_label(self) -> None:
        """
        Update the label of the bounding box.
        """
        self.label = self.association.flagged_label
        self.draw_name()

    def remove(self) -> None:
        """
        Remove the bounding box from the view.
        """
        self._disconnect()
        self.view.removeItem(self.textItem)
        self.view.removeItem(self)
        # removeItem hands ownership back to Python; left to the garbage
        # collector, the items (and their handles' menus) can be destroyed at
        # an arbitrary time on an arbitrary thread -- the pyqtgraph segfault
        # this module's docstring mentions. Let Qt delete them on its loop.
        self.textItem.deleteLater()
        self.deleteLater()

    def get_box(self) -> list[float]:
        """Return ``[x, y, width, height]`` coordinates of the bounding box, in
        top-left-origin, y-down image pixel space."""
        x, y = self.pos()
        w, h = self.size()

        # Scale handles are invertible, so dragging one past the opposite
        # edge/corner can leave width and/or height negative; normalize back
        # to a canonical top-left origin with positive width/height.
        if w < 0:
            x = x + w
        if h < 0:
            y = y + h

        # Exact: the model quantizes, so an edge not dragged keeps its place.
        return [float(x), float(y), float(np.abs(w)), float(np.abs(h))]

    @QtCore.pyqtSlot()
    def draw_name(self) -> None:
        """
        Draw the label of the bounding box on the image.
        """
        roiSize = self.size()
        w = roiSize[0]
        h = roiSize[1]
        if w < 0:
            x = self.pos().x() - np.abs(w)
        else:
            x = self.pos().x()
        if h < 0:
            y = self.pos().y() - np.abs(h)
        else:
            y = self.pos().y()

        if self.textItem is None:
            self.textItem = pg.TextItem(
                text=self.label,
                color=(225, 225, 225) if self.other else (255, 255, 255),
                fill=(60, 60, 60, 150) if self.other else (70, 70, 70),
                anchor=(0, 1),
            )
            self.textItem.setPos(x, y)
            self.view.addItem(self.textItem)
        else:
            self.textItem.setText(self.label)
            self.textItem.setPos(x, y)
