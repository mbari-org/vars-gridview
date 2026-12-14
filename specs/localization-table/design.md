# Localizations table port: design

Requirements: [requirements.md](requirements.md)  ·  ADR: [0001](../../docs/adr/0001-normalized-localizations-bound-to-displayed-media.md)  ·  Status: draft

## Overview
A box becomes a `BoundingBoxLocalization`: the typed Annosaurus localization record (normalized
geometry is the source of truth) plus the observation it belongs to and a **frame binding**, the
pixel size of the media it is shown on. Everything downstream that works in pixels (crops, the
detail editor, sorts, Sharktopoda, the Qdrant box check) keeps reading pixel properties, which are
derived from the binding with the Annosaurus edge-quantization rules. Reads go through a narrow,
paged query on `/v1/localizations/query/*`; video metadata and image references come from targeted,
session-cached calls (`MediaCatalog`) instead of columns joined into every row. Writes become one
`PUT` of the full record per box (plus the existing observation `PUT` for concept changes), with the
read `last_updated_time` as a stale-write token; a `409` replaces the local box with the server's
row and is reported once per operation. All new logic lives in Qt-free `lib/` and `services/`
modules so `feat/web` can reuse it.

## Affected components
| Component | Change | mbari-kg id |
| --- | --- | --- |
| `lib/annotation/coordinates.py` (new) | Normalized box, pixel conversion, edge quantization, snapping (pure) | vars-gridview |
| `lib/annotation/localization.py` (new; replaces `association.py`) | `LocalizationRecord` (wire model) and `BoundingBoxLocalization` (domain model, dirty state, frame binding) | vars-gridview |
| `lib/m3/clients.py` | Annosaurus: localization get/put/delete, localization query count/download, fast images by video reference, imaged moment by image reference. Vampire-squid: media by video reference, media by sequence name, sequences by camera. Remove association create/update/delete, `query` | annosaurus, vampire-squid |
| `lib/m3/split_query.py` | Key on `localization_uuid` only; client parameter is any `QueryClient` (used with the localization adapter) | vars-gridview |
| `services/localization_query.py` (new) | Builds the narrow `QueryRequest`, rewrites constraints the view lacks, `LocalizationQueryClient` adapter, `LocalizationRow` parse model (moved out of `ui/`) | annosaurus |
| `services/media_catalog.py` (new) | Session caches of video media and images per video reference; constraint resolution; framegrab choice (R2.2) | annosaurus, vampire-squid |
| `services/localization_store.py` | Build models from `LocalizationRow` + `MediaCatalog`; group per `(moment, chosen image or None)`; bind frames | vars-gridview |
| `services/annotation_service.py` | `push_changes` returns a `SaveOutcome`; localization PUT/DELETE; conflict and gone handling; observation dependents for delete planning | annosaurus |
| `services/localization_loader.py` | `load_frame_boxes` reads `observations[].localizations[]`; dead `LocalizationLoader` class removed | annosaurus |
| `services/roi_loader.py`, `services/roi_service.py` | Crops from the bound pixel box; the spec keeps the video source next to the framegrab. The tile holds its own frame (`RectWidget.tile_frame`, `has_video_alternate`), so the detail view can rebind boxes to the video frame while the tile keeps cropping the framegrab (R2.6) | beholder, skimmer |
| `controllers/query_controller.py` | Uses `localization_query` + `MediaCatalog`; 404 on the localization endpoints raises a named error (R10.2) | vars-gridview |
| `controllers/annotation_controller.py` | Collects `SaveOutcome`s; new `localizations_reloaded` signal; truncated/difficult bulk actions; delete planning counts localizations | vars-gridview |
| UI (`ui/mosaic/*`, `ui/dialogs/query_dialog.py`, coordinators, `MainWindow.py`) | Model rename at call sites, `set_pixel_box`, typed info panel, truncated/difficult badges, menu items and hide toggles, framegrab/video toggle, filters on typed columns, conflict notice, Sharktopoda uses video-dim pixels | vars-gridview |
| `lib/sorting/sort_methods.py`, `ui/mosaic/mosaic_view.py` | Typed fields instead of `.data`; confidence 0-1; "Image reference UUID" sort becomes "Media (framegrab, video)", "Association UUID" becomes "Localization UUID" | vars-gridview |
| `lib/vision/vector_store.py` callers | `BoxQuery` from bound pixel box (no change to Qdrant) | vars-gridview |

Qt `ui/` code keeps its `association` variable and attribute names (e.g. `rect.association`); only the
type changes. The Qt UI is deleted at web parity, so a rename there is churn without value.

## Data and schema changes
No GridView persistence changes; no settings migrate. Server schema is Annosaurus PR #54.

### Domain model (`lib/annotation/localization.py`)
```python
class LocalizationRecord(BaseModel):          # snake_case wire shape, frozen
    localization_type: str = "bounding_box"
    x: float; y: float; width: float; height: float
    generator: str | None = None; confidence: float | None = None
    observer: str | None = None; observation_timestamp: datetime | None = None
    verifier: str | None = None; verification_timestamp: datetime | None = None
    comment: str | None = None; part: str | None = None
    training: bool = False; truncated: bool = False; difficult: bool = False
    uuid: UUID; observation_uuid: UUID; last_updated_time: datetime | None = None
    def to_payload(self) -> dict    # full PUT body; last_updated_time -> last_updated_timestamp; ISO-8601 Z

class BoundingBoxLocalization:
    record: LocalizationRecord            # replaced wholesale on save / conflict
    observation: Observation
    frame: FrameSize                      # (width, height) of the media shown; rebind_frame()
    # read: uuid, concept, part (None = whole organism), text_label, verifier, verified,
    #   verification_timestamp, is_training, truncated, difficult, confidence, generator,
    #   normalized -> NormalizedBox, x/y/width/height/xf/yf/box -> ints (edge-quantized in frame),
    #   pixels_for(w, h) -> PixelBox, info() -> ordered dict for the info panel, deleted
    # write (set dirty only on a real change): set_pixel_box(x, y, w, h), set_concept,
    #   set_verified_concept(concept, part, verifier, now), verify(verifier, now), unverify,
    #   mark/unmark_for_training, set_truncated, set_difficult, apply_server_record(record)
    # dirty: dirty_concept, dirty_localization
```
- `part`: the KB part list still offers `self`; `set_concept(part="self")` stores `None`; the `part`
  property returns `"self"` for `None` (the KB value the UI expects) and `text_label` shows the concept
  alone.
- `set_pixel_box` normalizes against `frame`, and is a no-op when the edge-quantized result equals the
  current `box`, so clicking a box without moving it never dirties it. It sets `truncated` when an edge
  that was inside the frame now lies on its boundary (R4.4): the editor's `maxBounds` is the clamp,
  so reaching the boundary through an edit is the clamped case. It never clears `truncated`.
- `now` is injected (`Callable[[], datetime]`, default UTC now) so timestamps are testable.

### Coordinates (`lib/annotation/coordinates.py`)
`NormalizedBox(x, y, width, height)` with `from_pixels(px, py, pw, ph, W, H)` (divide, snap edges within
1e-6 onto 0/1, derive width/height from snapped edges, clamp, validate R2.5),
`to_pixels(W, H) -> PixelBox` (float, exact), and `crop_region(W, H) -> (x0, y0, x1, y1)` ints
(floor min edge, ceil max edge, integer snap within 1e-6, clamp to frame, at least 1 px). Mirrors the
reference Java in the companion doc; tests reuse its worked cases.

### Frame binding
| Group shown on | `frame` | Source of the size |
| --- | --- | --- |
| Framegrab | image `width_pixels`/`height_pixels` | `/fast/images/videoreference` (fallback: video size, by the media assumption) |
| Video frame | source video `width`/`height` | vampire-squid media |

When the detail view decodes the full image and its size differs from `frame`, it calls
`rebind_frame(decoded)`; normalized geometry is unchanged, only the pixel view moves. Proxy-video
scaling (`scale_x = source / proxy`) is unchanged, because the bound frame is the source video.
Sharktopoda gets `pixels_for(video_width, video_height)` explicitly, whatever the box is bound to.

## API contracts
### Annosaurus (PR #54)
| Use | Call | Notes |
| --- | --- | --- |
| Count / page boxes | `POST /v1/localizations/query/count`, `/query/download` | body = `QueryRequest`; `localization_type = 'bounding_box'` always added |
| Save box | `PUT /v1/localizations/{observation_uuid}/bounding_box` | JSON `record.to_payload()`; 200 -> stored row; 409 -> `{"current": row}`; 404 -> observation gone |
| Delete box | `DELETE /v1/localizations/{observation_uuid}/bounding_box` | 200 or 404 (already gone: treated as success, no notice; R5.3) |
| Delete observation | `DELETE /v1/observations/{uuid}` | unchanged |
| Concept change | `PUT /v1/observations/{uuid}` (form `concept`, `observer`) | unchanged |
| Delete planning | `GET /v1/observations/{uuid}` | dangling iff `associations` empty and `localizations` has only this box |
| Other boxes overlay | `GET /v1/imagedmoments/{uuid}` | `observations[].localizations[]` with type `bounding_box` |
| Images | `GET /v1/fast/images/videoreference/{uuid}?limit&offset` (+ `/fast/images/count/videoreference/{uuid}`) | per video reference, session-cached |
| Image filter | `GET /v1/imagedmoments/imagereference/{uuid}` | image reference UUID -> imaged moment UUID |

Page select list (only what is used): `localization_uuid, observation_uuid, imaged_moment_uuid,
video_reference_uuid, index_elapsed_time_millis, index_recorded_timestamp, index_timecode, concept,
observer, observation_group, activity, x, y, width, height, generator, confidence,
localization_observer, localization_observation_timestamp, verifier, verification_timestamp, comment,
part, training, truncated, difficult, last_updated_timestamp, camera_platform, chief_scientist,
dive_number, depth_meters, latitude, longitude, oxygen_ml_per_l, pressure_dbar, salinity,
temperature_celsius, light_transmission`. Order: `index_recorded_timestamp, localization_uuid`.

### Vampire-squid
| Use | Call |
| --- | --- |
| Video metadata per box | `GET /v1/media/videoreference/{uuid}` (uri, width, height, start_timestamp, container, video_sequence_name, camera_id); cached |
| Sequence filter | `GET /v1/media/videosequence/{name}` -> `video_reference_uuid`s |
| Camera filter | `GET /v1/videosequences/camera/{id}` -> sequence names -> as above |
| Proxy discovery | unchanged (`find_mp4_video_data` over the sequence's media) |

### Constraint rewriting (`localization_query.rewrite_constraints`, pure)
| Dialog constraint | Sent as |
| --- | --- |
| `video_sequence_name`, `camera_id` | `video_reference_uuid IN (...)` (intersected with any explicit one); empty resolution -> query returns nothing without calling the server |
| `image_reference_uuid` | `imaged_moment_uuid IN (...)` |
| `association_uuid` (renamed "Localization UUID" in the dialog) | `localization_uuid IN (...)` |
| Verifier / Generator | `verifier IN`, `generator IN` |
| Verified / Not verified | `verifier isnull false / true` |
| everything else | unchanged column name |
Long resulting lists go through `split_query` as today.

### Service API
```python
class SaveOutcome(Enum): SAVED, UNCHANGED, RELOADED, GONE
AnnotationService.push_changes(loc, observer=None) -> SaveOutcome
    # dirty_localization -> PUT localization with token first, then dirty_concept -> PUT observation.
    # 200: apply_server_record(response).  409: apply_server_record(current), discard the concept
    # edit too (nothing half saved), RELOADED; the detail view resyncs its boxes (BoxHandler).
    # 404: loc.deleted = True, GONE.  Other errors raise and leave the model dirty (R3.9).
AnnotationService.delete_localization(loc) -> SaveOutcome          # SAVED or GONE
AnnotationService.observation_dependents(obs_uuid) -> (assoc_uuids, localization_uuids)
AnnotationController.localizations_reloaded = pyqtSignal(list, list)   # (reloaded, gone)
```
The controller gathers outcomes from `_run_each`, emits `localizations_reloaded` once per operation
when either list is non-empty; `MainWindow` refreshes those tiles and the detail view, drops gone
tiles, and shows one non-modal notice ("3 boxes were changed by someone else and have been
reloaded; 1 was deleted"). The dirty-save and shutdown coordinators return the same outcomes and use
the same notice path.

## Sequence
```mermaid
sequenceDiagram
  participant UI as Query dialog / MainWindow
  participant QC as QueryController
  participant LQ as localization_query
  participant MC as MediaCatalog
  participant VS as vampire-squid
  participant AN as Annosaurus
  participant ST as LocalizationStore
  participant RL as RoiLoader (Beholder/Skimmer)
  UI->>QC: run(constraints)
  QC->>MC: resolve sequence/camera/image filters
  MC->>VS: media by sequence / camera
  MC->>AN: imaged moment by image reference
  QC->>LQ: rewrite + narrow QueryRequest
  QC->>AN: POST /localizations/query/count (404 -> named error)
  QC->>AN: POST /localizations/query/download (page)
  QC->>MC: media + images for page's video refs (cached)
  MC->>VS: GET /media/videoreference/{uuid}
  MC->>AN: GET /fast/images/videoreference/{uuid}
  QC->>ST: rows + catalog -> models, groups, frame bindings
  ST->>RL: groups (framegrab PNG first, else video)
  RL-->>UI: tiles
```
```mermaid
sequenceDiagram
  participant AC as AnnotationController
  participant AS as AnnotationService
  participant AN as Annosaurus
  participant UI as MainWindow
  AC->>AS: push_changes(loc)
  AS->>AN: PUT /observations/{obs} (if concept changed)
  AS->>AN: PUT /localizations/{obs}/bounding_box (full record + token)
  alt 200
    AN-->>AS: stored row
    AS-->>AC: SAVED (model updated)
  else 409
    AN-->>AS: {current}
    AS-->>AC: RELOADED (model = current, not dirty)
  else 404
    AS-->>AC: GONE (model deleted)
  end
  AC->>UI: localizations_reloaded(reloaded, gone) once per operation
  UI->>UI: refresh tiles + detail, one notice
```

## Alternatives considered
- **Keep pixels in the model, convert at the service edge**: every reader stays unchanged, but the pixel
  frame of a box would be fixed at load time, so rebinding to the decoded image or switching to the
  video frame (R2.6) would need a second conversion path. Normalized-as-truth with derived pixels keeps
  one conversion.
- **Ask Annosaurus to widen `localized_annotations` with video and image columns**: one request per page,
  but it re-creates the wide join Kevin wants to move away from and depends on a server change; the
  image join would also multiply rows again.
- **Images via `GET /imagedmoments/{uuid}` per moment**: one call per moment on a page (hundreds) instead
  of one paged call per video reference.
- **Images via the legacy annotations view**: after cutover it filters out localization link names, and
  whether rows for observations whose only associations were boxes survive depends on how that filter is
  written; not a stable contract.
- **Auto-retry on 409** (re-apply the user's change on top of `current`): silently overwrites the other
  writer, which is what the token exists to prevent; requirement R5.1 rules it out.
- **Rename `association` throughout the Qt UI**: large churn in code that is being deleted.

## Risks, migration and rollback
- **Stale-write token format**: GridView reads `last_updated_timestamp` from the query view (TSV) and
  sends it back; the server compares within 1 ms. If the view's text form loses the zone or precision,
  every save conflicts. Mitigation: parse as UTC, send ISO-8601 with `Z` and milliseconds; a contract
  test against PR #54's documented shape; verify on the first deployed server before release. Fallback if
  it fails there: take the token from `GET /v1/localizations/{uuid}` lazily, at the first edit of a box.
- **Media timing mismatch** (requirements Risks): R2.6 toggle; survey is a separate task.
- **Image size missing** on some image references: fall back to video size; rebind on decode.
- **Endpoints not deployed** anywhere yet: all tests use fakes; R10.2 makes a wrong server obvious.
- **Hard cutover**: this release only works against Annosaurus with PR #54 at cutover. Release it as a
  prerelease from `develop` first; `main` release at cutover.
- **Rollback**: revert the release (install the previous GridView). Only possible while Annosaurus still
  serves legacy associations (before its cutover deploy); after cutover the old GridView sees no boxes.
  No GridView data migrates, so there is nothing else to undo.

## Test plan
| Criterion | Test | Kind |
| --- | --- | --- |
| R1.1 | tests/test_localization_query.py::test_request_targets_localization_view_bounding_boxes | unit |
| R1.2 | tests/test_localization_store.py::test_one_model_per_localization_row | unit |
| R1.3 | tests/test_localization_query.py::test_rewrite_sequence_camera_image_and_uuid_constraints; tests/test_media_catalog.py::test_resolve_sequences_and_cameras | unit |
| R1.4 | tests/test_query_constraints.py::test_verifier_generator_verified_use_columns | unit |
| R1.5 | tests/test_long_query_lists.py (rekeyed on localization_uuid) | unit |
| R1.6 | tests/test_localization_loader.py::test_other_types_ignored; tests/test_localization_store.py::test_non_bounding_box_rows_skipped | unit |
| R1.7 | tests/test_localization_query.py::test_select_is_narrow; tests/test_media_catalog.py::test_media_and_images_cached_per_video_reference | unit |
| R2.1, R2.2 | tests/test_media_catalog.py::test_choose_image_prefers_png_then_area_then_uuid; tests/test_localization_store.py::test_groups_on_framegrab_else_video | unit |
| R2.3 | tests/test_localization_model.py::test_pixels_follow_frame_binding_and_rebind; tests/test_roi_service.py (bound boxes, proxy scaling) | unit |
| R2.4 | tests/test_coordinates.py::test_crop_region_edges (incl. 15/22, 13/23, 31/39 snap cases, clamp, 1 px minimum) | unit |
| R2.5 | tests/test_coordinates.py::test_from_pixels_snaps_and_validates | unit |
| R2.6 | tests/test_roi_loader.py::test_spec_carries_video_alternate_for_framegrab; tests/test_detail_pane_coordinator.py (video mode rebinds boxes, keeps the tile frame); manual check in the detail view | unit + manual |
| R3.1-R3.3 | tests/test_annotation_service.py::test_put_full_record_with_token, ::test_response_replaces_record | unit |
| R3.4 | tests/test_annotation_service.py::test_concept_change_updates_observation | unit |
| R3.5 | tests/test_localization_model.py::test_part_self_maps_to_none | unit |
| R3.6 | tests/test_localization_model.py::test_training_flag | unit |
| R3.7, R3.8 | tests/test_localization_model.py::test_verify_sets_timestamp_unverify_clears; ::test_move_keeps_verification | unit |
| R3.9 | tests/test_annotation_service.py::test_failure_keeps_dirty | unit |
| R4.4 | tests/test_localization_model.py::test_edit_to_boundary_sets_truncated, ::test_move_inside_keeps_truncated | unit |
| R4.1-R4.3 | tests/test_localization_model.py::test_truncated_difficult; tests/test_annotation_controller.py::test_bulk_flag; tests/test_confidence_filter.py::test_hide_truncated_difficult; manual check of badges (dark theme) | unit + manual |
| R5.1-R5.3 | tests/test_annotation_service.py::test_409_reloads_current, ::test_409_drops_the_concept_edit_too, ::test_404_marks_gone; tests/test_other_frame_boxes.py::test_reload_moves_and_drops_detail_boxes_without_writing_back; tests/test_annotation_controller.py::test_reloaded_signal_once_per_operation; tests/test_dirty_save_navigation.py (outcomes) | unit |
| R6.1, R6.2 | tests/test_annotation_controller.py::test_plan_delete_counts_localizations; tests/test_annotation_service.py::test_delete_localization | unit |
| R7.1, R7.2 | tests/test_other_frame_boxes.py (fixtures moved to `localizations`) | unit |
| R8.1 | tests/test_confidence_filter.py, tests/test_sort_methods.py (0-1, no percent heuristic) | unit |
| R8.2 | tests/test_localization_model.py::test_info_fields | unit |
| R8.3 | tests/test_sort_methods.py::test_size_sorts_use_pixels | unit |
| R9.1, R9.2 | tests/test_stored_embedding_fetch.py (localization uuid, bound pixel box) | unit |
| R10.1 | tests/test_no_legacy_boxes.py::test_no_bounding_box_link_name_in_src (source scan) | unit |
| R10.2 | tests/test_query_controller.py::test_missing_localization_endpoint_error | unit |

Manual end-to-end (before release, once a server has PR #54): load a dive, edit/verify/flag/delete,
force a conflict from a second session, check the token round trip, check a framegrab moment against
the video frame.
