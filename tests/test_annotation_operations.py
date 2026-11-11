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

    result = _ops(annosaurus).delete([a, b], {UUID(obs)})

    assert len(result.succeeded) == 2
    assert annosaurus.writes == [("delete_observation", obs, None)]
