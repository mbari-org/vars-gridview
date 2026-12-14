feat!: port GridView to the VARS localizations table

Ports GridView from `"bounding box"` JSON associations to the Annosaurus
localizations table (vars-feedback#338, Annosaurus PR #54). Hard cutover: this
release needs an Annosaurus with `/v1/localizations`; against an older server,
queries fail with an error naming the missing endpoint.

Spec: `specs/localization-table/` (requirements, design, tasks), ADR
`docs/adr/0001-*`.

## What changes

- **Model.** Boxes are stored normalized [0,1] with a top-left origin, keyed by
  (observation, type). GridView converts them to pixels only against the media a
  box is shown on: the moment's framegrab (PNG first, then the largest, then the
  lowest UUID), else the video frame. Edges are quantized so a box round-trips
  without drift (`lib/annotation/coordinates.py`).
- **Query.** Queries go through `/v1/localizations/query/{count,download}` on the
  `localized_annotations` view. Video sequence names, camera IDs and image
  references are resolved to view columns first, and an empty resolution returns
  an empty result. Filters use typed columns (verifier, generator, flags,
  confidence).
- **Media.** A session-wide `MediaCatalog` supplies the video and framegrab
  sizes and URLs the view does not carry.
- **Saving.** A box is saved whole with PUT and a `last_updated_timestamp`
  stale-write token. A 409 applies the server's row; a 404 drops the box.
  Either way the user gets one non-modal notice per batch, and nothing is
  overwritten. GridView sets `verification_timestamp` on verify.
- **UI.**
  - Tiles show **T** and **D** badges for truncated and difficult; the tile menu
    toggles them, and **Hide truncated** / **Hide difficult** filter them out.
  - The detail view's **Video frame** (Ctrl+F) switches a framegrab box to the
    video frame and back.
  - The info panel lists the typed localization fields.
  - Confidence is read as 0 to 1; the old percent heuristic is gone.
- **Other boxes, editor, Sharktopoda, similarity.**
  - Other-frame overlays read the moment's localizations.
  - Edits convert from the pixels of the media shown.
  - Sharktopoda gets video pixels.
  - Qdrant lookups use the localization UUID and the box in the tile's media pixels.
- **Removed.** The association box path: `association.py`, association client
  calls, and the `/query/*` annotation view. `tests/test_no_legacy_boxes.py`
  keeps them out.

BREAKING CHANGE: requires Annosaurus with the localization endpoints.

## How it was tested

- `uv run ruff check . && uv run pytest -q -x`: 408 tests pass. They cover:
  - coordinate round trips and edge cases;
  - constraint rewriting;
  - the 200/404/409 save outcomes and the batched notice;
  - framegrab choice;
  - pixel conversion for Sharktopoda, Qdrant and the editor;
  - filters and sorts;
  - the legacy source scan.
- There is no end-to-end run yet: no server offers PR #54.

## Manual checks before merge (against a PR #54 server, dark theme)

- [ ] Query by concept, video sequence, camera and image reference; paging and Find similar across pages.
- [ ] Framegrab moment: the tile and detail view show the PNG; Ctrl+F switches to the video frame and the box lines up.
- [ ] Moment without a framegrab: the box is shown on the video frame.
- [ ] Resize, move, relabel and verify a box; reload and confirm the change persisted with no drift.
- [ ] Toggle truncated and difficult from the tile menu; check the badges and the hide filters.
- [ ] Edit the same box from two clients: the second save shows the reload notice and the box updates.
- [ ] Delete a box that another client already deleted: no error.
- [ ] Open in Sharktopoda: the box sits on the video at the right place.
- [ ] Run against a server without the endpoints: a clear error, not an empty grid.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
