"""Run the GridView web server: ``vars-gridview-server --port 8000``."""

from __future__ import annotations

import argparse
import logging

import uvicorn

from vars_gridview.server.app import create_app
from vars_gridview.server.config import ServerConfig


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--log-level", default="info")
    args = parser.parse_args(argv)

    logging.basicConfig(level=args.log_level.upper())
    # Sessions live in memory, so this must stay a single process.
    uvicorn.run(
        create_app(ServerConfig.from_env()),
        host=args.host,
        port=args.port,
        log_level=args.log_level,
        workers=1,
    )


if __name__ == "__main__":
    main()
