"""Bulk annotation operations without any UI or threading concerns.

:class:`AnnotationOperations` applies a change to many associations and
pushes each one to Annosaurus through
:class:`~vars_gridview.services.annotation_service.AnnotationService`. A
failed push rolls that association back to what the server still has, so a
caller never shows an edit that was not saved.
"""

from __future__ import annotations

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
        merged = {**association.data, **{k: box[k] for k in BOX_KEYS}}
        BoundingBoxAssociation.validate_data(merged)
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

    # Helpers

    def _mutate_and_push(
        self,
        associations: Sequence[BoundingBoxAssociation],
        mutate: Callable[[BoundingBoxAssociation], None],
    ) -> BulkResult:
        result = BulkResult()
        for assoc in associations:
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
