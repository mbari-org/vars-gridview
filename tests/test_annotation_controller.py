from uuid import UUID

from vars_gridview.controllers.annotation_controller import AnnotationController
from vars_gridview.services.annotation_service import SaveOutcome


class _FakeObservation:
    def __init__(self, uuid: str):
        self.uuid = UUID(uuid)


class _FakeAssoc:
    def __init__(
        self, uuid: str, observation_uuid: str = "00000000-0000-0000-0000-000000000000"
    ):
        self.uuid = (
            UUID(f"00000000-0000-0000-0000-{uuid:0>12}") if uuid.isdigit() else uuid
        )
        self.observation = _FakeObservation(observation_uuid)
        self.deleted = False
        self.verify_calls = 0
        self.unverify_calls = 0
        self.mark_calls = 0
        self.unmark_calls = 0
        self.set_verified_concept_calls = []
        self.flags = {}

    def set_verified_concept(self, concept, part, observer):
        self.set_verified_concept_calls.append((concept, part, observer))

    def verify(self, _observer):
        self.verify_calls += 1

    def unverify(self):
        self.unverify_calls += 1

    def mark_for_training(self):
        self.mark_calls += 1

    def unmark_for_training(self):
        self.unmark_calls += 1

    def set_truncated(self, value):
        self.flags["truncated"] = value

    def set_difficult(self, value):
        self.flags["difficult"] = value


class _FakeAnnotationService:
    def __init__(self, fail_uuid=None, outcomes=None):
        self.observer = "tester"
        self.fail_uuid = fail_uuid
        self.outcomes = outcomes or {}
        self.pushed = []
        self.deleted = []
        self.deleted_observations = []
        self.observation_dependents_map = {}

    def push_changes(self, assoc, _observer=None):
        if assoc.uuid == self.fail_uuid:
            raise RuntimeError("boom")
        self.pushed.append(assoc.uuid)
        return self.outcomes.get(assoc.uuid, SaveOutcome.SAVED)

    def delete_localization(self, assoc):
        if assoc.uuid == self.fail_uuid:
            raise RuntimeError("boom")
        self.deleted.append(assoc.uuid)
        assoc.deleted = True
        return self.outcomes.get(assoc.uuid, SaveOutcome.SAVED)

    def delete_observation(self, observation_uuid):
        self.deleted_observations.append(observation_uuid)

    def observation_dependents(self, observation_uuid):
        return self.observation_dependents_map.get(observation_uuid, (set(), set()))


class _FakeKB:
    def get_concept_name(self, concept):
        return concept


def _controller(annotation_service):
    return AnnotationController(annotation_service, _FakeKB())  # type: ignore[arg-type]


def test_apply_labels_collects_failures():
    service = _FakeAnnotationService(
        fail_uuid=UUID("00000000-0000-0000-0000-000000000002")
    )
    ctrl = _controller(service)
    a1 = _FakeAssoc("1")
    a2 = _FakeAssoc("2")

    try:
        ctrl._apply_labels([a1, a2], "A", "self", "observer")
        assert False, "Expected RuntimeError"
    except RuntimeError as exc:
        assert "Failed to label 1 of 2" in str(exc)
        assert "2: boom" in str(exc)

    assert service.pushed == [UUID("00000000-0000-0000-0000-000000000001")]
    assert a1.set_verified_concept_calls == [("A", "self", "observer")]
    assert a2.set_verified_concept_calls == [("A", "self", "observer")]


def test_apply_verified_and_training_paths():
    service = _FakeAnnotationService()
    ctrl = _controller(service)
    a = _FakeAssoc("1")

    ctrl._apply_verified([a], True, "observer")
    ctrl._apply_verified([a], False, "observer")
    ctrl._apply_training([a], True, "observer")
    ctrl._apply_training([a], False, "observer")

    assert a.verify_calls == 1
    assert a.unverify_calls == 1
    assert a.mark_calls == 1
    assert a.unmark_calls == 1


def test_apply_delete_collects_failures():
    failing_uuid = UUID("00000000-0000-0000-0000-000000000002")
    service = _FakeAnnotationService(fail_uuid=failing_uuid)
    ctrl = _controller(service)
    a1 = _FakeAssoc("1")
    a2 = _FakeAssoc("2")

    try:
        ctrl._apply_delete([a1, a2])
        assert False, "Expected RuntimeError"
    except RuntimeError as exc:
        assert "Failed to delete 1 of 2" in str(exc)

    assert service.deleted == [UUID("00000000-0000-0000-0000-000000000001")]


def test_plan_delete_detects_dangling_observations():
    service = _FakeAnnotationService()
    ctrl = _controller(service)
    obs_uuid = UUID("11111111-1111-1111-1111-111111111111")
    assoc_uuid = UUID("00000000-0000-0000-0000-000000000001")
    other_obs = UUID("22222222-2222-2222-2222-222222222222")
    comment_obs = UUID("33333333-3333-3333-3333-333333333333")
    service.observation_dependents_map[obs_uuid] = (set(), {assoc_uuid})
    # A point localization or a comment keeps the observation.
    service.observation_dependents_map[other_obs] = (set(), {UUID(int=9), UUID(int=10)})
    service.observation_dependents_map[comment_obs] = ({UUID(int=11)}, {UUID(int=12)})

    plan = ctrl.plan_delete(
        [
            _FakeAssoc("1", observation_uuid=str(obs_uuid)),
            _FakeAssoc("9", observation_uuid=str(other_obs)),
            _FakeAssoc("c", observation_uuid=str(comment_obs)),
        ]
    )

    assert plan.dangling_count == 1
    assert plan.dangling_observation_uuids == {obs_uuid}


def test_apply_delete_can_delete_dangling_observations():
    service = _FakeAnnotationService()
    ctrl = _controller(service)
    obs_uuid = UUID("11111111-1111-1111-1111-111111111111")

    a1 = _FakeAssoc("1", observation_uuid=str(obs_uuid))
    a2 = _FakeAssoc("2", observation_uuid=str(obs_uuid))

    ctrl._apply_delete([a1, a2], {obs_uuid})

    assert service.deleted_observations == [obs_uuid]
    assert service.deleted == []
    assert a1.deleted is True
    assert a2.deleted is True


def test_label_with_unknown_concept_changes_nothing():
    """A concept the KB can't resolve must not verify boxes under their old concept."""

    class _NoKB:
        def get_concept_name(self, concept):
            return None

    service = _FakeAnnotationService()
    ctrl = AnnotationController(service, _NoKB())  # type: ignore[arg-type]
    failures = []
    ctrl.operation_failed.connect(failures.append)
    a = _FakeAssoc("1")

    ctrl.label_selected([a], "Typoconcept", "self", "observer")

    assert failures and "not a concept" in failures[0]
    assert a.set_verified_concept_calls == []
    assert service.pushed == []


def test_verify_and_mark_training_is_one_write_per_localization():
    service = _FakeAnnotationService()
    ctrl = _controller(service)
    a1, a2 = _FakeAssoc("1"), _FakeAssoc("2")

    ctrl._apply_verified_and_training([a1, a2], "observer")

    assert (a1.verify_calls, a1.mark_calls) == (1, 1)
    assert (a2.verify_calls, a2.mark_calls) == (1, 1)
    assert sorted(service.pushed) == sorted([a1.uuid, a2.uuid])  # one PUT each


def test_reloaded_signal_once_per_operation():
    reloaded_uuid, gone_uuid = UUID(int=1), UUID(int=2)
    service = _FakeAnnotationService(
        outcomes={reloaded_uuid: SaveOutcome.RELOADED, gone_uuid: SaveOutcome.GONE}
    )
    ctrl = _controller(service)
    signals = []
    ctrl.localizations_reloaded.connect(lambda r, g: signals.append((r, g)))
    a1, a2, a3 = _FakeAssoc("1"), _FakeAssoc("2"), _FakeAssoc("3")

    ctrl._apply_verified([a1, a2, a3], True, "observer")
    assert signals == [([a1], [a2])]

    ctrl._apply_verified([a3], True, "observer")  # all saved: no signal
    assert len(signals) == 1


def test_already_deleted_box_is_not_reported():
    service = _FakeAnnotationService(outcomes={UUID(int=1): SaveOutcome.GONE})
    ctrl = _controller(service)
    signals = []
    ctrl.localizations_reloaded.connect(lambda r, g: signals.append((r, g)))
    ctrl._apply_delete([_FakeAssoc("1")])
    assert signals == []


def test_truncated_and_difficult_bulk_actions():
    service = _FakeAnnotationService()
    ctrl = _controller(service)
    a = _FakeAssoc("1")
    # Run the dispatched work inline: the public setters choose the flag.
    ctrl._dispatch = lambda _desc, fn, *args: fn(*args)
    ctrl.set_truncated_selected([a], True, "observer")
    ctrl.set_difficult_selected([a], False, "observer")
    ctrl.set_truncated_selected([], False, "observer")  # nothing selected: no-op
    assert a.flags == {"truncated": True, "difficult": False}
    assert len(service.pushed) == 2
