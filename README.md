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

A browser-based GridView is in development: a FastAPI server (`src/vars_gridview/server`) and a Vue 3 app (`web/`). It covers the core review loop: query, grid, label, verify, mark for training, delete, and box editing. One shared server serves everyone; each person signs in with their own VARS account, and edits are recorded under their username.

Boxes can be reviewed one tile per box or one tile per frame (G); either way you select boxes, and clicking a frame selects all of its boxes. The side panel shows the focused box's whole frame with every box VARS has on it, including ones your query did not return (dashed), all editable; drag its edge to make it as wide as you like, and step through frames with J and K. Press B on the frame to draw new boxes; each becomes a new observation, verified by you.

Edits show immediately and are saved in the background, in order. Every edit, including deletes, can be undone and redone (Ctrl+Z, Ctrl+Shift+Z); undo only touches boxes nobody has changed since. A deleted box comes back on its observation with a new UUID; an observation deleted whole comes back with its original UUIDs.

### Try it without VARS

```bash
cd web && npm ci && npm run build && cd ..
uv run vars-gridview-server --demo
```

Open http://127.0.0.1:8000 and sign in with any username and password. Demo mode uses synthetic data held in memory. Set `GRIDVIEW_DEMO_LATENCY_MS` (e.g. `150`) to delay each simulated VARS request, which shows how the app behaves over a real network.

### Develop

Run the API and the Vite dev server (hot reload, proxies `/api` to port 8000) side by side:

```bash
uv run vars-gridview-server --demo        # or without --demo to use VARS
cd web && npm run dev                     # http://localhost:5173
```

Checks: `uv run pytest`, `uv run ruff check`, and in `web/`: `npm test` and `npm run typecheck`. API types in `web/src/api/types.ts` mirror `server/schemas.py` by hand; keep them in sync.

### Deploy

```bash
docker build -t vars-gridview .
docker run -p 8000:8000 vars-gridview
```

Put it behind HTTPS. Sessions live in memory, so run a single process; restarting signs everyone out. Settings come from the environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `GRIDVIEW_RAZIEL_URL` | `https://m3.shore.mbari.org/config` | Raziel config server used for sign-in |
| `GRIDVIEW_SECURE_COOKIES` | off (on in the image) | Send the session cookie only over HTTPS |
| `GRIDVIEW_SESSION_TTL_SECONDS` | `43200` | Idle time before a session expires |
| `GRIDVIEW_FRAME_CACHE_MB` | `768` | Memory for decoded frames shared by all users |
| `GRIDVIEW_MAX_PAGE_SIZE` | `20000` | Largest page a client may request |
| `GRIDVIEW_IMAGE_WORKERS` | `16` | Threads fetching and cropping frames for all users |
| `GRIDVIEW_STATIC_DIR` | packaged build | Serve a different web build |

Not in the web version yet: similarity sort with embeddings, image-based sorts (sharpness, hue), and opening a box in a video player.

## Credits

Icons courtesy of [Font Awesome](https://fontawesome.com/).

---

Copyright &copy; 2020 [Monterey Bay Aquarium Research Institute](https://www.mbari.org)
