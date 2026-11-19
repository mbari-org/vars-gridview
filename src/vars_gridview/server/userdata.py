"""Per-user data kept by the server: saved and recent queries, preferences.

One SQLite file (the activity log lives in it too), so a user's queries
and settings follow them to any browser. One server can sign people in to
several VARS deployments (each a Raziel URL): queries name that
deployment's concepts and dives, so they are kept per deployment, while
preferences are the person's own and shared across them. Query bodies are stored as JSON the web app defines; the server
only validates their shape and fingerprints them to spot repeats.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

SCHEMA_VERSION = 2
RECENT_LIMIT = 50

_SCHEMA = """
CREATE TABLE IF NOT EXISTS queries (
    id TEXT PRIMARY KEY,
    deployment TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('saved', 'recent')),
    name TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    position REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_run_at TEXT,
    run_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS prefs (
    username TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (username, key)
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def fingerprint(body: dict[str, Any]) -> str:
    """What a query asks for, ignoring page size: equal queries match."""
    asks = {k: v for k, v in body.items() if k != "page_size"}
    canonical = json.dumps(asks, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


@dataclass(frozen=True)
class StoredQuery:
    id: str
    kind: str
    name: str
    description: str
    body: dict[str, Any]
    position: float
    created_at: str
    updated_at: str
    last_run_at: str | None
    run_count: int


class QueryNotFound(KeyError):
    """No such query for this user."""


class UserData:
    """Thread-safe access to the user data file.

    Args:
        path: The SQLite file, created if missing; ``None`` keeps everything
            in memory (tests and the demo).
        legacy_deployment: The deployment data from before deployments were
            kept belongs to (the server's default Raziel URL).
    """

    def __init__(self, path: Path | None = None, legacy_deployment: str = "") -> None:
        self.legacy_deployment = legacy_deployment
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._db = sqlite3.connect(
            str(path) if path else ":memory:",
            check_same_thread=False,
            isolation_level=None,
        )
        self._db.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        # Pragmas and executescript manage their own transactions.
        if path is not None:
            self._db.execute("PRAGMA journal_mode=WAL")
        self._db.executescript(_SCHEMA)
        self.add_deployment("queries")
        self._db.execute(
            "CREATE INDEX IF NOT EXISTS queries_owner"
            " ON queries (deployment, username, kind)"
        )
        self._db.execute("DROP INDEX IF EXISTS queries_user")
        self._db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._db.execute("BEGIN")
            try:
                yield self._db
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
            self._db.execute("COMMIT")

    def add_schema(self, script: str) -> None:
        """Create another module's tables in this file (idempotent DDL)."""
        with self._lock:
            self._db.executescript(script)

    def add_deployment(self, table: str) -> None:
        """Give a table from before deployments a ``deployment`` column,
        its rows the legacy deployment's (idempotent)."""
        with self._lock:
            columns = {
                r["name"] for r in self._db.execute(f"PRAGMA table_info({table})")
            }
            if "deployment" in columns:
                return
            self._db.execute("BEGIN")
            self._db.execute(
                f"ALTER TABLE {table} ADD COLUMN deployment TEXT NOT NULL DEFAULT ''"
            )
            self._db.execute(
                f"UPDATE {table} SET deployment=?", (self.legacy_deployment,)
            )
            self._db.execute("COMMIT")

    def close(self) -> None:
        with self._lock:
            self._db.close()

    # Queries

    @staticmethod
    def _query(row: sqlite3.Row) -> StoredQuery:
        return StoredQuery(
            id=row["id"],
            kind=row["kind"],
            name=row["name"],
            description=row["description"],
            body=json.loads(row["body"]),
            position=row["position"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            last_run_at=row["last_run_at"],
            run_count=row["run_count"],
        )

    def queries(
        self, deployment: str, username: str
    ) -> tuple[list[StoredQuery], list[StoredQuery]]:
        """The user's saved queries in their order, and recent ones newest first."""
        with self.transaction() as db:
            saved = db.execute(
                "SELECT * FROM queries WHERE deployment=? AND username=? AND kind='saved' "
                "ORDER BY position, created_at",
                (deployment, username),
            ).fetchall()
            recent = db.execute(
                "SELECT * FROM queries WHERE deployment=? AND username=? AND kind='recent' "
                "ORDER BY last_run_at DESC",
                (deployment, username),
            ).fetchall()
        return [self._query(r) for r in saved], [self._query(r) for r in recent]

    def save_queries(
        self,
        deployment: str,
        username: str,
        items: list[tuple[str, str, dict[str, Any]]],
    ) -> list[StoredQuery]:
        """Save (name, description, body) queries after the user's others."""
        now = _now()
        created = []
        with self.transaction() as db:
            (last,) = db.execute(
                "SELECT COALESCE(MAX(position), 0) FROM queries "
                "WHERE deployment=? AND username=? AND kind='saved'",
                (deployment, username),
            ).fetchone()
            for i, (name, description, body) in enumerate(items, start=1):
                qid = uuid4().hex
                db.execute(
                    "INSERT INTO queries (id, deployment, username, kind, name,"
                    " description, body, fingerprint, position, created_at,"
                    " updated_at) VALUES (?, ?, ?, 'saved', ?, ?, ?, ?, ?, ?, ?)",
                    (
                        qid,
                        deployment,
                        username,
                        name,
                        description,
                        json.dumps(body),
                        fingerprint(body),
                        last + i,
                        now,
                        now,
                    ),
                )
                created.append(self._get(db, deployment, username, qid))
        return created

    @staticmethod
    def _get(
        db: sqlite3.Connection, deployment: str, username: str, qid: str
    ) -> StoredQuery:
        row = db.execute(
            "SELECT * FROM queries WHERE id=? AND deployment=? AND username=?",
            (qid, deployment, username),
        ).fetchone()
        if row is None:
            raise QueryNotFound(qid)
        return UserData._query(row)

    def update_query(
        self,
        deployment: str,
        username: str,
        qid: str,
        *,
        name: str | None = None,
        description: str | None = None,
        body: dict[str, Any] | None = None,
    ) -> StoredQuery:
        """Rename, describe or replace a saved query; a recent one becomes saved."""
        with self.transaction() as db:
            current = self._get(db, deployment, username, qid)
            sets = {"updated_at": _now()}
            if name is not None:
                sets["name"] = name
            if description is not None:
                sets["description"] = description
            if body is not None:
                sets["body"] = json.dumps(body)
                sets["fingerprint"] = fingerprint(body)
            if current.kind == "recent" and name is not None:
                (last,) = db.execute(
                    "SELECT COALESCE(MAX(position), 0) FROM queries "
                    "WHERE deployment=? AND username=? AND kind='saved'",
                    (deployment, username),
                ).fetchone()
                sets["kind"] = "saved"
                sets["position"] = last + 1
            columns = ", ".join(f"{k}=?" for k in sets)
            db.execute(
                f"UPDATE queries SET {columns} WHERE id=? AND deployment=? AND username=?",
                (*sets.values(), qid, deployment, username),
            )
            return self._get(db, deployment, username, qid)

    def delete_query(self, deployment: str, username: str, qid: str) -> None:
        with self.transaction() as db:
            gone = db.execute(
                "DELETE FROM queries WHERE id=? AND deployment=? AND username=?",
                (qid, deployment, username),
            ).rowcount
        if not gone:
            raise QueryNotFound(qid)

    def clear_recent(self, deployment: str, username: str) -> None:
        with self.transaction() as db:
            db.execute(
                "DELETE FROM queries WHERE deployment=? AND username=? AND kind='recent'",
                (deployment, username),
            )

    def reorder(self, deployment: str, username: str, ids: list[str]) -> None:
        """Put saved queries in this order; ones not named keep theirs after."""
        with self.transaction() as db:
            for position, qid in enumerate(ids):
                db.execute(
                    "UPDATE queries SET position=? WHERE id=? AND deployment=? AND username=? "
                    "AND kind='saved'",
                    (position - len(ids), qid, deployment, username),
                )

    def record_run(
        self, deployment: str, username: str, body: dict[str, Any]
    ) -> StoredQuery:
        """Note a query was run: it tops the recent list (once), and saved
        queries asking the same thing count the run too."""
        now = _now()
        fp = fingerprint(body)
        with self.transaction() as db:
            db.execute(
                "UPDATE queries SET last_run_at=?, run_count=run_count+1 "
                "WHERE deployment=? AND username=? AND fingerprint=? AND kind='saved'",
                (now, deployment, username, fp),
            )
            row = db.execute(
                "SELECT id FROM queries WHERE deployment=? AND username=? AND fingerprint=? "
                "AND kind='recent'",
                (deployment, username, fp),
            ).fetchone()
            if row:
                qid = row["id"]
                db.execute(
                    "UPDATE queries SET body=?, last_run_at=?, updated_at=?, "
                    "run_count=run_count+1 WHERE id=?",
                    (json.dumps(body), now, now, qid),
                )
            else:
                qid = uuid4().hex
                db.execute(
                    "INSERT INTO queries (id, deployment, username, kind, body,"
                    " fingerprint, created_at, updated_at, last_run_at, run_count)"
                    " VALUES (?, ?, ?, 'recent', ?, ?, ?, ?, ?, 1)",
                    (qid, deployment, username, json.dumps(body), fp, now, now, now),
                )
            db.execute(
                "DELETE FROM queries WHERE deployment=? AND username=? AND kind='recent' AND id NOT IN"
                " (SELECT id FROM queries WHERE deployment=? AND username=? AND kind='recent'"
                " ORDER BY last_run_at DESC LIMIT ?)",
                (deployment, username, deployment, username, RECENT_LIMIT),
            )
            return self._get(db, deployment, username, qid)

    # Preferences

    def prefs(self, username: str) -> dict[str, Any]:
        with self.transaction() as db:
            rows = db.execute(
                "SELECT key, value FROM prefs WHERE username=?", (username,)
            ).fetchall()
        return {r["key"]: json.loads(r["value"]) for r in rows}

    def set_prefs(self, username: str, values: dict[str, Any]) -> dict[str, Any]:
        """Merge preferences; a value of None removes that key."""
        now = _now()
        with self.transaction() as db:
            for key, value in values.items():
                if value is None:
                    db.execute(
                        "DELETE FROM prefs WHERE username=? AND key=?", (username, key)
                    )
                else:
                    db.execute(
                        "INSERT INTO prefs (username, key, value, updated_at)"
                        " VALUES (?, ?, ?, ?) ON CONFLICT (username, key)"
                        " DO UPDATE SET value=excluded.value,"
                        " updated_at=excluded.updated_at",
                        (username, key, json.dumps(value), now),
                    )
        return self.prefs(username)


__all__ = [
    "RECENT_LIMIT",
    "QueryNotFound",
    "StoredQuery",
    "UserData",
    "fingerprint",
]
