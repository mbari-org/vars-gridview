"""Activity log: who changed which boxes, how and when.

Undo history lives per session and is gone on sign-out; this log stays, so
a reviewer can open "what Susan verified this week" as boxes, and a curator
can say what was done to a training set. Entries name boxes by association
UUID; a box deleted since can't be opened, but the entry remains. Entries
belong to the VARS deployment (Raziel URL) the boxes are in.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone

from vars_gridview.server.userdata import UserData

_SCHEMA = """
CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    deployment TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL,
    username TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    boxes TEXT NOT NULL
);
"""
_INDEXES = """
DROP INDEX IF EXISTS activity_user;
DROP INDEX IF EXISTS activity_at;
CREATE INDEX IF NOT EXISTS activity_deployment_user
    ON activity (deployment, username, at);
CREATE INDEX IF NOT EXISTS activity_deployment_at ON activity (deployment, at);
"""

# What an entry did. Undo and redo name the action they reversed in detail.
ACTIONS = (
    "label",
    "verify",
    "unverify",
    "train",
    "untrain",
    "verify-train",
    "move",
    "draw",
    "propose",
    "delete",
    "identity",
    "group",
    "undo",
    "redo",
)


@dataclass(frozen=True)
class Entry:
    id: int
    at: str
    username: str
    action: str
    detail: str
    boxes: list[str] = field(default_factory=list)


class Activity:
    """The log, in the server's database, shared by everyone."""

    def __init__(self, data: UserData) -> None:
        self._data = data
        data.add_schema(_SCHEMA)
        data.add_deployment("activity")
        data.add_schema(_INDEXES)

    def add(
        self,
        deployment: str,
        username: str,
        action: str,
        boxes: list[str],
        detail: str = "",
    ) -> None:
        if not boxes:
            return
        at = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        unique = list(dict.fromkeys(boxes))
        with self._data.transaction() as db:
            db.execute(
                "INSERT INTO activity (deployment, at, username, action, detail,"
                " boxes) VALUES (?, ?, ?, ?, ?, ?)",
                (deployment, at, username, action, detail, json.dumps(unique)),
            )

    def find(
        self,
        deployment: str,
        username: str | None = None,
        actions: list[str] | None = None,
        since: str | None = None,
        until: str | None = None,
        limit: int = 200,
    ) -> list[Entry]:
        """Newest first."""
        where, args = ["deployment = ?"], [deployment]
        if username:
            where.append("username = ?")
            args.append(username)
        if actions:
            where.append(f"action IN ({','.join('?' * len(actions))})")
            args.extend(actions)
        if since:
            where.append("at >= ?")
            args.append(since)
        if until:
            where.append("at < ?")
            args.append(until)
        sql = "SELECT * FROM activity WHERE " + " AND ".join(where)
        sql += " ORDER BY at DESC, id DESC LIMIT ?"
        with self._data.transaction() as db:
            rows = db.execute(sql, [*args, limit]).fetchall()
        return [
            Entry(
                r["id"],
                r["at"],
                r["username"],
                r["action"],
                r["detail"],
                json.loads(r["boxes"]),
            )
            for r in rows
        ]

    def users(self, deployment: str) -> list[str]:
        with self._data.transaction() as db:
            rows = db.execute(
                "SELECT DISTINCT username FROM activity WHERE deployment = ?"
                " ORDER BY username",
                (deployment,),
            ).fetchall()
        return [r["username"] for r in rows]
