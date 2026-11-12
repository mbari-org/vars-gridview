from __future__ import annotations

from uuid import UUID

import pytest
from fakes import FakeAnnosaurus, FakeKnowledgeBase, make_association

from vars_gridview.services.annotation_operations import (
    AnnotationOperations,
    UnknownConceptError,
)
from vars_gridview.services.annotation_service import AnnotationService

A = "00000000-0000-0000-0000-00000000000a"
B = "00000000-0000-0000-0000-00000000000b"


def _ops(annosaurus: FakeAnnosaurus, **kb) -> AnnotationOperations:
    return AnnotationOperations(
        AnnotationService(annosaurus, default_observer="me"), FakeKnowledgeBase(**kb)
    )


def test_label_verifies_and_pushes_each_association() -> None:
    annosaurus = FakeAnnosaurus()
    a, b = make_association(A), make_association(B)
    annosaurus.track(a, b)

    result = _ops(annosaurus).label([a, b], "Nanomia", "tentacle")

    assert result.failures == {}
    assert [x.concept for x in (a, b)] == ["Nanomia", "Nanomia"]
    assert [x.part for x in (a, b)] == ["tentacle", "tentacle"]
    assert a.verifier == "me"
    assert (
        "update_observation",
        str(a.observation.uuid),
        {
            "concept": "Nanomia",
            "observer": "me",
            "observation_timestamp": "2024-01-01T00:00:00Z",
        },
    ) in annosaurus.writes


def test_failed_push_rolls_back_only_that_association() -> None:
    annosaurus = FakeAnnosaurus()
    a, b = make_association(A), make_association(B)
    annosaurus.track(a, b)
    annosaurus.fail.add(B)

    result = _ops(annosaurus).set_verified([a, b], True)

    assert [x.uuid for x in result.succeeded] == [UUID(A)]
    assert UUID(B) in result.failures
    assert a.verified
    assert not b.verified  # the server never got it


def test_canonical_concept_resolves_alias_and_rejects_unknown() -> None:
    ops = _ops(FakeAnnosaurus(), aliases={"siphonophore jelly": "Nanomia"})

    assert ops.canonical_concept("siphonophore jelly") == "Nanomia"
    with pytest.raises(UnknownConceptError):
        ops.canonical_concept("not a thing")


def test_update_box_validates_before_touching_anything() -> None:
    annosaurus = FakeAnnosaurus()
    a = make_association(A)
    annosaurus.track(a)

    with pytest.raises(ValueError):
        _ops(annosaurus).update_box(a, {"x": 0, "y": 0, "width": 0, "height": 5})

    assert annosaurus.writes == []
    assert a.width == 30


def test_update_box_failure_restores_original_box() -> None:
    annosaurus = FakeAnnosaurus()
    annosaurus.fail.add(A)
    a = make_association(A)
    annosaurus.track(a)

    result = _ops(annosaurus).update_box(a, {"x": 1, "y": 2, "width": 3, "height": 4})

    assert UUID(A) in result.failures
    assert a.box == (10, 20, 40, 60)


def test_verify_and_train_sets_both_in_one_push() -> None:
    annosaurus = FakeAnnosaurus()
    a = make_association(A)
    annosaurus.track(a)

    _ops(annosaurus).verify_and_train([a])

    assert a.verified and a.is_training
    assert [w[0] for w in annosaurus.writes] == ["update_association"]


def test_plan_delete_finds_observations_left_empty() -> None:
    annosaurus = FakeAnnosaurus()
    a = make_association(A, observation_uuid="00000000-0000-0000-0000-0000000000f1")
    b = make_association(B, observation_uuid="00000000-0000-0000-0000-0000000000f2")
    other = make_association(
        "00000000-0000-0000-0000-0000000000ff",
        observation_uuid="00000000-0000-0000-0000-0000000000f2",
    )
    annosaurus.track(a, b, other)

    assert _ops(annosaurus).plan_delete([a, b]) == {a.observation.uuid}


def test_delete_removes_dangling_observation_once() -> None:
    annosaurus = FakeAnnosaurus()
    obs = "00000000-0000-0000-0000-0000000000f1"
    a = make_association(A, observation_uuid=obs)
    b = make_association(B, observation_uuid=obs)
    annosaurus.track(a, b)

    result = _ops(annosaurus).delete([a, b], delete_dangling_observations=True)

    assert len(result.succeeded) == 2
    assert annosaurus.writes == [("delete_observation", obs, None)]


def test_relabel_keeps_the_observation_timestamp() -> None:
    annosaurus = FakeAnnosaurus()
    a = make_association(A)
    annosaurus.track(a)

    _ops(annosaurus).label([a], "Nanomia", None)

    observation = annosaurus.observations[str(a.observation.uuid)]
    assert observation["observation_timestamp"] == "2024-01-01T00:00:00Z"
    assert observation["concept"] == "Nanomia"


def test_edit_records_steps_that_undo_and_redo() -> None:
    annosaurus = FakeAnnosaurus()
    a = make_association(A)
    annosaurus.track(a)
    ops = _ops(annosaurus)

    done = ops.label([a], "Nanomia", "tentacle")
    (step,) = done.steps
    assert (step.before.concept, step.after.concept) == ("Aegina", "Nanomia")

    undone = ops.revert(done.steps)
    assert undone.failures == {}
    assert annosaurus.concept_of(A) == "Aegina"
    assert annosaurus.observations[str(a.observation.uuid)]["observer"] == "someone"
    assert "verifier" not in annosaurus.box(A)

    ops.reapply(done.steps)
    assert annosaurus.concept_of(A) == "Nanomia"
    assert annosaurus.box(A)["verifier"] == "me"


def test_no_op_edits_record_no_steps() -> None:
    annosaurus = FakeAnnosaurus()
    a = make_association(A)
    a.verify("me")
    annosaurus.track(a)

    result = _ops(annosaurus).set_verified([a], True)

    assert result.succeeded == [a]
    assert result.steps == []


def test_undo_skips_boxes_changed_by_someone_else() -> None:
    annosaurus = FakeAnnosaurus()
    a, b = (
        make_association(A),
        make_association(B, observation_uuid=str(UUID(int=0xB2))),
    )
    annosaurus.track(a, b)
    ops = _ops(annosaurus)
    done = ops.set_training([a, b], True)
    annosaurus.update_association(
        A, {"link_value": '{"x": 1, "y": 1, "width": 5, "height": 5}'}
    )

    undone = ops.revert(done.steps)

    assert undone.failures == {UUID(A): "Changed by someone else since"}
    assert annosaurus.box(A)["x"] == 1
    assert "tags" not in annosaurus.box(B) or annosaurus.box(B)["tags"] == []


def test_delete_is_one_request_and_undelete_restores_the_box() -> None:
    annosaurus = FakeAnnosaurus()
    obs = "00000000-0000-0000-0000-0000000000f1"
    a = make_association(A, observation_uuid=obs)
    b = make_association(B, observation_uuid=obs)
    annosaurus.track(a, b)
    ops = _ops(annosaurus)

    deleted = ops.delete([a])

    assert [w[0] for w in annosaurus.writes] == ["delete_association"]
    assert A not in annosaurus.associations

    restored = ops.undelete(deleted.deletion)

    new = restored.restored[UUID(A)]
    assert str(new.uuid) in annosaurus.associations
    assert annosaurus.box(str(new.uuid)) == {
        "x": 10,
        "y": 20,
        "width": 30,
        "height": 40,
    }
    assert new.observation.uuid == UUID(obs)


def test_undelete_brings_a_whole_observation_back_as_it_was() -> None:
    annosaurus = FakeAnnosaurus()
    obs = "00000000-0000-0000-0000-0000000000f1"
    a = make_association(A, observation_uuid=obs)
    neighbor = make_association(B, observation_uuid=str(UUID(int=0xF2)))
    annosaurus.track(a, neighbor)  # the moment holds another observation too
    annosaurus.observations[obs]["observation_timestamp"] = "2023-03-03T03:03:03Z"
    ops = _ops(annosaurus)

    deleted = ops.delete([a], delete_dangling_observations=True)
    assert obs not in annosaurus.observations

    restored = ops.undelete(deleted.deletion)

    # Annosaurus assigns new UUIDs; everything else comes back.
    assert restored.failures == {}
    new = restored.restored[UUID(A)]
    observation = annosaurus.observations[str(new.observation.uuid)]
    assert observation["observation_timestamp"] == "2023-03-03T03:03:03Z"
    assert observation["concept"] == "Aegina"
    assert annosaurus.box(str(new.uuid)) == {
        "x": 10,
        "y": 20,
        "width": 30,
        "height": 40,
    }


def test_failed_bulk_delete_fails_every_box_in_it() -> None:
    annosaurus = FakeAnnosaurus()
    a, b = make_association(A), make_association(B)
    annosaurus.track(a, b)
    annosaurus.fail.add(B)

    result = _ops(annosaurus).delete([a, b])

    assert set(result.failures) == {UUID(A), UUID(B)}
    assert A in annosaurus.associations and not a.deleted


def test_create_finds_its_box_among_the_moments_other_observations() -> None:
    annosaurus = FakeAnnosaurus()
    a = make_association(A)
    annosaurus.track(a)
    ops = _ops(annosaurus)

    new = ops.create(
        imaged_moment_uuid=a.observation.imaged_moment_uuid,
        video_reference_uuid=None,
        recorded_timestamp=None,
        elapsed_time_millis=None,
        concept="Nanomia",
        part=None,
        box={"x": 1, "y": 2, "width": 3, "height": 4},
    )

    assert str(new.uuid) in annosaurus.associations
    assert new.concept == "Nanomia" and new.verifier == "me"
    assert annosaurus.concept_of(str(new.uuid)) == "Nanomia"
