"""Per-session record of edits, so they can be undone and redone.

The server keeps the before and after states (and deleted records) rather
than trusting the client to send them back: undo can only restore what
this session itself changed. Clients hold the change ids and decide the
order; each browser tab keeps its own stack.
"""

from __future__ import annotations

import secrets
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID

from vars_gridview.server.registry import LocalizationRecord
from vars_gridview.services.annotation_operations import Deletion, EditStep
from vars_gridview.services.identity import IDENTITY_LINK


@dataclass
class Change:
    """One edit request, as far as it reached the server.

    Attributes:
        kind: ``edit`` changes boxes; ``delete`` and ``create`` remove and
            add them (each one's undo is the other's redo).
        records: Localizations involved, by their current UUID.
        steps: Before and after state of each edited box.
        deletion: For deletes, what was removed.
        delete_dangling: Whether the delete took emptied observations too.
        undone: Whether the change is currently undone.
    """

    kind: Literal["edit", "delete", "create", "identity"]
    records: dict[UUID, LocalizationRecord]
    steps: list[EditStep] = field(default_factory=list)
    deletion: Deletion | None = None
    delete_dangling: bool = False
    # identity: (observation, before, after) for each observation, of *link*.
    identities: list[tuple[UUID, str | None, str | None]] = field(default_factory=list)
    link: str = IDENTITY_LINK
    undone: bool = False


class History:
    """The most recent changes of one session, by id."""

    def __init__(self, limit: int = 200) -> None:
        self._limit = limit
        self._changes: OrderedDict[str, Change] = OrderedDict()
        self._lock = threading.Lock()

    def add(self, change: Change) -> str:
        change_id = secrets.token_urlsafe(9)
        with self._lock:
            self._changes[change_id] = change
            while len(self._changes) > self._limit:
                self._changes.popitem(last=False)
        return change_id

    def get(self, change_id: str) -> Change | None:
        with self._lock:
            return self._changes.get(change_id)

    def __len__(self) -> int:
        with self._lock:
            return len(self._changes)


__all__ = ["Change", "History"]
