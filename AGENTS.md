# vars-gridview

GridView is a PyQt6 desktop tool for reviewing and correcting VARS
localizations (boxes) in bulk, with embedding-based similarity sorting. Part
of VARS; used by Video Lab annotators. It depends on Annosaurus, the
knowledge base, Beholder, Skimmer, Qdrant and the embedding service.
mbari-kg id: `vars-gridview`.

## Commands
- Install: `uv sync`
- Test: `uv run pytest -q`
- Lint / types: `uv run ruff check .`, `uv run ty check src` (non-blocking in CI)
- Check (must pass before an agent finishes; also in `.claude/mbari.json`):
  `uv run ruff check . && uv run pytest -q -x`
- Run locally: `uv run vars-gridview`
- Release: python-semantic-release in CI from conventional commits; `main`
  releases, `develop` makes `-rc` prereleases. Do not bump versions by hand.

## Layout
- `src/vars_gridview/lib/`: domain code (annotation, auth, M3 clients,
  sorting, vision, config).
- `src/vars_gridview/services/`: Qt-free services (annotation, knowledge base,
  ROI loading, localization store, mosaic pipeline).
- `src/vars_gridview/controllers/`: coordinators between services and the UI.
- `src/vars_gridview/ui/`: Qt widgets; modules are named after their class
  (PascalCase, see ruff per-file ignores in `pyproject.toml`).
- `tests/`: pytest suite.

## Gotchas
- Some of `lib/` still imports from `ui/` (e.g. `lib/annotation/box_handler.py`).
  Put new non-UI logic in `services/` or Qt-free `lib/` modules so it can be
  shared outside the desktop app.
- Annosaurus ignores UUIDs sent on create and assigns its own; match newly
  created records by content, not by the UUID you sent.
- Qt packages are pinned in `pyproject.toml` (crash fix for Python 3.14 on
  macOS); do not loosen the pins without testing on macOS.
- Annotators use the dark theme; judge UI changes against it.
- Use American English in code, UI and docs.

## Workflow
Work follows the mbari-claude pathways: `/feature`, `/bugfix`, `/support`, each
ending in `/learn`. Specs live in `specs/<slug>/`, decisions in `docs/adr/`.
Paths in `.claude/mbari.json` `protected_paths` change only through an approved design.

Branches: `main` (releases), `develop` (prereleases), `feat/xyz`, `fix/xyz`.
Conventional commits; linear history preferred.
