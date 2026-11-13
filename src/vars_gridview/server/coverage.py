"""Frame sign-offs: someone checked that every object on a frame is boxed.

VARS has no place for a fact about a whole frame, so GridView keeps it,
shared by everyone. A frame is known by its imaged moments (usually one);
each sign-off records the boxes on the frame at the time, so a frame whose
boxes change later can be told apart from one still complete.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone

from vars_gridview.server.userdata import UserData

_SCHEMA = """
CREATE TABLE IF NOT EXISTS frame_signoffs (
    moment_uuid TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    signed_at TEXT NOT NULL,
    boxes TEXT NOT NULL
);
"""


@dataclass(frozen=True)
class SignOff:
    moments: list[str]
    username: str
    signed_at: str
    boxes: list[str] = field(default_factory=list)


class Coverage:
    """Sign-offs by imaged moment, in the server's database."""

    def __init__(self, data: UserData) -> None:
        self._data = data
        data.add_schema(_SCHEMA)

    def sign(self, moments: list[str], boxes: list[str], username: str) -> SignOff:
        """Record that the frame on *moments* holds exactly *boxes*, all of it."""
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        moments = sorted(set(moments))
        boxes = sorted(set(boxes))
        encoded = json.dumps(boxes)
        with self._data.transaction() as db:
            db.executemany(
                "INSERT OR REPLACE INTO frame_signoffs VALUES (?, ?, ?, ?)",
                [(m, username, now, encoded) for m in moments],
            )
        return SignOff(moments, username, now, boxes)

    def reopen(self, moments: list[str]) -> None:
        with self._data.transaction() as db:
            db.executemany(
                "DELETE FROM frame_signoffs WHERE moment_uuid = ?",
                [(m,) for m in set(moments)],
            )

    def lookup(self, moments: list[str]) -> dict[str, SignOff]:
        """Sign-offs by moment, for those of *moments* that have one."""
        out: dict[str, SignOff] = {}
        unique = sorted(set(moments))
        with self._data.transaction() as db:
            for start in range(0, len(unique), 500):
                batch = unique[start : start + 500]
                marks = ",".join("?" * len(batch))
                rows = db.execute(
                    f"SELECT * FROM frame_signoffs WHERE moment_uuid IN ({marks})",
                    batch,
                ).fetchall()
                for row in rows:
                    out[row["moment_uuid"]] = _signoff(row)
        return out

    def all(self) -> list[SignOff]:
        """Every sign-off, oldest first, one per moment."""
        with self._data.transaction() as db:
            rows = db.execute(
                "SELECT * FROM frame_signoffs ORDER BY signed_at, moment_uuid"
            ).fetchall()
        return [_signoff(r) for r in rows]


def _signoff(row) -> SignOff:
    return SignOff(
        [row["moment_uuid"]],
        row["username"],
        row["signed_at"],
        json.loads(row["boxes"]),
    )
