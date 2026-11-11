"""Bulk annotation operations without any UI or threading concerns.

:class:`AnnotationOperations` applies a change to many associations and
pushes each one to Annosaurus through
:class:`~vars_gridview.services.annotation_service.AnnotationService`.

Each edit first reloads the association from Annosaurus, because a push
writes the whole box record: editing a stale copy would undo whatever
someone else changed since it was loaded. A failed push rolls the
association back to what the server still has.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from uuid import UUID

from vars_gridview.lib.annotation.association import BoundingBoxAssociation
from vars_gridview.services.annotation_service import AnnotationService
from vars_gridview.services.knowledge_base_service import KnowledgeBaseService

BOX_KEYS = ("x", "y", "width", "height")


class UnknownConceptError(ValueError):
    """Raised when a concept is not in the knowledge base."""


@dataclass
class BulkResult:
    """Outcome of a bulk operation.

    Attributes:
        succeeded: Associations whose change reached the server.
        failures: Error message per association UUID that failed.
    """

    succeeded: list[BoundingBoxAssociation] = field(default_factory=list)
    failures: dict[UUID, str] = field(default_factory=dict)


class AnnotationOperations:
    """Label, verify, flag, resize and delete localizations in bulk."""

    def __init__(
        self, annotations: AnnotationService, knowledge_base: KnowledgeBaseService
    ) -> None:
        self._annotations = annotations
        self._kb = knowledge_base

    @property
    def observer(self) -> str:
        """Username recorded as observer and verifier."""
        return self._annotations.observer

    def canonical_concept(self, concept: str) -> str:
        """Return the knowledge base's name for *concept* (resolves aliases).

        Raises:
            UnknownConceptError: If the knowledge base does not know it.
        """
        name = self._kb.get_concept_name(concept)
        if not name:
            raise UnknownConceptError(f"'{concept}' is not in the knowledge base")
        return name

    # Mutations

    def label(
        self,
        associations: Sequence[BoundingBoxAssociation],
        concept: str | None,
        part: str | None,
    ) -> BulkResult:
        """Set concept and/or part (``None`` leaves it) and verify each box.

        *concept* must already be canonical; see :meth:`canonical_concept`.
        """
        return self._mutate_and_push(
            associations,
            lambda a: a.set_verified_concept(concept, part, self.observer),
        )

    def set_verified(
        self, associations: Sequence[BoundingBoxAssociation], verified: bool
    ) -> BulkResult:
        if verified:
            return self._mutate_and_push(
                associations, lambda a: a.verify(self.observer)
            )
        return self._mutate_and_push(associations, lambda a: a.unverify())

    def set_training(
        self, associations: Sequence[BoundingBoxAssociation], training: bool
    ) -> BulkResult:
        if training:
            return self._mutate_and_push(associations, lambda a: a.mark_for_training())
        return self._mutate_and_push(associations, lambda a: a.unmark_for_training())

    def verify_and_train(
        self, associations: Sequence[BoundingBoxAssociation]
    ) -> BulkResult:
        def mutate(assoc: BoundingBoxAssociation) -> None:
            assoc.verify(self.observer)
            assoc.mark_for_training()

        return self._mutate_and_push(associations, mutate)

    def update_box(
        self, association: BoundingBoxAssociation, box: dict[str, int]
    ) -> BulkResult:
        """Move/resize one box.

        Raises:
            KeyError, ValueError: If *box* is not a valid bounding box.
        """
        BoundingBoxAssociation.validate_data({k: box[k] for k in BOX_KEYS})
        return self._mutate_and_push(
            [association], lambda a: a.update_data(**{k: box[k] for k in BOX_KEYS})
        )

    def plan_delete(self, associations: Sequence[BoundingBoxAssociation]) -> set[UUID]:
        """Return observations that would be left with no boxes after a delete.

        Raises:
            RuntimeError: If any observation could not be inspected.
        """
        selected = {a.uuid for a in associations}
        dangling: set[UUID] = set()
        failures: list[str] = []
        for observation_uuid in {a.observation.uuid for a in associations}:
            try:
                existing = (
                    self._annotations.get_observation_bounding_box_association_uuids(
                        observation_uuid
                    )
                )
            except Exception as exc:  # noqa: BLE001
                failures.append(f"{observation_uuid}: {exc}")
                continue
            if not existing - selected:
                dangling.add(observation_uuid)
        if failures:
            raise RuntimeError(
                "Could not inspect observations before deleting:\n"
                + "\n".join(failures)
            )
        return dangling

    def delete(
        self,
        associations: Sequence[BoundingBoxAssociation],
        dangling_observation_uuids: set[UUID] | None = None,
    ) -> BulkResult:
        """Delete boxes; whole observations in *dangling_observation_uuids*."""
        dangling = dangling_observation_uuids or set()
        result = BulkResult()
        deleted_observations: set[UUID] = set()
        for assoc in associations:
            observation_uuid = assoc.observation.uuid
            try:
                if observation_uuid in dangling:
                    if observation_uuid not in deleted_observations:
                        self._annotations.delete_observation(observation_uuid)
                        deleted_observations.add(observation_uuid)
                    assoc.deleted = True
                else:
                    self._annotations.delete_association(assoc)
            except Exception as exc:  # noqa: BLE001
                result.failures[assoc.uuid] = str(exc)
            else:
                result.succeeded.append(assoc)
        return result

    def refresh(
        self, associations: Sequence[BoundingBoxAssociation]
    ) -> dict[UUID, str]:
        """Reload *associations* from Annosaurus, one request per observation.

        Returns:
            An error message per association that could not be reloaded,
            including ones someone else deleted (those are marked deleted).
        """
        failures: dict[UUID, str] = {}
        by_observation: dict[UUID, list[BoundingBoxAssociation]] = {}
        for assoc in associations:
            by_observation.setdefault(assoc.observation.uuid, []).append(assoc)
        for observation_uuid, group in by_observation.items():
            try:
                observation = self._annotations.get_observation(observation_uuid)
            except Exception as exc:  # noqa: BLE001
                status = getattr(getattr(exc, "response", None), "status_code", None)
                for assoc in group:
                    if status == 404:
                        assoc.deleted = True
                        failures[assoc.uuid] = "Deleted by someone else"
                    else:
                        failures[assoc.uuid] = f"Could not reload: {exc}"
                continue
            remote = {
                str(a.get("uuid", "")).lower(): a
                for a in observation.get("associations", [])
                if a.get("link_name") == "bounding box"
            }
            for assoc in group:
                current = remote.get(str(assoc.uuid))
                if current is None:
                    assoc.deleted = True
                    failures[assoc.uuid] = "Deleted by someone else"
                    continue
                try:
                    assoc.load_remote(
                        observation.get("concept", assoc.concept),
                        current.get("to_concept") or "self",
                        json.loads(current.get("link_value") or "{}"),
                    )
                except (KeyError, ValueError) as exc:
                    failures[assoc.uuid] = f"Server copy is not a valid box: {exc}"
        return failures

    # Helpers

    def _mutate_and_push(
        self,
        associations: Sequence[BoundingBoxAssociation],
        mutate: Callable[[BoundingBoxAssociation], None],
    ) -> BulkResult:
        result = BulkResult(failures=self.refresh(associations))
        for assoc in associations:
            if assoc.uuid in result.failures:
                continue
            snapshot = assoc.snapshot()
            mutate(assoc)
            try:
                self._annotations.push_changes(assoc)
            except Exception as exc:  # noqa: BLE001
                assoc.revert_unpushed(snapshot)
                result.failures[assoc.uuid] = str(exc)
            else:
                result.succeeded.append(assoc)
        return result


__all__ = [
    "BOX_KEYS",
    "AnnotationOperations",
    "BulkResult",
    "UnknownConceptError",
]
