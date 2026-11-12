"""Bulk annotation operations without any UI concerns.

:class:`AnnotationOperations` applies a change to many associations and
pushes each one to Annosaurus through
:class:`~vars_gridview.services.annotation_service.AnnotationService`.

Each edit first reloads the association from Annosaurus, because a push
writes the whole box record: editing a stale copy would undo whatever
someone else changed since it was loaded. A failed push rolls the
association back to what the server still has.

Every change records the before and after state of each box (and, for
deletes, enough of the removed records to recreate them), so callers can
undo and redo it. Undo and redo only touch boxes nobody has changed since.

Observations are worked on in parallel; boxes of one observation share its
concept, so they are always handled in order by a single worker.
"""

from __future__ import annotations

import copy
import json
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime
from uuid import UUID, uuid4

from vars_gridview.lib.annotation.association import BoundingBoxAssociation
from vars_gridview.lib.annotation.observation import Observation
from vars_gridview.services.annotation_service import AnnotationService
from vars_gridview.services.knowledge_base_service import KnowledgeBaseService

BOX_KEYS = ("x", "y", "width", "height")
BOX_LINK_NAME = "bounding box"
DELETED_ELSEWHERE = "Deleted by someone else"
CHANGED_ELSEWHERE = "Changed by someone else since"


class UnknownConceptError(ValueError):
    """Raised when a concept is not in the knowledge base."""


class _Conflict(Exception):
    """A box is not in the state an undo or redo expects."""


@dataclass(frozen=True)
class BoxState:
    """Everything an edit can change on one box."""

    concept: str
    observer: str
    to_concept: str
    data: dict

    @classmethod
    def of(cls, assoc: BoundingBoxAssociation) -> BoxState:
        return cls(assoc.concept, assoc.observation.observer, assoc.part, assoc.data)

    def same_content(self, other: BoxState) -> bool:
        """Equal apart from the observer, which every concept edit rewrites."""
        return (self.concept, self.to_concept, self.data) == (
            other.concept,
            other.to_concept,
            other.data,
        )


@dataclass
class EditStep:
    """One box's state before and after an edit."""

    association: BoundingBoxAssociation
    before: BoxState
    after: BoxState


@dataclass
class DeletedObservation:
    """An observation deleted whole, with what is needed to recreate it."""

    observation: dict
    imaged_moment: dict


@dataclass
class Deletion:
    """What a delete removed.

    Attributes:
        associations: Boxes deleted, in request order.
        links: Server record of each box deleted on its own, by UUID.
        observations: Observations deleted whole, by UUID.
    """

    associations: list[BoundingBoxAssociation] = field(default_factory=list)
    links: dict[UUID, dict] = field(default_factory=dict)
    observations: dict[UUID, DeletedObservation] = field(default_factory=dict)


@dataclass
class BulkResult:
    """Outcome of a bulk operation.

    Attributes:
        succeeded: Associations whose change reached the server.
        failures: Error message per association UUID that failed.
        steps: Before and after state of each box that actually changed.
        deletion: For deletes, what was removed.
        restored: For undone deletes, the recreated box per old UUID.
    """

    succeeded: list[BoundingBoxAssociation] = field(default_factory=list)
    failures: dict[UUID, str] = field(default_factory=dict)
    steps: list[EditStep] = field(default_factory=list)
    deletion: Deletion | None = None
    restored: dict[UUID, BoundingBoxAssociation] = field(default_factory=dict)


Mutation = Callable[[BoundingBoxAssociation], str | None]


class AnnotationOperations:
    """Label, verify, flag, resize and delete localizations in bulk.

    Args:
        annotations: Service that talks to Annosaurus.
        knowledge_base: Resolves concept names.
        max_workers: Observations reloaded and written at the same time.
    """

    def __init__(
        self,
        annotations: AnnotationService,
        knowledge_base: KnowledgeBaseService,
        max_workers: int = 8,
    ) -> None:
        self._annotations = annotations
        self._kb = knowledge_base
        self._max_workers = max_workers

    @property
    def annotations(self) -> AnnotationService:
        """The Annosaurus service, for edits outside these bulk operations."""
        return self._annotations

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

    def revert(self, steps: Sequence[EditStep]) -> BulkResult:
        """Put boxes back to their ``before`` state (undo)."""
        return self._restore_states([(s.association, s.after, s.before) for s in steps])

    def reapply(self, steps: Sequence[EditStep]) -> BulkResult:
        """Put boxes back to their ``after`` state (redo)."""
        return self._restore_states([(s.association, s.before, s.after) for s in steps])

    def replace_box_data(
        self,
        observation_uuid: UUID,
        association_uuid: UUID,
        expected_link_value: str,
        data: dict,
    ) -> None:
        """Save *data* as a box's JSON if nobody changed it since it was read.

        For boxes too broken to load as :class:`BoundingBoxAssociation`.

        Raises:
            LookupError: If the box is gone.
            RuntimeError: If its JSON changed since *expected_link_value*.
            requests.HTTPError: On any Annosaurus error.
        """
        BoundingBoxAssociation.validate_data(data)
        observation = self._annotations.get_observation(observation_uuid)
        current = _boxes(observation).get(str(association_uuid))
        if current is None:
            raise LookupError(DELETED_ELSEWHERE)
        if (current.get("link_value") or "") != expected_link_value:
            raise RuntimeError(CHANGED_ELSEWHERE)
        self._annotations.update_box_data(association_uuid, data)

    def create(
        self,
        *,
        imaged_moment_uuid: UUID,
        video_reference_uuid: UUID | str | None,
        recorded_timestamp: str | None,
        elapsed_time_millis: int | None,
        concept: str,
        part: str | None,
        box: dict,
        extra: dict | None = None,
        group: str | None = None,
    ) -> BoundingBoxAssociation:
        """Add a new observation with one box to an existing imaged moment.

        The box is verified by the current user, who drew it. *extra* adds
        keys to the box JSON (``image_reference_uuid`` for still images).
        *concept* must already be canonical.

        Raises:
            KeyError, ValueError: If *box* is not a valid bounding box.
            requests.HTTPError: On any Annosaurus error.
            RuntimeError: If Annosaurus did not return the new box.
        """
        data = {
            **{k: box[k] for k in BOX_KEYS},
            **(extra or {}),
            "verifier": self.observer,
        }
        BoundingBoxAssociation.validate_data(data)
        # Placeholders until Annosaurus, which makes its own, replies.
        observation_uuid, association_uuid = uuid4(), uuid4()
        now = datetime.now(UTC).isoformat().replace("+00:00", "Z")
        payload = {
            "imaged_moment_uuid": str(imaged_moment_uuid),
            "concept": concept,
            "observer": self.observer,
            "observation_timestamp": now,
            "associations": [
                {
                    "link_name": BOX_LINK_NAME,
                    "to_concept": part or "self",
                    "link_value": json.dumps(data),
                    "mime_type": "application/json",
                }
            ],
        }
        optional = {
            "video_reference_uuid": str(video_reference_uuid)
            if video_reference_uuid
            else None,
            "recorded_timestamp": recorded_timestamp,
            "elapsed_time_millis": elapsed_time_millis,
            "group": group,
        }
        payload |= {k: v for k, v in optional.items() if v is not None}
        created = self._annotations.create_annotations([payload])
        remote = _find_created(
            created,
            concept=concept,
            observer=self.observer,
            timestamp=now,
            boxes=[data],
        )
        stub = BoundingBoxAssociation(
            association_uuid,
            data,
            Observation(
                uuid=observation_uuid,
                concept=concept,
                observer=self.observer,
                group=group or "",
                imaged_moment_uuid=imaged_moment_uuid,
                observation_timestamp=now,
            ),
            part or "self",
        )
        match = _match_box(remote, stub) if remote else None
        if match is None:
            raise RuntimeError("Annosaurus did not return the new box")
        if remote.get("uuid"):
            stub.observation.uuid = UUID(str(remote["uuid"]))
        return BoundingBoxAssociation(
            UUID(str(match["uuid"])),
            json.loads(match["link_value"]),
            stub.observation,
            match.get("to_concept") or "self",
        )

    # Deletes

    def plan_delete(self, associations: Sequence[BoundingBoxAssociation]) -> set[UUID]:
        """Return observations that would be left with no boxes after a delete.

        Raises:
            RuntimeError: If any observation could not be inspected.
        """
        loaded = self._load_observations(associations)
        failures = [
            f"{uuid}: {value}"
            for uuid, value in loaded.items()
            if isinstance(value, Exception) and _status(value) != 404
        ]
        if failures:
            raise RuntimeError(
                "Could not inspect observations before deleting:\n"
                + "\n".join(failures)
            )
        return _dangling(associations, loaded)

    def delete(
        self,
        associations: Sequence[BoundingBoxAssociation],
        delete_dangling_observations: bool = False,
    ) -> BulkResult:
        """Delete boxes, in two requests at most.

        With *delete_dangling_observations*, observations that would be left
        without boxes are deleted whole (including any other associations).
        The result's ``deletion`` holds what :meth:`undelete` needs.
        """
        result = BulkResult(deletion=Deletion())
        loaded = self._load_observations(associations)
        result.failures.update(_sync(associations, loaded))
        live = [a for a in associations if a.uuid not in result.failures]
        dangling = _dangling(live, loaded) if delete_dangling_observations else set()

        # Recreating a whole observation needs its imaged moment's details.
        moments = self._parallel(
            lambda uuid: self._annotations.get_imaged_moment(
                loaded[uuid]["imaged_moment_uuid"]
                if loaded[uuid].get("imaged_moment_uuid")
                else _first(live, uuid).observation.imaged_moment_uuid
            ),
            sorted(dangling, key=str),
        )
        for uuid, moment in moments.items():
            if isinstance(moment, Exception):
                dangling.discard(uuid)
                for assoc in live:
                    if assoc.observation.uuid == uuid:
                        result.failures[assoc.uuid] = (
                            f"Could not prepare undo: {moment}"
                        )
            else:
                result.deletion.observations[uuid] = DeletedObservation(
                    loaded[uuid], moment
                )
        live = [a for a in live if a.uuid not in result.failures]

        alone = [a for a in live if a.observation.uuid not in dangling]
        whole = [a for a in live if a.observation.uuid in dangling]
        for batch, call in (
            (
                alone,
                lambda: self._annotations.delete_associations([a.uuid for a in alone]),
            ),
            (
                whole,
                lambda: self._annotations.delete_observations(
                    list(dict.fromkeys(a.observation.uuid for a in whole))
                ),
            ),
        ):
            if not batch:
                continue
            try:
                call()
            except Exception as exc:  # noqa: BLE001
                for assoc in batch:
                    result.failures[assoc.uuid] = str(exc)
                    result.deletion.observations.pop(assoc.observation.uuid, None)
                continue
            for assoc in batch:
                assoc.deleted = True
                result.succeeded.append(assoc)
                result.deletion.associations.append(assoc)
                if assoc.observation.uuid not in dangling:
                    result.deletion.links[assoc.uuid] = _remote_link(
                        loaded[assoc.observation.uuid], assoc.uuid
                    )
        return result

    def undelete(self, deletion: Deletion) -> BulkResult:
        """Recreate what :meth:`delete` removed.

        Whole observations come back with their original UUIDs. A box
        deleted on its own is added back to its observation, and Annosaurus
        gives it a new UUID. ``restored`` maps each old UUID to the box now
        on the server.
        """
        result = BulkResult()
        boxes = {a.uuid: a for a in deletion.associations}

        def recreate_box(uuid: UUID) -> BoundingBoxAssociation:
            old = boxes[uuid]
            link = deletion.links[uuid]
            created = self._annotations.create_association(old.observation.uuid, link)
            data = json.loads(created.get("link_value") or link["link_value"])
            new = BoundingBoxAssociation(
                UUID(str(created["uuid"])),
                data,
                old.observation,
                created.get("to_concept") or link.get("to_concept") or "self",
            )
            return new

        def recreate_observation(uuid: UUID) -> list[dict]:
            gone = deletion.observations[uuid]
            return self._annotations.create_annotations(
                [_annotation_payload(gone.observation, gone.imaged_moment)]
            )

        for uuid, outcome in self._parallel(recreate_box, list(deletion.links)).items():
            if isinstance(outcome, Exception):
                result.failures[uuid] = f"Could not restore: {outcome}"
            else:
                result.restored[uuid] = outcome
                result.succeeded.append(outcome)

        created = self._parallel(recreate_observation, list(deletion.observations))
        for observation_uuid, outcome in created.items():
            members = [
                a
                for a in deletion.associations
                if a.observation.uuid == observation_uuid
            ]
            if isinstance(outcome, Exception):
                for assoc in members:
                    result.failures[assoc.uuid] = f"Could not restore: {outcome}"
                continue
            gone = deletion.observations[observation_uuid].observation
            remote = _find_created(
                outcome,
                concept=gone.get("concept", ""),
                observer=gone.get("observer"),
                timestamp=gone.get("observation_timestamp"),
                boxes=_box_data(gone),
            )
            for assoc in members:
                match = _match_box(remote, assoc) if remote else None
                if match is None:
                    result.failures[assoc.uuid] = "Restored, but the box was not found"
                    continue
                if remote.get("uuid"):
                    assoc.observation.uuid = UUID(str(remote["uuid"]))
                new = BoundingBoxAssociation(
                    UUID(str(match["uuid"])),
                    json.loads(match["link_value"]),
                    assoc.observation,
                    match.get("to_concept") or "self",
                )
                result.restored[assoc.uuid] = new
                result.succeeded.append(new)
        return result

    def refresh(
        self, associations: Sequence[BoundingBoxAssociation]
    ) -> dict[UUID, str]:
        """Reload *associations* from Annosaurus, one request per observation.

        Returns:
            An error message per association that could not be reloaded,
            including ones someone else deleted (those are marked deleted).
        """
        return _sync(associations, self._load_observations(associations))

    # Helpers

    def _restore_states(
        self, plan: Sequence[tuple[BoundingBoxAssociation, BoxState, BoxState]]
    ) -> BulkResult:
        """Move each box from an expected state to a target state."""
        targets = {a.uuid: (expected, target) for a, expected, target in plan}

        def mutate(assoc: BoundingBoxAssociation) -> str:
            expected, target = targets[assoc.uuid]
            if not BoxState.of(assoc).same_content(expected):
                raise _Conflict(CHANGED_ELSEWHERE)
            assoc.apply_state(target.concept, target.to_concept, target.data)
            return target.observer

        return self._mutate_and_push([a for a, _, _ in plan], mutate)

    def _mutate_and_push(
        self,
        associations: Sequence[BoundingBoxAssociation],
        mutate: Callable[[BoundingBoxAssociation], str | None],
    ) -> BulkResult:
        """Reload, change and push each box.

        *mutate* may return an observer to record instead of the current
        user (undo puts the previous observer back), or raise
        :class:`_Conflict` to skip a box.
        """
        loaded = self._load_observations(associations)
        failures = _sync(associations, loaded)
        groups = _by_observation(a for a in associations if a.uuid not in failures)

        def work(group: list[BoundingBoxAssociation]) -> BulkResult:
            part = BulkResult()
            for assoc in group:
                before = BoxState.of(assoc)
                snapshot = assoc.snapshot()
                try:
                    observer = mutate(assoc)
                except _Conflict as exc:
                    part.failures[assoc.uuid] = str(exc)
                    continue
                try:
                    self._annotations.push_changes(assoc, observer)
                except Exception as exc:  # noqa: BLE001
                    assoc.revert_unpushed(snapshot)
                    part.failures[assoc.uuid] = str(exc)
                    continue
                part.succeeded.append(assoc)
                after = BoxState.of(assoc)
                if not after.same_content(before):
                    part.steps.append(EditStep(assoc, before, after))
            return part

        result = BulkResult(failures=failures)
        parts = self._parallel(work, list(groups.values()), key=lambda g: g[0].uuid)
        order = {a.uuid: i for i, a in enumerate(associations)}
        for part in parts.values():
            if isinstance(part, Exception):  # a bug, not an upstream failure
                raise part
            result.succeeded.extend(part.succeeded)
            result.failures.update(part.failures)
            result.steps.extend(part.steps)
        result.succeeded.sort(key=lambda a: order[a.uuid])
        result.steps.sort(key=lambda s: order[s.association.uuid])
        return result

    def _load_observations(
        self, associations: Sequence[BoundingBoxAssociation]
    ) -> dict[UUID, dict | Exception]:
        """Fetch each distinct observation once; errors are returned, not raised."""
        uuids = list(dict.fromkeys(a.observation.uuid for a in associations))
        return self._parallel(self._annotations.get_observation, uuids)

    def _parallel(self, fn, items: list, key=None) -> dict:
        """Run *fn* over *items* on a few threads; map key to result or error."""
        key = key or (lambda item: item)

        def call(item):
            try:
                return fn(item)
            except Exception as exc:  # noqa: BLE001
                return exc

        if len(items) <= 1:
            return {key(item): call(item) for item in items}
        with ThreadPoolExecutor(min(self._max_workers, len(items))) as pool:
            return dict(zip(map(key, items), pool.map(call, items), strict=True))


def _status(exc: Exception) -> int | None:
    return getattr(getattr(exc, "response", None), "status_code", None)


def _boxes(observation: dict) -> dict[str, dict]:
    return {
        str(a.get("uuid", "")).lower(): a
        for a in observation.get("associations", [])
        if a.get("link_name") == BOX_LINK_NAME
    }


def _by_observation(
    associations,
) -> dict[UUID, list[BoundingBoxAssociation]]:
    groups: dict[UUID, list[BoundingBoxAssociation]] = {}
    for assoc in associations:
        groups.setdefault(assoc.observation.uuid, []).append(assoc)
    return groups


def _first(associations, observation_uuid: UUID) -> BoundingBoxAssociation:
    return next(a for a in associations if a.observation.uuid == observation_uuid)


def _sync(
    associations: Sequence[BoundingBoxAssociation],
    loaded: dict[UUID, dict | Exception],
) -> dict[UUID, str]:
    """Load the fetched server state into each box; return per-box failures."""
    failures: dict[UUID, str] = {}
    for assoc in associations:
        observation = loaded[assoc.observation.uuid]
        if isinstance(observation, Exception):
            if _status(observation) == 404:
                assoc.deleted = True
                failures[assoc.uuid] = DELETED_ELSEWHERE
            else:
                failures[assoc.uuid] = f"Could not reload: {observation}"
            continue
        current = _boxes(observation).get(str(assoc.uuid))
        if current is None:
            assoc.deleted = True
            failures[assoc.uuid] = DELETED_ELSEWHERE
            continue
        try:
            assoc.load_remote(
                observation.get("concept", assoc.concept),
                current.get("to_concept") or "self",
                json.loads(current.get("link_value") or "{}"),
                observer=observation.get("observer"),
                observation_timestamp=observation.get("observation_timestamp"),
            )
        except (KeyError, ValueError) as exc:
            failures[assoc.uuid] = f"Server copy is not a valid box: {exc}"
    return failures


def _dangling(
    associations: Sequence[BoundingBoxAssociation],
    loaded: dict[UUID, dict | Exception],
) -> set[UUID]:
    """Observations whose boxes are all among *associations*."""
    selected = {str(a.uuid) for a in associations}
    dangling: set[UUID] = set()
    for assoc in associations:
        observation = loaded.get(assoc.observation.uuid)
        if isinstance(observation, dict) and not set(_boxes(observation)) - selected:
            dangling.add(assoc.observation.uuid)
    return dangling


def _remote_link(observation: dict, uuid: UUID) -> dict:
    link = _boxes(observation)[str(uuid)]
    return {
        "link_name": BOX_LINK_NAME,
        "to_concept": link.get("to_concept") or "self",
        "link_value": link.get("link_value") or "",
        "mime_type": link.get("mime_type"),
    }


_OBSERVATION_FIELDS = (
    "concept",
    "observer",
    "observation_timestamp",
    "group",
    "activity",
)
_MOMENT_FIELDS = (
    "video_reference_uuid",
    "timecode",
    "elapsed_time_millis",
    "recorded_timestamp",
)


def _annotation_payload(observation: dict, moment: dict) -> dict:
    """Annosaurus bulk-create body that recreates *observation* as it was.

    Annosaurus assigns new UUIDs on create, so none are sent.
    """
    payload = {k: observation[k] for k in _OBSERVATION_FIELDS if observation.get(k)}
    payload |= {k: moment[k] for k in _MOMENT_FIELDS if moment.get(k) is not None}
    payload["imaged_moment_uuid"] = moment.get("uuid") or observation.get(
        "imaged_moment_uuid"
    )
    if observation.get("duration_millis") is not None:
        payload["duration_millis"] = observation["duration_millis"]
    payload["associations"] = [
        {
            k: a[k]
            for k in ("link_name", "to_concept", "link_value", "mime_type")
            if a.get(k) is not None
        }
        for a in observation.get("associations", [])
    ]
    # Annosaurus drops an imaged moment along with its last observation when
    # it has no images; its ancillary data must then come back too.
    alone = len(moment.get("observations") or [observation]) <= 1
    if alone and not moment.get("image_references") and moment.get("ancillary_data"):
        payload["ancillary_data"] = copy.deepcopy(moment["ancillary_data"])
    return payload


def _find_created(
    created: list[dict],
    *,
    concept: str,
    observer: str | None,
    timestamp: str | None,
    boxes: list[dict],
) -> dict | None:
    """Find a just-created observation in a bulk-create reply.

    Annosaurus generates its own UUIDs (any sent are dropped) and replies
    with every observation on the imaged moment, so the new one is found by
    what it holds: concept, observer, boxes and, when there are look-alikes,
    its observation time.
    """
    matches = []
    for annotation in created or []:
        if annotation.get("concept") != concept:
            continue
        if (annotation.get("observer") or "") != (observer or ""):
            continue
        have = _box_data(annotation)
        if all(box in have for box in boxes):
            matches.append(annotation)
    if timestamp and len(matches) > 1:
        same = [
            a
            for a in matches
            if _same_instant(a.get("observation_timestamp"), timestamp)
        ]
        matches = same or matches
    if not matches:
        return None
    found = matches[-1]
    return {**found, "uuid": found.get("observation_uuid")}


def _box_data(observation: dict) -> list[dict]:
    data = []
    for association in observation.get("associations") or []:
        if association.get("link_name") != BOX_LINK_NAME:
            continue
        try:
            data.append(json.loads(association.get("link_value") or "{}"))
        except ValueError:
            continue
    return data


def _same_instant(a: str | None, b: str | None) -> bool:
    """Equal to the second; Annosaurus may store less precision than sent."""
    try:
        first, second = (
            datetime.fromisoformat(str(v).replace("Z", "+00:00")) for v in (a, b)
        )
    except (TypeError, ValueError):
        return False
    return abs((first - second).total_seconds()) < 1


def _match_box(observation: dict, assoc: BoundingBoxAssociation) -> dict | None:
    boxes = [
        a
        for a in observation.get("associations", [])
        if a.get("link_name") == BOX_LINK_NAME
    ]
    for box in boxes:
        if str(box.get("uuid", "")).lower() == str(assoc.uuid):
            return box
    for box in boxes:
        try:
            if json.loads(box.get("link_value") or "{}") == assoc.data:
                return box
        except ValueError:
            continue
    return None


__all__ = [
    "BOX_KEYS",
    "AnnotationOperations",
    "BoxState",
    "BulkResult",
    "Deletion",
    "EditStep",
    "UnknownConceptError",
]
