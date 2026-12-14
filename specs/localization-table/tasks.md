# Localizations table port: tasks

Design: [design.md](design.md)

Each task: the criteria it satisfies and the command that proves it. Every task also ends with the
repo check passing (`uv run ruff check . && uv run pytest -q -x`) and one conventional commit.
`[P]` marks tasks independent of the ones before them (safe for a parallel worktree).
The app may not run against VARS between tasks 5 and 15; each commit still passes the check.

## Foundation (Qt-free)
- [x] 1. `lib/annotation/coordinates.py`: `NormalizedBox`, `PixelBox`, `from_pixels` (edge snap,
  clamp, validate), `to_pixels`, `crop_region` (floor/ceil edges, 1e-6 integer snap, clamp, 1 px
  minimum). Cases from the companion doc (15/22, 13/23, 31/39, flush edges, 10x10 corner box).
  (R2.4, R2.5). Proof: `uv run pytest tests/test_coordinates.py -q`
- [x] 2. [P] Clients: Annosaurus `get/put/delete_localization`, `localization_query_count/download`,
  `fast_images_by_video_reference` (+ count, paging), `imaged_moment_by_image_reference`;
  vampire-squid `media_by_video_reference`, `media_by_video_sequence`, `video_sequences_by_camera`.
  JSON bodies; 409 body exposed to callers. (supports R1.1, R1.3, R1.7, R3.1, R6.1). Proof:
  `uv run pytest tests/test_m3_client.py -q`
- [x] 3. `lib/annotation/localization.py`: `LocalizationRecord` (wire model, `to_payload`, UTC
  ISO-8601 timestamps) and `BoundingBoxLocalization` (frame binding and rebind, derived pixels, typed
  accessors, mutators with dirty flags, injected clock, `part` "self" -> None, `info()`, automatic
  truncation). Needs 1. (R2.3, R3.2, R3.5-R3.8, R4.4, R8.2). Proof:
  `uv run pytest tests/test_localization_model.py -q`

## Reading
- [x] 4. `services/media_catalog.py`: cached video media and images per video reference;
  `choose_image` (PNG, area, UUID); sequence/camera -> video reference UUIDs; image reference ->
  imaged moment. Needs 2. (R1.3, R1.7, R2.1, R2.2). Proof: `uv run pytest tests/test_media_catalog.py -q`
- [x] 5. [P] `services/localization_query.py`: `LocalizationRow` (moved out of `ui/`), narrow
  select, `bounding_box` constraint, `rewrite_constraints`, `LocalizationQueryClient` adapter;
  `split_query` keyed on `localization_uuid`. Needs 2. The controller's query path (request,
  rewrite in the count worker, adapter, empty result when nothing can match) moved here from task
  7, because the split keys and the controller's columns change together. (R1.1, R1.3, R1.4,
  R1.5, R1.7, R10.2). Proof:
  `uv run pytest tests/test_localization_query.py tests/test_long_query_lists.py -q`
- [x] 6. `LocalizationStore`: models from rows + catalog, groups per (moment, chosen image or None),
  frame binding, non-bounding-box rows skipped (the query only asks for `bounding_box`);
  `mosaic_pipeline` enriches rows from the session `MediaCatalog`; the old `Row` model and
  its parse tests are replaced by `LocalizationRow`. Needs 3, 4, 5.
  (R1.2, R1.6, R2.1-R2.3). Proof:
  `uv run pytest tests/test_localization_store.py tests/test_mosaic_pipeline.py -q`
- [x] 7. Query dialog and wiring: attach `MediaCatalog` as the controller's resolver at sign-in;
  show the named 404 error; filters on typed columns; "Localization UUID"; image reference filter
  via the catalog. Needs 6. (R1.1, R1.3, R1.4, R10.2). Proof:
  `uv run pytest tests/test_query_controller.py tests/test_query_filters.py tests/test_localization_query.py -q`

## Writing
- [x] 8. [P] `AnnotationService`: `SaveOutcome`; observation PUT for concept; localization PUT
  with full record and token; 200 applies the response, 409 applies `current`, 404 marks gone;
  `delete_localization`; `observation_dependents`. Needs 2, 3. (R3.1-R3.4, R3.9, R5.1, R5.3, R6.1).
  Proof: `uv run pytest tests/test_annotation_service.py -q`
- [x] 9. `AnnotationController` and save coordinators: collect outcomes, `localizations_reloaded`
  once per operation, bulk truncated/difficult actions, delete planning counts localizations; dirty
  and shutdown saves return outcomes; `MainWindow` refreshes tiles and shows one notice. Needs 8.
  (R4.2, R5.1-R5.3, R6.2). Proof:
  `uv run pytest tests/test_annotation_controller.py tests/test_dirty_association_save.py tests/test_mosaic_tile_reuse.py -q`
- [x] 10. [P] Other boxes: `load_frame_boxes` reads `observations[].localizations[]`; overlay
  edits save through task 8; dead `LocalizationLoader` removed. Needs 3. (R1.6, R7.1, R7.2).
  Proof: `uv run pytest tests/test_other_frame_boxes.py -q`

## Media, editor and UI
- [x] 11. ROI loading and editor: crops from the bound pixel box (Skimmer and Beholder, proxy
  scaling unchanged); rebind on decode in the detail view; editor calls `set_pixel_box`; Sharktopoda
  uses video-size pixels. Needs 6. (R2.3, R3.1, R4.4). Proof:
  `uv run pytest tests/test_roi_loader.py tests/test_roi_service.py tests/test_embedding_validity.py tests/test_tile_render.py tests/test_other_frame_boxes.py tests/test_sharktopoda_pixels.py -q`
- [x] 12. Framegrab/video toggle in the detail view: widget spec carries the video alternate when a
  framegrab is shown; toggle rebinds the frame. Needs 11. (R2.6). Proof:
  `uv run pytest tests/test_roi_loader.py tests/test_detail_pane_coordinator.py -q` plus a manual check (demo data, dark theme)
  (manual check still to do: needs the app against localization data). Tiles crop against their
  own media so the boxes can be bound to the video frame while it is shown.
- [x] 13. [P] UI fields: truncated/difficult badges and menu items, hide toggles, typed info panel,
  sorts on typed fields and bound pixels, confidence 0-1 without the percent heuristic. Needs 3.
  (R4.1, R4.3, R8.1-R8.3). Proof:
  `uv run pytest tests/test_confidence_filter.py tests/test_sort_methods.py tests/test_tile_delete_action.py -q`
  plus a manual check (dark theme; still to do). Tile badges are T and D at the right of the
  label; the detail view label reads e.g. "Pyrosoma (truncated)"; the tile menu toggles both
  flags on the selection.
- [x] 14. [P] Similarity: `BoxQuery` and global-similarity `fetch_all` from localization rows and
  bound pixels; Qdrant untouched. Needs 5, 6. (R9.1, R9.2). Proof:
  `uv run pytest tests/test_stored_embedding_fetch.py tests/test_global_similarity.py -q`

## Wrap-up
- [ ] 15. Remove the legacy path: `association.py`, association box client methods, unused
  `query`/`create_*`, `get_observation_bounding_box_association_uuids`; source scan test for
  `"bounding box"`. Needs 7-14. (R10.1). Proof: `uv run pytest tests/test_no_legacy_boxes.py -q`
  and the full check
- [ ] 16. Docs: README/user docs (localizations, truncated/difficult, media toggle, conflict
  notice), AGENTS.md gotchas (normalized model, framegrab rule, token), CHANGELOG via the
  `feat!`/`BREAKING CHANGE` footer on the last commit; manual end-to-end checklist in `pr.md`.
  Proof: full check; docs build if configured
