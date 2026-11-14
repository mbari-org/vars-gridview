"""Class sign-offs: someone checked a frame for one concept.

Following LVIS, coverage is per frame and per class. A sign-off for a
concept says every object of that exact concept on the frame is boxed
(exhaustive), or, when it records no boxes, that the concept is absent
(negative). Concepts without a sign-off are unknown for the frame. Concepts
are matched exactly, never through the taxonomy, since the taxonomy changes.

VARS has no place for this, so GridView keeps it, shared by everyone. A
frame is known by its imaged moments (usually one); each sign-off records
the frame's boxes of the concept at the time, so later changes show.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone

from vars_gridview.server.registry import LocalizationRecord
from vars_gridview.server.schemas import Constraint
from vars_gridview.server.userdata import UserData

_SCHEMA = """
CREATE TABLE IF NOT EXISTS class_signoffs (
    moment_uuid TEXT NOT NULL,
    concept TEXT NOT NULL,
    username TEXT NOT NULL,
    signed_at TEXT NOT NULL,
    boxes TEXT NOT NULL,
    PRIMARY KEY (moment_uuid, concept)
);
"""

_BATCH = 500


@dataclass(frozen=True)
class SignOff:
    moments: list[str]
    concept: str
    username: str
    signed_at: str
    boxes: list[str] = field(default_factory=list)

    @property
    def negative(self) -> bool:
        """Checked, and the concept is not on the frame."""
        return not self.boxes


class Coverage:
    """Sign-offs by imaged moment and concept, in the server's database."""

    def __init__(self, data: UserData) -> None:
        self._data = data
        data.add_schema(_SCHEMA)

    def sign(
        self,
        moments: list[str],
        concept: str,
        boxes: list[str],
        username: str,
    ) -> SignOff:
        """Record that the frame on *moments* holds exactly *boxes* of *concept*."""
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        moments = sorted(set(moments))
        boxes = sorted(set(boxes))
        encoded = json.dumps(boxes)
        with self._data.transaction() as db:
            db.executemany(
                "INSERT OR REPLACE INTO class_signoffs VALUES (?, ?, ?, ?, ?)",
                [(m, concept, username, now, encoded) for m in moments],
            )
        return SignOff(moments, concept, username, now, boxes)

    def reopen(self, moments: list[str], concepts: list[str]) -> None:
        with self._data.transaction() as db:
            db.executemany(
                "DELETE FROM class_signoffs WHERE moment_uuid = ? AND concept = ?",
                [(m, c) for m in set(moments) for c in set(concepts)],
            )

    def lookup(self, moments: list[str]) -> dict[str, list[SignOff]]:
        """Sign-offs by moment, for those of *moments* that have any."""
        out: dict[str, list[SignOff]] = {}
        unique = sorted(set(moments))
        with self._data.transaction() as db:
            for start in range(0, len(unique), _BATCH):
                batch = unique[start : start + _BATCH]
                marks = ",".join("?" * len(batch))
                rows = db.execute(
                    f"SELECT * FROM class_signoffs WHERE moment_uuid IN ({marks})"
                    " ORDER BY concept",
                    batch,
                ).fetchall()
                for row in rows:
                    out.setdefault(row["moment_uuid"], []).append(_signoff(row))
        return out

    def signed_for(self, concepts: list[str]) -> dict[str, set[str]]:
        """Moments signed off for every one of *concepts*, with the boxes
        recorded for them."""
        wanted = set(concepts)
        found: dict[str, dict[str, list[str]]] = {}
        unique = sorted(wanted)
        with self._data.transaction() as db:
            for start in range(0, len(unique), _BATCH):
                batch = unique[start : start + _BATCH]
                marks = ",".join("?" * len(batch))
                rows = db.execute(
                    "SELECT moment_uuid, concept, boxes FROM class_signoffs"
                    f" WHERE concept IN ({marks})",
                    batch,
                ).fetchall()
                for row in rows:
                    found.setdefault(row["moment_uuid"], {})[row["concept"]] = (
                        json.loads(row["boxes"])
                    )
        return {
            m: {u for boxes in by.values() for u in boxes}
            for m, by in found.items()
            if set(by) == wanted
        }

    def counts(self) -> dict[str, tuple[int, int]]:
        """Per concept: moments signed off exhaustive (with boxes), and
        negative (none there)."""
        with self._data.transaction() as db:
            rows = db.execute(
                "SELECT concept, boxes = '[]' AS negative, COUNT(*) AS n"
                " FROM class_signoffs GROUP BY concept, negative"
            ).fetchall()
        out: dict[str, tuple[int, int]] = {}
        for r in rows:
            exhaustive, negative = out.get(r["concept"], (0, 0))
            if r["negative"]:
                negative += r["n"]
            else:
                exhaustive += r["n"]
            out[r["concept"]] = (exhaustive, negative)
        return out

    def all(self) -> list[SignOff]:
        """Every sign-off, oldest first, one per moment and concept."""
        with self._data.transaction() as db:
            rows = db.execute(
                "SELECT * FROM class_signoffs ORDER BY signed_at, moment_uuid, concept"
            ).fetchall()
        return [_signoff(r) for r in rows]


def _signoff(row) -> SignOff:
    return SignOff(
        [row["moment_uuid"]],
        row["concept"],
        row["username"],
        row["signed_at"],
        json.loads(row["boxes"]),
    )


# Query filters on sign-offs; not Annosaurus columns, so the server applies them.
SIGNED_OFF_FOR = "signed_off_for"
NOT_SIGNED_OFF_FOR = "not_signed_off_for"


@dataclass(frozen=True)
class CoverageTerms:
    """The sign-off filters of a query, split from its VARS constraints."""

    constraints: list[Constraint]
    signed: list[str]
    unsigned: list[str]


def split_terms(constraints: list[Constraint]) -> CoverageTerms:
    rest: list[Constraint] = []
    signed: list[str] = []
    unsigned: list[str] = []
    for c in constraints:
        values = [c.equals] if c.equals is not None else list(c.in_ or [])
        if c.column == SIGNED_OFF_FOR:
            signed.extend(values)
        elif c.column == NOT_SIGNED_OFF_FOR:
            unsigned.extend(values)
        else:
            rest.append(c)
    return CoverageTerms(rest, sorted(set(signed)), sorted(set(unsigned)))


def drop_covered(
    records: list[LocalizationRecord],
    concepts: list[str],
    signed: dict[str, set[str]],
) -> list[LocalizationRecord]:
    """Leave out boxes on moments signed off for all *concepts*, unless a box
    of one of them there was not recorded at sign-off (the frame changed)."""
    wanted = set(concepts)
    changed = {
        m
        for r in records
        if (m := str(r.association.observation.imaged_moment_uuid)) in signed
        and r.association.concept in wanted
        and str(r.association.uuid) not in signed[m]
    }
    return [
        r
        for r in records
        if (m := str(r.association.observation.imaged_moment_uuid)) not in signed
        or m in changed
    ]
