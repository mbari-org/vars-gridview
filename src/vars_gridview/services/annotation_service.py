"""Annotation mutation service.

:class:`AnnotationService` is the **only** class that sends mutation requests
(create / update / delete) to Annosaurus.  All callers — controllers, UI slots
— must go through this service rather than calling ``lib.m3.operations``
functions directly.
"""

from __future__ import annotations

import logging
import threading
from dataclasses import dataclass, field
from enum import Enum
from uuid import UUID

import requests

from vars_gridview.lib.annotation.localization import (
    BOUNDING_BOX,
    BoundingBoxLocalization,
    LocalizationRecord,
)
from vars_gridview.lib.m3.clients import AnnosaurusClient

_log = logging.getLogger(__name__)


class SaveOutcome(Enum):
    """What a save did to a localization."""

    SAVED = "saved"  # written; the model holds the stored record
    UNCHANGED = "unchanged"  # nothing was dirty (or it was already deleted)
    RELOADED = "reloaded"  # someone else changed it first; the model holds theirs
    GONE = "gone"  # it or its observation no longer exists; marked deleted


@dataclass
class SaveReport:
    """Localizations a group of saves reloaded or found gone (thread-safe)."""

    reloaded: list[BoundingBoxLocalization] = field(default_factory=list)
    gone: list[BoundingBoxLocalization] = field(default_factory=list)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def add(self, loc: BoundingBoxLocalization, outcome: SaveOutcome) -> None:
        with self._lock:
            if outcome is SaveOutcome.RELOADED:
                self.reloaded.append(loc)
            elif outcome is SaveOutcome.GONE:
                self.gone.append(loc)

    def __bool__(self) -> bool:
        return bool(self.reloaded or self.gone)


def reload_notice(reloaded: int, gone: int) -> str | None:
    """One line telling the user what changed under them, or ``None``."""
    parts = []
    if reloaded:
        noun = "box was" if reloaded == 1 else "boxes were"
        parts.append(f"{reloaded} {noun} changed by someone else and reloaded")
    if gone:
        noun = "box was" if gone == 1 else "boxes were"
        parts.append(f"{gone} {noun} deleted by someone else")
    if not parts:
        return None
    return "; ".join(parts) + ". Your edits to them were not saved."


class AnnotationService:
    """Encapsulates all Annosaurus mutation operations.

    Args:
        client: Authenticated :class:`~vars_gridview.lib.m3.clients.AnnosaurusClient`.
        default_observer: Username appended to observation updates when the
            caller does not supply one explicitly.
    """

    def __init__(self, client: AnnosaurusClient, default_observer: str) -> None:
        self._client = client
        self._observer = default_observer

    # ── Observer ───────────────────────────────────────────────────────────────

    @property
    def observer(self) -> str:
        """Current default observer username."""
        return self._observer

    @observer.setter
    def observer(self, value: str) -> None:
        self._observer = value

    # ── Localization mutations ─────────────────────────────────────────────────

    def push_changes(
        self,
        loc: BoundingBoxLocalization,
        observer: str | None = None,
    ) -> SaveOutcome:
        """Write the dirty state of *loc* to Annosaurus.

        Everything but the concept is one PUT of the whole localization with
        its stale-write token; the concept then goes to the observation. On a
        conflict the model takes the server's copy and the concept edit is
        dropped too, so nothing of the edit is half saved (R5.1).

        Raises:
            requests.HTTPError: On any other error; the model stays dirty so
                the next save retries it.
        """
        if loc.deleted or not loc.dirty:
            return SaveOutcome.UNCHANGED

        if loc.dirty_localization:
            response = self._client.put_localization(
                str(loc.observation.uuid), BOUNDING_BOX, loc.record.to_payload()
            )
            if response.status_code == 404:
                return self._gone(loc)
            if response.status_code == 409:
                current = (response.json() or {}).get("current")
                if not current:
                    return self._gone(loc)
                loc.apply_server_record(self._server_record(loc, current))
                loc.discard_concept_edit()
                _log.info(f"Localization {loc.uuid} changed elsewhere; reloaded")
                return SaveOutcome.RELOADED
            response.raise_for_status()
            loc.apply_server_record(self._server_record(loc, response.json()))

        if loc.dirty_concept:
            response = self._client.update_observation(
                str(loc.observation.uuid),
                {"concept": loc.concept, "observer": observer or self._observer},
            )
            if response.status_code == 404:
                return self._gone(loc)
            response.raise_for_status()
            loc.clear_dirty_concept()
        return SaveOutcome.SAVED

    def delete_localization(self, loc: BoundingBoxLocalization) -> SaveOutcome:
        """Delete *loc* (its observation stays) and mark it deleted.

        Raises:
            requests.HTTPError: On any error but 404 (already gone).
        """
        response = self._client.delete_localization(
            str(loc.observation.uuid), BOUNDING_BOX
        )
        loc.deleted = True
        if response.status_code == 404:
            return SaveOutcome.GONE
        try:
            response.raise_for_status()
        except requests.HTTPError:
            loc.deleted = False
            raise
        _log.debug(f"Deleted localization {loc.uuid}")
        return SaveOutcome.SAVED

    def delete_observation(self, observation_uuid: UUID) -> None:
        """Delete an entire observation (its associations and localizations).

        Raises:
            requests.HTTPError: On network failure.
        """
        response = self._client.delete_observation(str(observation_uuid))
        response.raise_for_status()
        _log.debug(f"Deleted observation {observation_uuid}")

    def observation_dependents(
        self, observation_uuid: UUID
    ) -> tuple[set[UUID], set[UUID]]:
        """UUIDs of an observation's associations and of its localizations.

        Raises:
            requests.HTTPError: On network failure.
        """
        response = self._client.get_observation(str(observation_uuid))
        response.raise_for_status()
        observation = response.json()
        associations = {
            UUID(str(a["uuid"])) for a in observation.get("associations", [])
        }
        localizations = {
            UUID(str(lo["uuid"])) for lo in observation.get("localizations", [])
        }
        return associations, localizations

    @staticmethod
    def _server_record(loc: BoundingBoxLocalization, body: dict) -> LocalizationRecord:
        """The server's row; the key it was addressed by fills in what it omits."""
        return LocalizationRecord.model_validate(
            {
                "observation_uuid": str(loc.observation.uuid),
                "localization_type": BOUNDING_BOX,
                **body,
            }
        )

    @staticmethod
    def _gone(loc: BoundingBoxLocalization) -> SaveOutcome:
        loc.deleted = True
        _log.info(f"Localization {loc.uuid} no longer exists")
        return SaveOutcome.GONE


__all__ = ["AnnotationService", "SaveOutcome", "SaveReport", "reload_notice"]
