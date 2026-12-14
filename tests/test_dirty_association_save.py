"""Saving dirty boxes reports the ones someone else changed or deleted."""

from uuid import UUID

import pytest
from PyQt6 import QtCore

from vars_gridview.services.annotation_service import SaveOutcome
from vars_gridview.ui.coordinators.dirty_association_save_coordinator import (
    DirtyAssociationSaveCoordinator,
)


class _Loc:
    def __init__(self, n: int) -> None:
        self.uuid = UUID(int=n)


class _Service:
    def __init__(self, outcomes, fail=()) -> None:
        self.outcomes, self.fail = outcomes, set(fail)

    def push_changes(self, loc):
        if loc.uuid in self.fail:
            raise RuntimeError("boom")
        return self.outcomes.get(loc.uuid, SaveOutcome.SAVED)


def _coordinator(service):
    parent = QtCore.QObject()
    coordinator = DirtyAssociationSaveCoordinator(
        parent=parent, annotation_service_getter=lambda: service
    )
    signals = []
    coordinator.localizations_reloaded.connect(lambda r, g: signals.append((r, g)))
    return parent, coordinator, signals


def test_reloaded_and_gone_are_reported_and_no_longer_dirty():
    a, b, c = _Loc(1), _Loc(2), _Loc(3)
    service = _Service({a.uuid: SaveOutcome.RELOADED, b.uuid: SaveOutcome.GONE})
    _parent, coordinator, signals = _coordinator(service)
    assert coordinator.save_dirty_associations_worker([a, b, c]) == {
        a.uuid,
        b.uuid,
        c.uuid,
    }
    assert signals == [([a], [b])]


def test_failure_raises_after_reporting():
    a, b = _Loc(1), _Loc(2)
    service = _Service({a.uuid: SaveOutcome.RELOADED}, fail=[b.uuid])
    _parent, coordinator, signals = _coordinator(service)
    with pytest.raises(RuntimeError, match="Failed to save"):
        coordinator.save_dirty_associations_worker([a, b])
    assert signals == [([a], [])]
