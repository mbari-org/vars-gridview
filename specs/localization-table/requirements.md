# Localizations table port: requirements

Ticket: https://github.com/mbari-org/vars-feedback/issues/338  ·  Lane: Full  ·  Status: draft

Server contract: Annosaurus PR #54 (`task/localizations`, open as of 2026-12-14), which
supersedes the proposal text where they differ (adds `part`, `difficult`, the
`/v1/localizations/query/*` endpoints over the `localized_annotations` view).

## Context
VARS is moving localizations out of `associations` (`link_name = "bounding box"`, pixel JSON in
`link_value`) into a `localizations` table with normalized [0, 1] coordinates, typed provenance
columns and no link to an image reference. The cutover is hard: association endpoints stop
returning and accepting localization link names. GridView reads, edits, verifies, relabels,
marks for training and deletes bounding boxes, so it must move to the new endpoints and model
and ship in step with the cutover. This work targets `develop` (the Qt app); `feat/web` is
ported afterwards from the shared `services/` and `lib/` code.

## User stories
- As a Video Lab annotator, I want GridView to load and show the same boxes after the cutover,
  so that my review work continues without a gap.
- As an annotator, I want my edits (geometry, concept, part, verify, training, truncated,
  difficult, delete) saved to the new localizations table, so that other VARS tools see them.
- As an annotator, I want to be told when someone else changed a box I was editing, so that
  neither of us silently overwrites the other.
- As an ML engineer, I want verification to carry a timestamp and boxes to carry truncated and
  difficult flags, so that training sets can exclude stale verifications and hard examples.

## Acceptance criteria

### R1 Querying boxes
- R1.1 WHEN the user runs a query THE SYSTEM SHALL read boxes through
  `/v1/localizations/query/{count,run,download}` restricted to `localization_type = 'bounding_box'`,
  and SHALL NOT query `link_name = 'bounding box'` on the annotations view.
- R1.2 WHEN results load THE SYSTEM SHALL produce exactly one tile per bounding-box localization
  (no longer one per box per image reference).
- R1.3 WHEN the user filters by any constraint the query dialog offers today (concept, video
  sequence name, observer, imaged moment, video reference, depth, observation group and the
  rest) THE SYSTEM SHALL return the same set of boxes it would have returned before the cutover
  for the same migrated data. The "image reference UUID" filter is removed.
- R1.4 WHEN the user filters by verifier, generator, verified or not verified THE SYSTEM SHALL
  constrain the `verifier` / `generator` columns directly, not `LIKE` on JSON.
- R1.5 WHEN results span more than one page, or a UUID/concept list long enough to be split
  (PR #124), THE SYSTEM SHALL page and split keyed on the localization UUID with no repeated or
  skipped boxes.
- R1.6 WHEN an observation has point, line, polygon or mask localizations THE SYSTEM SHALL
  neither show nor modify them.

### R2 Media and coordinates
- R2.1 WHEN a box's imaged moment has one or more image references THE SYSTEM SHALL show the box
  on the moment's framegrab; otherwise on the video frame at the moment's elapsed time.
- R2.2 WHEN a moment has more than one image reference THE SYSTEM SHALL choose one by a fixed,
  documented rule, and SHALL show every box of that moment on the same image.
- R2.3 WHEN a box is displayed or cropped THE SYSTEM SHALL convert its normalized coordinates to
  the pixel size of the media actually shown (framegrab, source video or proxy video), so the box
  covers the same region at any resolution.
- R2.4 WHEN converting normalized coordinates to a whole-pixel crop THE SYSTEM SHALL quantize edges
  (floor the min edge, ceil the max edge, snap values within 1e-6 of an integer) and clamp to the
  frame, per the Annosaurus coordinate convention.
- R2.5 WHEN converting pixel geometry from the editor to normalized THE SYSTEM SHALL divide by the
  pixel size of the media it was drawn on, snap values within 1e-6 of 0 or 1, and produce
  `x, y >= 0`, `width, height > 0`, `x + width <= 1`, `y + height <= 1`.

### R3 Editing and saving
- R3.1 WHEN the user moves or resizes a box THE SYSTEM SHALL save it with
  `PUT /v1/localizations/{observation_uuid}/bounding_box`.
- R3.2 WHEN saving any change THE SYSTEM SHALL send the complete localization (every field as last
  read, with the user's changes applied), because the server clears omitted fields.
- R3.3 WHEN saving THE SYSTEM SHALL send the `last_updated_time` it last read as
  `last_updated_timestamp`, and SHALL replace its local copy with the server's response on success.
- R3.4 WHEN the user changes the concept THE SYSTEM SHALL update the observation's concept as today.
- R3.5 WHEN the user changes the part THE SYSTEM SHALL set the localization's `part` (null for
  "self"), not an association's `to_concept`.
- R3.6 WHEN the user marks or unmarks a box for training THE SYSTEM SHALL set `training` true/false.
- R3.7 WHEN the user verifies a box, or relabels it (which verifies), THE SYSTEM SHALL set
  `verifier` to the user and `verification_timestamp` to the current UTC time.
- R3.8 WHEN the user unverifies a box THE SYSTEM SHALL clear `verifier` and
  `verification_timestamp`.
- R3.9 WHEN a save fails for a reason other than a conflict THE SYSTEM SHALL keep the change dirty
  and report it, as today.

### R4 Truncated and difficult
- R4.1 WHEN a box is shown THE SYSTEM SHALL indicate whether it is truncated and whether it is
  difficult, on the tile and in the detail view.
- R4.2 WHEN the user toggles truncated or difficult on one or more selected boxes THE SYSTEM SHALL
  save the flag on each.
- R4.3 WHEN filtering what is shown THE SYSTEM SHALL let the user hide truncated or difficult boxes,
  in the same way as the existing hide-training options.

### R5 Conflicts
- R5.1 IF the server returns `409` for a save THEN THE SYSTEM SHALL NOT retry or overwrite, SHALL
  replace the local box with the server's `current` row, refresh its tile and detail view, and
  clear its dirty state.
- R5.2 IF one or more saves in an operation conflict THEN THE SYSTEM SHALL show one notice naming how
  many boxes were reloaded because someone else changed them.
- R5.3 IF the server returns `404` for a save or delete (box or observation gone) THEN THE SYSTEM
  SHALL drop the tile and include it in the notice.

### R6 Deleting
- R6.1 WHEN the user deletes a box THE SYSTEM SHALL call
  `DELETE /v1/localizations/{observation_uuid}/bounding_box`.
- R6.2 WHEN the deleted box's observation has no other localizations (any type) and no associations
  THE SYSTEM SHALL delete the observation instead, as today's dangling-observation rule does.

### R7 Other boxes on the same frame
- R7.1 WHEN "show other boxes" is on THE SYSTEM SHALL overlay every bounding-box localization of the
  moment's observations on the media chosen by R2.1/R2.2, read from the imaged moment's observations'
  `localizations`.
- R7.2 WHEN the user edits or relabels an overlaid box THE SYSTEM SHALL save it per R3.

### R8 Confidence and display
- R8.1 WHEN filtering or sorting by confidence THE SYSTEM SHALL treat `confidence` as 0 to 1 and
  drop the percent heuristic.
- R8.2 WHEN the info panel shows a box THE SYSTEM SHALL show its typed fields (type, normalized and
  pixel geometry, generator, confidence, observer, verifier, verification time, part, comment,
  training, truncated, difficult, last updated) instead of raw JSON.
- R8.3 WHEN sorting by width, height, area or aspect ratio THE SYSTEM SHALL use pixel size on the
  media shown (so aspect ratio is not distorted by normalization).

### R9 Similarity
- R9.1 WHEN fetching stored embeddings from Qdrant THE SYSTEM SHALL use the localization UUID as the
  point id (migrated localizations keep their association UUID).
- R9.2 WHEN the stored payload box does not match the current box THE SYSTEM SHALL ignore the stored
  vector and embed locally, as today.

### R10 Cutover
- R10.1 THE SYSTEM SHALL contain no read or write of `bounding box` associations after this change.
- R10.2 IF the Annosaurus server does not offer the localization endpoints THEN THE SYSTEM SHALL show
  a clear error at query time naming the missing endpoint, instead of an empty result.

## Non-goals
- Creating new boxes (GridView does not create boxes today).
- Showing or editing points, lines, polygons or masks.
- Automatically setting `truncated` when a box is clamped at the frame edge (users set it).
- Query-dialog filters on truncated, difficult or training (show/hide in the view covers R4.3).
- The legacy association path or any dual-schema mode.
- Surveying or fixing moments whose framegrab and video frame show different instants, or that mix
  image-bound and video-bound legacy boxes (see open questions).
- Porting to `feat/web` (follows this work).
- Updating the Qdrant indexer that writes `vars_annotations` payloads.

## Open questions
- The `localized_annotations` view in PR #54 lacks `video_sequence_name`, `video_uri`,
  `video_width`, `video_height`, `video_start_timestamp`, `video_container`, `image_url` and
  `image_format`, which production's `annotations` view has (MBARI customizes it with
  vampire-squid joins). Will MBARI's `DATABASE_QUERY_LOCALIZATION_VIEW` add the video columns?
  Otherwise GridView resolves sequence names to video reference UUIDs and fetches video and image
  metadata separately (slower). (owner: Brian Schlining / Kevin)
- R2.2 rule for several image references on one moment: proposed largest pixel area, then PNG over
  JPEG, then lowest UUID. (owner: Kevin)
- Should moving or resizing an already verified box re-verify it (new `verification_timestamp`), clear
  verification, or leave it (proposed: leave it, matching today; staleness stays detectable via
  `verification_timestamp < last_updated_time`)? (owner: Kevin)
- What box format will the Qdrant indexer write to payloads after cutover (normalized or pixels, and
  at what size)? R9.2 compares against it. (owner: Kevin)
- Where to test end to end before production: neither m3 nor gehenna serves `/v1/localizations` yet.
  (owner: Brian Schlining)
