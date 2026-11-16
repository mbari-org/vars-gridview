"""Run the GridView web server: ``vars-gridview-server --port 8000``."""

from __future__ import annotations

import argparse
import logging
import os
from dataclasses import replace

import uvicorn

from vars_gridview.server.app import create_app
from vars_gridview.server.config import ServerConfig


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--log-level", default="info")
    parser.add_argument(
        "--demo",
        action="store_true",
        help="serve synthetic data instead of VARS; any login works",
    )
    args = parser.parse_args(argv)

    logging.basicConfig(level=args.log_level.upper())
    # The app logger has its own handlers; don't print every line twice.
    logging.getLogger("vars-gridview").propagate = False
    # Sessions live in memory, so this must stay a single process.
    config = ServerConfig.from_env()
    if args.demo:
        # Demo users are made up; keep their queries apart from real ones.
        if "GRIDVIEW_DB_PATH" not in os.environ and config.db_path is not None:
            config = replace(config, db_path=config.db_path.with_name("demo.db"))
        from vars_gridview.server.demo import demo_services
        from vars_gridview.server.demo_m3 import PREFIX, demo_endpoints, demo_router
        from vars_gridview.server.schemas import VectorSettings

        annosaurus, frames, store, embedder = demo_services()
        app = create_app(
            config,
            login=lambda _url, _user, _password: demo_endpoints(),
            extra_routers=[demo_router(annosaurus, frames, store, embedder)],
            vector_settings=VectorSettings(
                qdrant_url=f"{PREFIX}/qdrant",
                qdrant_collection="memory",
                embeddings_url=f"{PREFIX}/embed",
            ),
        )
    else:
        app = create_app(config)
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level=args.log_level,
        workers=1,
    )


if __name__ == "__main__":
    main()
