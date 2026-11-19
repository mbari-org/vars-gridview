# vars-gridview

**VARS GridView** is a tool for reviewing and correcting VARS localizations in bulk.

[![vars-gridview pypi](https://img.shields.io/pypi/v/vars-gridview.svg)](https://pypi.python.org/pypi/vars-gridview)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Python](https://img.shields.io/badge/language-Python-blue.svg)](https://www.python.org/downloads/)
[![.github/workflows/ci.yml](https://github.com/mbari-org/vars-gridview/actions/workflows/ci.yml/badge.svg)](https://github.com/mbari-org/vars-gridview/actions/workflows/ci.yml)
[![uv](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/astral-sh/uv/main/assets/badge/v0.json)](https://github.com/astral-sh/uv)
[![Ruff](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/astral-sh/ruff/main/assets/badge/v2.json)](https://docs.astral.sh/ruff/)

Authors: Kevin Barnard ([kbarnard@mbari.org](mailto:kbarnard@mbari.org)), Paul Roberts ([proberts@mbari.org](mailto:proberts@mbari.org))

## :hammer: Installation

> [!NOTE]
> VARS GridView requires Python 3.8 or later.

To install or upgrade VARS GridView, run:

```bash
pip install --upgrade vars-gridview
```

### From source

VARS GridView is built with [hatch](https://hatch.pypa.io/) and managed with [uv](https://docs.astral.sh/uv/). To install from source, clone the repository and run:

```bash
pip install .
```

## :rocket: Usage

Once VARS GridView is installed, you can run it from the command line:

```bash
vars-gridview
```

You will first be prompted to log in. Enter your VARS username and password. 

*Note: If you are not using MBARI production VARS, change the "Config server" field to point to your instance of Raziel. This setting is persisted.*

## :globe_with_meridians: Web version (preview)

A browser-based GridView is in development: a Vue 3 app (`web/`) and a small FastAPI server (`src/vars_gridview/server`). It covers the core review loop: query, grid, label, verify, mark for training, delete, and box editing. Each person signs in with their own VARS account, and edits are recorded under their username.

The browser does the work. It talks to the M3 services directly: Annosaurus for queries and edits, the knowledge base and Vampire Squid, Skimmer for box crops, the image host (stills) or Beholder (video) for whole frames, and Qdrant and the embedding model server for embeddings. Image effects, sort metrics and the vector math (map, look-alike order, copies) run in the browser, in Web Workers. The server only signs people in through Raziel (handing the browser the endpoints it lists), and keeps what everyone shares in SQLite (saved queries, preferences, the activity log).

Boxes can be reviewed one tile per box or one tile per frame (G); either way you select boxes, and clicking a frame selects all of its boxes. The side panel shows the focused box's whole frame with every box VARS has on it, including ones your query did not return (dashed), all editable; drag its edge to make it as wide as you like, and step through frames with J and K. Press B on the frame to draw new boxes; each becomes a new observation, verified by you.

Edits show immediately and are saved in the background, in order. Every edit, including deletes, can be undone and redone (Ctrl+Z, Ctrl+Shift+Z); undo only touches boxes nobody has changed since. Undone deletes come back as they were, but under new UUIDs: Annosaurus assigns its own on every create.

### Try it without VARS

```bash
cd web && npm ci && npm run build && cd ..
uv run vars-gridview-server --demo
```

Open http://127.0.0.1:8000 and sign in with any username and password. Demo mode uses synthetic data held in memory, served over HTTP under `/demo/m3` as stand-ins for the M3 services, so the browser code is the same as with VARS. Set `GRIDVIEW_DEMO_LATENCY_MS` (e.g. `150`) to delay each simulated VARS request, which shows how the app behaves over a real network.

### Develop

Run the API and the Vite dev server (hot reload, proxies `/api` to port 8000) side by side:

```bash
uv run vars-gridview-server --demo        # or without --demo to use VARS
cd web && npm run dev                     # http://localhost:5173
```

Checks: `uv run pytest`, `uv run ruff check`, and in `web/`: `npm test` and `npm run typecheck`. The browser's M3 clients and query, edit and vector code are in `web/src/backend/`. API types in `web/src/api/types.ts` mirror `server/schemas.py` by hand; keep them in sync.

### Deploy

```bash
docker build -t vars-gridview .
docker run -p 8000:8000 -v gridview-data:/data vars-gridview
```

Put it behind HTTPS. Sessions live in memory, so run a single process; restarting signs everyone out. Each user's saved queries, recent queries and preferences are kept in a small SQLite file (in `/data` in the image), so they follow the user to any browser. Settings come from the environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `GRIDVIEW_RAZIEL_URL` | `https://m3.shore.mbari.org/config` | Raziel config server people sign in through unless they choose another (the default VARS deployment) |
| `GRIDVIEW_RAZIEL_URLS` | none | Other deployments' Raziel URLs (space or comma separated), offered at sign-in |
| `GRIDVIEW_RAZIEL_ANY` | on | Accept a Raziel URL typed at sign-in that is not listed. Off restricts sign-in to the listed deployments; leave it off on a server reachable from outside, since the server sends requests to whatever URL is typed |
| `GRIDVIEW_SECURE_COOKIES` | off (on in the image) | Send the session cookie only over HTTPS |
| `GRIDVIEW_SESSION_TTL_SECONDS` | `43200` | Idle time before a session expires |
| `GRIDVIEW_STATIC_DIR` | packaged build | Serve a different web build |
| `GRIDVIEW_DB_PATH` | `~/.local/share/vars-gridview/gridview.db` | SQLite file of saved queries, preferences and the activity log (`:memory:` keeps nothing; the demo uses `demo.db` beside the default) |

**Several VARS deployments.** One server can serve several VARS stacks. The sign-in page shows which one it will use (*VARS at host*) and, with *Change*, takes another Raziel URL. Saved and recent queries and the activity log are kept per deployment (by Raziel URL); preferences are a person's own and shared across them. *Change* also sets the vector database (Qdrant URL and collection) and the embedding server for that sign-in, starting from this server's (`GRIDVIEW_QDRANT_*`, `GRIDVIEW_EMBEDDINGS_URL`); a choice that differs is remembered per deployment in the browser, and an empty Qdrant URL turns the embedding features off. Only the browser calls them, and this server's Qdrant API key goes only to its own Qdrant. They move into Raziel's endpoint list once VARS deployments bundle them. Queries and activity from before deployments were kept belong to the default.

The M3 services must allow requests from the app's origin (CORS). Annosaurus, the knowledge base, Vampire Squid (reads), Raziel, Skimmer, Qdrant, the embedding model server and the image host (search.mbari.org) do. Beholder must allow it too, for video frames. A still on a host without CORS still shows, just without color correction.

### Saved queries

The query panel keeps **Saved** and **Recent** queries per user, on the server. Save the query being built with the bookmark button or Ctrl+S; click a saved query to open it, double-click to run it, and drag to reorder. A query opened from the library and then changed offers **Update** or **Save as new**. Queries are plain JSON (`"format": "vars-gridview/query"`): export one or all, drag one onto the desktop (Chrome), drop `.json` files (or CSV box lists) anywhere on the query panel to open them, or copy a link (`#q=...`) that opens the query for whoever follows it. Concept-and-descendants filters are stored as the concept and expanded again when opened, so they pick up new knowledge-base concepts.

### Curating training data

See [docs/workflows.md](docs/workflows.md) for the workflows behind these.

- **Training filters**: *Marked for training* and *Not marked for training* filter queries on the training tag.
- **Groups**: a box around a swarm is marked with `population-quantity` on its observation (999: a bunch), shown on the tile and set from the observation panel or context menu. For training it is a crowd region.
- **Activity** (top bar): every change anyone made through GridView, with who, when and the boxes, filtered by person, kind and period, and opened as boxes. `GET /api/activity` serves the same.
- **Training set** (top bar): training boxes per concept across VARS or within the query's filters, with verified counts, rare concepts marked.
- **Partly in training**: frames with some boxes marked for training and others not (a detector learns the unmarked ones as background), with one click to mark the rest.
- **Drawn twice**: near-identical boxes on one frame, checked against every box VARS has on the frame, not just the page's. Copies that disagree on the label are flagged and left for a person.
- **Find copies**: boxes whose crops are nearly identical anywhere in VARS (the same still uploaded twice, an animal held still across frames), grouped with the copy to keep marked. The similarity threshold is in Settings.

Not in the web version: controlling Sharktopoda (a local video player). Boxes link to their video at the moment instead, and can play it inline.

### Phones and tablets

The web version works on touch screens. Below 900 px wide it shows one pane at a time (Query, Boxes, and the box in focus) with a tab bar at the bottom; up to 1200 px the query panel slides over the gallery. On a touch screen:

- Tap a tile to select it; tap it again to open it. **Select** in the gallery toolbar switches to adding and removing tiles with each tap.
- Hold a tile for its menu (the right-click menu). The selection bar has the main actions as icons.
- On the stage, pinch to zoom and drag to pan; tap a box to pick it. Drawing and moving boxes work with a finger.
- Training set, Activity and the tile size are in the menu at the top right.

### Embeddings and the vector database

GridView uses two services outside the VARS stack: the multi-model embedding server and the Qdrant collection holding an embedding of every VARS box (keyed by association UUID). A box's vector comes from Qdrant when Qdrant's copy of the box is current, otherwise from its crop via the embedding server. With them, GridView can:

- **Find by description**: type what you want in the query panel (SigLIP 2, or BioCLIP 2 for taxon names); it combines with the filters, and results come best match first.
- **Find similar** (Shift+S): boxes across VARS like the selected ones, optionally with the same label.
- **Sort by similarity** (S) to the selection, or **rank by meaning** (Shift+Enter in the gallery filter) against a description.
- **Check labels** (C, or for the whole page): each box's nearest neighbors vote, rank by rank (kingdom to species), weighted by similarity; the suggestion is the deepest rank they agree on, and only labels the knowledge base has. Boxes the vote disagrees with are marked and can be filtered, sorted by doubt, and relabeled in one step. Suggestions read labels from Qdrant, which can lag VARS: they are for a person to confirm.
- **Map**: a gallery layout placing boxes by visual similarity (UMAP), colored by concept, to spot clusters and strays.
- **Outliers in label**: label by label, the least typical boxes first; **Visual clusters** orders the page so look-alikes sit together, ready to drag-select and label.
- **Labels while drawing**: a box just drawn (B) opens the label palette with its neighbors' labels first, so Enter takes the top one.

Also from Lonny Lundsten's [mbari-ml](https://github.com/mbari-org/mbari-ml) review tool: drag across tiles to select (Ctrl adds, starting on a selected tile deselects), a detector-confidence range filter, opening a CSV/TSV list of boxes with per-box notes, and display-only image enhancement (underwater color correction, color-fringe fix, adaptive sharpen, brightness and contrast).

Models are chosen per user in Settings (Ctrl+,). The services are set on the server:

| Variable | Default | Purpose |
| --- | --- | --- |
| `GRIDVIEW_EMBEDDINGS_URL` | `http://scirocco.shore.mbari.org:5000` | Embedding model server, which the browser calls directly (empty disables) |
| `GRIDVIEW_QDRANT_URL` | `http://scirocco.shore.mbari.org:6333` | Qdrant, which the browser queries directly (empty disables) |
| `GRIDVIEW_QDRANT_COLLECTION` | `vars_annotations` | Collection of box embeddings |
| `GRIDVIEW_QDRANT_API_KEY` | none | Qdrant API key, if required; it is handed to signed-in browsers, so use a read-only key |

The demo (`--demo`) uses an in-memory stand-in for both, so every feature works without them.

### Object proposals

With a detector configured, **Propose** (P) on the stage runs it on the whole frame in the browser: on the GPU through WebGPU where the browser has it, otherwise on the CPU through WebAssembly; the panel says why when it is the CPU. Browsers only offer WebGPU to secure pages, so serve GridView over HTTPS (or open it as `localhost`) for the GPU ([ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/)). The model runs once; three sliders then tune the preview live: the confidence a proposal needs, the overlap at which two proposals are one object (NMS), and the overlap with a box already on the frame (every box VARS has there, not just the page's) that leaves a proposal out. Each proposal gets its neighbors' label from the vector database, the decisive vote or else the top one (shown with a ?); click one to choose another or remove it. **Accept** saves them all as new observations in one undoable change, left **unverified** for review, with the detector's name as `generator` and its `confidence` in the box JSON. Settings holds the sliders' defaults per user.

The server hands the model to signed-in browsers:

| Variable | Default | Purpose |
| --- | --- | --- |
| `GRIDVIEW_DETECTOR_PATH` | none | ONNX detector file the server serves (unset disables proposals) |
| `GRIDVIEW_DETECTOR_URL` | none | The model hosted elsewhere instead (it must allow CORS) |
| `GRIDVIEW_DETECTOR_NAME` | file name | Recorded as each accepted box's `generator` |
| `GRIDVIEW_DETECTOR_INPUT_SIZE` | `1280` | Longest side the model takes |

Any Ultralytics-style YOLO detector exported to ONNX can be swapped in: input `float32 [1, 3, H, W]` RGB in [0, 1] at any stride-32 size (export with `dynamic=True`), output the raw head `[1, 4 + classes, anchors]` (cx, cy, w, h in input pixels, then a score per class; export with `nms=None`, no embedded NMS). Proposals are class-agnostic, so a multi-class model's best class score is used. The MBARI 1M single-class YOLO26s ([model card](https://huggingface.co/MBARI-org/mbari-1m-single-class-yolo26s)) is exported this way by its demo's `scripts/export_onnx.py`. Its weights are AGPL-3.0 (from Ultralytics YOLO26), unlike GridView's MIT code, so they stay a deployment setting rather than part of this repository.

## Credits

Icons courtesy of [Font Awesome](https://fontawesome.com/).

---

Copyright &copy; 2020 [Monterey Bay Aquarium Research Institute](https://www.mbari.org)
