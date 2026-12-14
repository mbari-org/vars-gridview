"""Coordinate async detail-pane image loading and overlay rendering."""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING

import cv2
import numpy as np
from PyQt6 import QtCore

from vars_gridview.lib.annotation.localization import FrameSize
from vars_gridview.lib.runtime.log import LOGGER
from vars_gridview.lib.runtime.runnables import Worker
from vars_gridview.lib.vision.display_adjust import (
    ColourCorrector,
    DisplayAdjustment,
    brightness_contrast,
    measure_pixels,
)

if TYPE_CHECKING:
    from vars_gridview.lib.annotation.box_handler import BoxHandler
    from vars_gridview.ui.mosaic.rect_widget import DisplayContext, RectWidget


def display_rgb(
    bgr: np.ndarray,
    adjustment: DisplayAdjustment | None,
    corrector: ColourCorrector | None,
    frame_key: object = None,
    params: np.ndarray | None = None,
) -> np.ndarray:
    """*bgr* as shown in the image view (RGB, contiguous): the view
    adjustments that make sense on a whole frame -- colour correction (with
    the frame's own measurement, *params* if given) and brightness/contrast.
    Fringes and sharpening are tile-scale and left out here. Thread-safe;
    on a 4K frame this is hundreds of ms, so it runs on a worker."""
    if adjustment is not None:
        if adjustment.colour_correct and corrector is not None:
            try:
                bgr = corrector.apply(bgr, frame_key, params)
            except Exception as exc:  # noqa: BLE001 -- show the original instead
                LOGGER.error(f"Color correction failed for the image view: {exc}")
        bgr = brightness_contrast(bgr, adjustment.brightness, adjustment.contrast)
    return np.ascontiguousarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))


def rebind_to_decoded(rect, width: int, height: int, tiles=()) -> bool:
    """Bind the boxes of *rect*'s frame to the size the image actually decoded
    at (the catalog's size may be missing or wrong). Their geometry is kept;
    *rect* and those of *tiles* showing a box of the frame are re-cropped.
    Returns whether any changed."""
    frame = FrameSize(width, height)
    changed = [a for a in rect.associations if a.frame != frame]
    if not changed:
        return False
    LOGGER.warning(
        f"Frame of {rect.association.uuid} decoded at {width}x{height}, "
        f"not {changed[0].frame.width}x{changed[0].frame.height}; boxes rebound"
    )
    for association in changed:
        association.rebind_frame(frame)
    ids = {id(a) for a in rect.associations}
    affected = [rect, *(t for t in tiles if t is not rect and id(t.association) in ids)]
    for tile in affected:
        tile.set_tile_frame(frame)
        tile.request_roi_refresh()
    return True


class DetailPaneCoordinator(QtCore.QObject):
    """Own detail pane async image loading and overlay placement."""

    def __init__(
        self,
        *,
        box_handler_getter: Callable[[], BoxHandler | None],
        selected_rect_getter: Callable[[], RectWidget | None],
        display_context_getter: Callable[[], DisplayContext | None] | None = None,
        frame_loaded_callback: Callable[[RectWidget, np.ndarray], None] | None = None,
        thread_pool_getter: Callable[[], QtCore.QThreadPool | None] | None = None,
        frame_boxes_loader: Callable[[RectWidget], list] | None = None,
        show_other_boxes_getter: Callable[[], bool] | None = None,
        video_alternate_callback: Callable[[bool], None] | None = None,
    ) -> None:
        super().__init__()
        # Told whether the selected tile's video frame can be shown instead
        # of its framegrab (to enable the toggle).
        self._video_alternate_callback = video_alternate_callback
        self._video_frame_mode = False
        # The tile whose boxes are bound to its video frame while shown.
        self._rebound_rect: RectWidget | None = None
        # Fetches every box on a tile's frame (network; run on a worker), so
        # the frame's boxes the query didn't return can be shown too.
        self._frame_boxes_loader = frame_boxes_loader
        self._show_other_boxes_getter = show_other_boxes_getter or (lambda: True)
        self._box_handler_getter = box_handler_getter
        self._selected_rect_getter = selected_rect_getter
        self._display_context_getter = display_context_getter or (lambda: None)
        # Given the colour measurement of every real (not placeholder) frame
        # shown that hadn't been measured yet, e.g. so tiles from that frame
        # can use its whole-frame colour correction.
        self._frame_loaded_callback = frame_loaded_callback
        self._thread_pool_getter = thread_pool_getter or (
            QtCore.QThreadPool.globalInstance
        )
        self._detail_request_generation = 0
        self._display_generation = 0
        self._current_detail_image: np.ndarray | None = None
        # The frame as loaded (BGR, unadjusted), to redraw when the view
        # adjustments change.
        self._raw_detail_image: np.ndarray | None = None
        self._raw_detail_rect: RectWidget | None = None
        self._raw_detail_key: object = None

    # -- framegrab / video frame (R2.6) --

    @property
    def video_frame_mode(self) -> bool:
        return self._video_frame_mode

    def set_video_frame_mode(self, on: bool) -> None:
        """Show framegrab tiles' video frames in the image view instead (a
        framegrab may show another instant than the video frame)."""
        if on == self._video_frame_mode:
            return
        self._video_frame_mode = on
        selected = self._selected_rect_getter()
        if selected is not None and selected.has_video_alternate:
            self.show_rect_in_detail_async(selected, needs_autorange=True)

    def _shows_video(self, rect: RectWidget) -> bool:
        return self._video_frame_mode and rect.has_video_alternate

    def _detail_key(self, rect: RectWidget) -> object:
        return rect.video_frame_key if self._shows_video(rect) else rect.frame_key

    def _restore_binding(self) -> None:
        """Bind the boxes shown on a video frame back to their tile's media."""
        rect, self._rebound_rect = self._rebound_rect, None
        if rect is None:
            return
        for association in rect.associations:
            association.rebind_frame(rect.tile_frame)

    def _display_settings(self) -> tuple[DisplayAdjustment | None, object]:
        """The current adjustment and colour corrector, read on the GUI
        thread to hand to a worker."""
        context = self._display_context_getter()
        if context is None:
            return None, None
        return context.adjustment, context.corrector

    def _set_detail_image(self, box_handler: BoxHandler, rgb_image: np.ndarray) -> None:
        # pyqtgraph's ImageItem wraps this buffer via a raw pointer
        # (pyqtgraph.functions.ndarray_to_qimage) and depends on a dynamic
        # `qimage.data = arr` attribute to keep it alive Qt-side. Hold our own
        # strong reference too so that mechanism failing (or a repaint
        # queued against a since-replaced image) can't leave Qt painting from
        # freed memory.
        self._current_detail_image = rgb_image
        box_handler.roi_detail.setImage(rgb_image)

    def _start(self, worker: Worker) -> bool:
        pool = self._thread_pool_getter()
        if pool is None:
            LOGGER.error("Qt thread pool is unavailable; cannot update the image view")
            return False
        pool.start(worker)
        return True

    def refresh_display(self) -> None:
        """Redraw the shown frame after the view adjustments changed (on a
        worker; the view keeps the old rendering until it's ready)."""
        box_handler = self._box_handler_getter()
        if box_handler is None or self._raw_detail_image is None:
            return
        selected = self._selected_rect_getter()
        # Another tile from the same frame reuses the loaded image.
        if selected is None or self._raw_detail_rect is None:
            return
        if self._detail_key(selected) != self._raw_detail_key:
            return
        self._display_generation += 1
        adjustment, corrector = self._display_settings()
        raw = self._raw_detail_image
        worker = Worker(
            self._render_display_worker,
            self._display_generation,
            raw,
            adjustment,
            corrector,
            self._raw_detail_key,
        )
        worker.signals.result.connect(self._on_display_worker_result)
        worker.signals.error.connect(
            lambda err: LOGGER.error(f"Error redrawing the image view: {err[1]}")
        )
        self._start(worker)

    @staticmethod
    def _render_display_worker(
        generation: int,
        raw: np.ndarray,
        adjustment: DisplayAdjustment | None,
        corrector: ColourCorrector | None,
        frame_key: object,
    ):
        return generation, raw, display_rgb(raw, adjustment, corrector, frame_key)

    @QtCore.pyqtSlot(object)
    def _on_display_worker_result(self, payload) -> None:
        generation, raw, rgb = payload
        if generation != self._display_generation or raw is not self._raw_detail_image:
            return
        box_handler = self._box_handler_getter()
        if box_handler is None:
            return
        self._set_detail_image(box_handler, rgb)

    @staticmethod
    def rect_source_key(
        rect: RectWidget,
    ) -> tuple[str | None, int | None, float, float]:
        """Return a stable key for the source frame behind a rect widget."""
        return (
            rect.source_url,
            rect.elapsed_time_millis,
            rect.scale_x,
            rect.scale_y,
        )

    def show_rect_in_detail_async(
        self, rect: RectWidget, needs_autorange: bool
    ) -> None:
        """Load and display the detail image for *rect* off the UI thread."""
        self._detail_request_generation += 1
        generation = self._detail_request_generation
        if self._video_alternate_callback is not None:
            self._video_alternate_callback(rect.has_video_alternate)
        video = self._shows_video(rect)
        if self._rebound_rect is not None and not (
            video and self._rebound_rect.video_frame_key == rect.video_frame_key
        ):
            self._restore_binding()

        def should_cancel() -> bool:
            return generation != self._detail_request_generation

        adjustment, corrector = self._display_settings()
        worker = Worker(
            self._load_detail_image_worker,
            rect,
            generation,
            needs_autorange,
            rect.is_image,
            rect.scale_x,
            rect.scale_y,
            should_cancel,
            adjustment,
            corrector,
            self._detail_key(rect),
            video,
        )
        worker.signals.result.connect(self._on_detail_worker_result)
        worker.signals.error.connect(
            lambda err: LOGGER.error(
                f"Error loading detail image for {rect.association.uuid}: {err[1]}"
            )
        )

        self._start(worker)

    def update_overlays_for_same_source(self, rect: RectWidget) -> bool:
        """Update detail overlays for a same-source selection without image reload."""
        box_handler = self._box_handler_getter()
        if box_handler is None:
            return False
        return box_handler.retarget_annotations_for_same_source(rect)

    @staticmethod
    def _load_detail_image_worker(
        rect: RectWidget,
        generation: int,
        needs_autorange: bool,
        is_image: bool,
        scale_x: float,
        scale_y: float,
        should_cancel: Callable[[], bool],
        adjustment: DisplayAdjustment | None = None,
        corrector: ColourCorrector | None = None,
        frame_key: object = None,
        video: bool = False,
    ):
        """Load the frame and prepare it for display, all off the GUI thread.

        Returns ``(generation, needs_autorange, raw_bgr, display_rgb,
        is_placeholder, frame_params, adjustment, video)``; *frame_params* is
        the frame's colour measurement when it hadn't been measured before,
        and *video* whether it is the video frame shown for a framegrab."""
        if video:
            image = rect.get_video_image(should_cancel=should_cancel)
        else:
            image = rect.get_image(should_cancel=should_cancel)
        if image is None:
            if should_cancel():
                LOGGER.debug(
                    f"Detail image load for {rect.source_url} superseded before completion"
                )
            else:
                LOGGER.error(f"Could not load detail image from {rect.source_url}")
            placeholder = DetailPaneCoordinator._placeholder_image()
            return (
                generation,
                needs_autorange,
                placeholder,
                display_rgb(placeholder, None, None),
                True,
                None,
                adjustment,
                video,
            )

        # RectWidget.get_image has already scaled a proxy frame up to the
        # source resolution the boxes are in; scaling it again here put the
        # boxes in the wrong place on proxy-backed video.
        params = None
        if corrector is not None and not corrector.has_frame(frame_key):
            try:
                params = measure_pixels(image)
            except Exception as exc:  # noqa: BLE001
                LOGGER.error(f"Could not measure frame color: {exc}")
        rgb = display_rgb(image, adjustment, corrector, frame_key, params)
        return generation, needs_autorange, image, rgb, False, params, adjustment, video

    @staticmethod
    def _placeholder_image() -> np.ndarray:
        """Return a visible fallback image for detail-pane load failures."""
        placeholder = np.zeros((720, 1280, 3), dtype=np.uint8)
        cv2.putText(
            placeholder,
            "Image unavailable",
            (40, 120),
            cv2.FONT_HERSHEY_SIMPLEX,
            2.0,
            (220, 220, 220),
            3,
            cv2.LINE_AA,
        )
        return placeholder

    @QtCore.pyqtSlot(object)
    def _on_detail_worker_result(self, payload) -> None:
        (
            generation,
            needs_autorange,
            rect_full_image,
            rgb,
            is_placeholder,
            params,
            adjustment,
            *rest,
        ) = payload
        video = bool(rest and rest[0])
        rect = self._selected_rect_getter()
        if rect is None:
            return
        self._on_rect_detail_ready(
            rect,
            generation,
            needs_autorange,
            rect_full_image,
            is_placeholder,
            rgb=rgb,
            frame_params=params,
            adjustment=adjustment,
            video=video,
        )

    def _on_rect_detail_ready(
        self,
        rect: RectWidget,
        generation: int,
        needs_autorange: bool,
        rect_full_image,
        is_placeholder: bool = False,
        *,
        rgb: np.ndarray | None = None,
        frame_params: np.ndarray | None = None,
        adjustment: DisplayAdjustment | None = None,
        video: bool = False,
    ) -> None:
        """Apply async detail-image result to the ROI detail view if still current."""
        if generation != self._detail_request_generation:
            return
        if self._selected_rect_getter() is not rect:
            return
        source_image_height, source_image_width = rect_full_image.shape[:2]
        if not is_placeholder:
            # Not from the "Image unavailable" placeholder: its 1280x720 would
            # become the box bounds, and dragging a box on a 4K frame would
            # clamp it and save wrong coordinates.
            rect.set_source_image_dimensions(source_image_width, source_image_height)
            if video:
                # Edit on the video frame: bound to it until another image
                # is shown (tiles keep cropping their framegrab).
                frame = FrameSize(source_image_width, source_image_height)
                for association in rect.associations:
                    association.rebind_frame(frame)
                self._rebound_rect = rect

        box_handler = self._box_handler_getter()
        if not is_placeholder and not video:
            # Other tiles of this frame share its boxes: re-crop them too.
            mosaic = getattr(box_handler, "image_mosaic", None)
            all_tiles = getattr(mosaic, "get_all_rect_widgets", None)
            tiles = all_tiles() if all_tiles is not None else ()
            rebind_to_decoded(rect, source_image_width, source_image_height, tiles)
        if box_handler is None:
            return

        if rgb is None:  # (not prepared by the worker)
            current, corrector = self._display_settings()
            rgb = display_rgb(
                rect_full_image,
                None if is_placeholder else current,
                corrector,
                rect.video_frame_key if video else rect.frame_key,
            )
            adjustment = current
        # Any refresh_display in flight was for the previous image.
        self._display_generation += 1
        if is_placeholder:
            self._raw_detail_image = None
            self._raw_detail_rect = None
            self._raw_detail_key = None
            self._set_detail_image(box_handler, rgb)
        else:
            self._raw_detail_image = rect_full_image
            self._raw_detail_rect = rect
            self._raw_detail_key = rect.video_frame_key if video else rect.frame_key
            # A video frame's color is not the tiles' (they show the framegrab).
            if (
                self._frame_loaded_callback is not None
                and frame_params is not None
                and not video
            ):
                try:
                    self._frame_loaded_callback(rect, frame_params)
                except Exception as exc:  # noqa: BLE001
                    LOGGER.error(f"Frame-loaded callback failed: {exc}")
            self._set_detail_image(box_handler, rgb)
            current, _corrector = self._display_settings()
            if current != adjustment:
                # The view settings changed while the frame was loading.
                self.refresh_display()
        if needs_autorange:
            box_handler.view_box.autoRange()

        if is_placeholder:
            return  # no editable boxes over a missing image

        box_handler.add_annotation(
            rect.localization_index,
            rect,
            image_height=source_image_height,
            image_width=source_image_width,
        )
        self._load_other_boxes(
            rect, generation, source_image_height, source_image_width
        )

    def _load_other_boxes(
        self, rect: RectWidget, generation: int, height: int, width: int
    ) -> None:
        """Fetch the frame's other boxes (those the query didn't return) on a
        worker and add them when they arrive, if the frame is still shown."""
        if self._frame_boxes_loader is None or not self._show_other_boxes_getter():
            return
        loader = self._frame_boxes_loader
        worker = Worker(lambda: (generation, rect, height, width, loader(rect)))
        worker.signals.result.connect(self._on_other_boxes_ready)
        worker.signals.error.connect(
            lambda err: LOGGER.error(
                f"Could not load the frame's other boxes for {rect.association.uuid}: {err[1]}"
            )
        )
        self._start(worker)

    @QtCore.pyqtSlot(object)
    def _on_other_boxes_ready(self, payload) -> None:
        generation, rect, height, width, associations = payload
        if generation != self._detail_request_generation or not associations:
            return
        selected = self._selected_rect_getter()
        if selected is None or self.rect_source_key(selected) != self.rect_source_key(
            rect
        ):
            return
        box_handler = self._box_handler_getter()
        if box_handler is None:
            return
        # Another tile of the same frame may be selected by now; the boxes
        # belong to the frame, so attach them to whichever is.
        n = box_handler.add_other_boxes(selected, associations, height, width)
        LOGGER.debug(f"Showing {n} other boxes on the frame")
