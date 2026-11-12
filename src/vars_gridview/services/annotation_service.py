"""Annotation mutation service.

:class:`AnnotationService` is the **only** class that sends mutation requests
(create / update / delete) to Annosaurus.  All callers — controllers, UI slots
— must go through this service rather than calling ``lib.m3.operations``
functions directly.
"""

from __future__ import annotations

import json
import logging
from uuid import UUID

from vars_gridview.lib.annotation.association import BoundingBoxAssociation
from vars_gridview.lib.annotation.observation import Observation
from vars_gridview.lib.m3.clients import AnnosaurusClient

_log = logging.getLogger(__name__)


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

    # ── Association mutations ──────────────────────────────────────────────────

    def push_changes(
        self,
        assoc: BoundingBoxAssociation,
        observer: str | None = None,
    ) -> None:
        """Flush all dirty state on *assoc* to Annosaurus.

        Checks the three dirty flags on *assoc* and issues only the HTTP calls
        that are actually needed.  Clears flags on success.

        Args:
            assoc: The association to persist.
            observer: Override for the observer username; falls back to
                :attr:`observer`.

        Raises:
            requests.HTTPError: On any Annosaurus error.
        """
        if assoc.deleted:
            return

        obs = observer or self._observer
        do_modify_box = False

        if assoc._dirty_concept:
            self._update_observation_concept(assoc.observation, assoc.concept, obs)
            assoc.observation.observer = obs
            assoc._dirty_concept = False
            do_modify_box = True

        if assoc._dirty_part:
            self._update_association_part(assoc.uuid, assoc.part)
            assoc._dirty_part = False
            do_modify_box = True

        if assoc._dirty_box:
            do_modify_box = True

        if do_modify_box:
            self._update_bounding_box_data(assoc.uuid, assoc.data)
            # Only now has the box data reached the server; clearing the flag
            # earlier lost the edit (and its rollback) when this call failed.
            assoc._dirty_box = False

    def delete_association(self, assoc: BoundingBoxAssociation) -> None:
        """Delete *assoc* from Annosaurus and mark it locally as deleted.

        Args:
            assoc: Association to remove.

        Raises:
            requests.HTTPError: On network failure.
        """
        response = self._client.delete_association(str(assoc.uuid))
        response.raise_for_status()
        assoc.deleted = True
        _log.debug(f"Deleted association {assoc.uuid}")

    def delete_observation(self, observation_uuid: UUID) -> None:
        """Delete an entire observation (and all its associations) by UUID.

        Args:
            observation_uuid: UUID of the observation to remove.

        Raises:
            requests.HTTPError: On network failure.
        """
        response = self._client.delete_observation(str(observation_uuid))
        response.raise_for_status()
        _log.debug(f"Deleted observation {observation_uuid}")

    def delete_associations(self, association_uuids: list[UUID]) -> None:
        """Delete many associations in one request.

        Raises:
            requests.HTTPError: On any Annosaurus error.
        """
        response = self._client.delete_associations([str(u) for u in association_uuids])
        response.raise_for_status()

    def delete_observations(self, observation_uuids: list[UUID]) -> None:
        """Delete many observations, with all their associations, in one request.

        Raises:
            requests.HTTPError: On any Annosaurus error.
        """
        response = self._client.delete_observations([str(u) for u in observation_uuids])
        response.raise_for_status()

    def create_association(self, observation_uuid: UUID, association: dict) -> dict:
        """Add an association to an existing observation; returns the new record.

        *association* holds ``link_name``, ``to_concept``, ``link_value`` and
        optionally ``mime_type``. Annosaurus assigns a new UUID.

        Raises:
            requests.HTTPError: On any Annosaurus error.
        """
        data = {
            "observation_uuid": str(observation_uuid),
            "link_name": association["link_name"],
            "to_concept": association.get("to_concept") or "self",
            "link_value": association.get("link_value") or "",
        }
        if association.get("mime_type"):
            data["mime_type"] = association["mime_type"]
        response = self._client.create_association(data)
        response.raise_for_status()
        return response.json()

    def create_annotations(self, annotations: list[dict]) -> list[dict]:
        """Create annotations in bulk, keeping any UUIDs they carry.

        Raises:
            requests.HTTPError: On any Annosaurus error.
        """
        response = self._client.create_annotations(annotations)
        response.raise_for_status()
        return response.json()

    def update_box_data(self, association_uuid: UUID, data: dict) -> None:
        """Replace a box's ``link_value`` JSON.

        Raises:
            requests.HTTPError: On any Annosaurus error.
        """
        self._update_bounding_box_data(association_uuid, data)

    def set_association_value(self, association_uuid: UUID, link_value: str) -> None:
        """Change an association's ``link_value``.

        Raises:
            requests.HTTPError: On any Annosaurus error.
        """
        response = self._client.update_association(
            str(association_uuid), {"link_value": link_value}
        )
        response.raise_for_status()

    def get_imaged_moment(self, imaged_moment_uuid: UUID) -> dict:
        """Return an imaged moment with its image references and ancillary data.

        Raises:
            requests.HTTPError: On network failure.
        """
        response = self._client.get_imaged_moment(str(imaged_moment_uuid))
        response.raise_for_status()
        return response.json()

    def get_observation(self, observation_uuid: UUID) -> dict:
        """Return the observation as Annosaurus has it now, with associations.

        Raises:
            requests.HTTPError: On network failure.
        """
        response = self._client.get_observation(str(observation_uuid))
        response.raise_for_status()
        return response.json()

    def get_observation_bounding_box_association_uuids(
        self, observation_uuid: UUID
    ) -> set[UUID]:
        """Return UUIDs of bounding-box associations for an observation.

        Args:
            observation_uuid: UUID of the observation to inspect.

        Returns:
            Set of association UUIDs whose ``link_name`` is ``"bounding box"``.

        Raises:
            requests.HTTPError: On network failure.
            ValueError: If an association UUID in the response is malformed.
        """
        observation = self.get_observation(observation_uuid)

        uuids: set[UUID] = set()
        for association in observation.get("associations", []):
            if association.get("link_name") != "bounding box":
                continue
            uuids.add(UUID(str(association.get("uuid"))))
        return uuids

    # ── Private helpers ────────────────────────────────────────────────────────

    def _update_observation_concept(
        self, observation: Observation, concept: str, observer: str
    ) -> None:
        # Annosaurus sets observation_timestamp to "now" unless it is sent,
        # which would rewrite when the observation was made.
        if observation.observation_timestamp is None:
            current = self.get_observation(observation.uuid)
            observation.observation_timestamp = current.get("observation_timestamp")
        data = {"concept": concept, "observer": observer}
        if observation.observation_timestamp:
            data["observation_timestamp"] = observation.observation_timestamp
        response = self._client.update_observation(str(observation.uuid), data)
        response.raise_for_status()
        _log.debug(f"Updated concept for observation {observation.uuid} to {concept!r}")

    def _update_association_part(self, association_uuid: UUID, part: str) -> None:
        response = self._client.update_association(
            str(association_uuid), {"to_concept": part}
        )
        response.raise_for_status()
        _log.debug(f"Updated part for association {association_uuid} → {part!r}")

    def _update_bounding_box_data(self, association_uuid: UUID, box_data: dict) -> None:
        response = self._client.update_association(
            str(association_uuid), {"link_value": json.dumps(box_data)}
        )
        response.raise_for_status()
        _log.debug(f"Updated bounding box data for association {association_uuid}")


__all__ = ["AnnotationService"]
