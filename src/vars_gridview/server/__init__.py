"""Web server for VARS GridView: a JSON API plus the built Vue app."""

from vars_gridview.server.app import create_app
from vars_gridview.server.config import ServerConfig

__all__ = ["ServerConfig", "create_app"]
