# 0001. Normalized localizations, bound to the displayed media for pixels

Date: 2026-12-14  ·  Status: proposed

## Context
VARS moves localizations into their own Annosaurus table (vars-feedback#338, Annosaurus PR #54) with
normalized [0, 1] coordinates and no link to an image reference. GridView's model, crops, editor,
sorts and similarity check all work in integer pixels of one specific image or video, and its rows,
paging and grouping were keyed on the association plus image reference. The cutover is hard: the old
association path disappears.

## Decision
- A box's identity is its localization UUID (migrated boxes keep their association UUID).
- The domain model holds the server record with normalized geometry as the source of truth. Pixels are
  always derived by binding the box to the pixel size of the media it is shown on, using the Annosaurus
  conventions: exact scaling for float pixels, edge quantization (floor min, ceil max, 1e-6 integer
  snap, clamp) for crops, and edge snapping plus validation when normalizing editor input.
- A box is shown on its moment's framegrab when there is one (PNG first, then largest, then lowest
  UUID), otherwise on the video frame; the user can switch to the video frame in the detail view.
- Saves send the full record with the last-read `last_updated_time` as a stale-write token; a conflict
  reloads the server's row and is reported, never retried.
- GridView supports only the new endpoints (no dual-schema mode).

## Alternatives
- Convert to pixels once at load and keep a pixel model: no second binding possible, so rebinding to a
  decoded image of a different size or switching media would need another conversion path.
- Keep the image reference in GridView's identity: the server no longer has the link, so it would be
  invented client state.
- Support both schemas during a transition: Annosaurus has no transition window, so it would be dead
  code at release.

## Consequences
- Rendering at any resolution (proxy, framegrab, source) needs only the media size, not the size a box
  was drawn at.
- Pixel values become derived; tests must cover quantization edge cases and the round trip from editor
  pixels to normalized and back.
- If a framegrab shows a different instant than the video frame, boxes drawn on the video appear on the
  wrong content; GridView can only expose this (media toggle), not detect it.
- The release must coincide with the Annosaurus cutover, and rolling back is only possible before it.
- `feat/web` reuses the same `lib/` and `services/` modules when ported.
