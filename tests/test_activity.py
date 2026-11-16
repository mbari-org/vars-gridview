"""The activity log: who changed which boxes, kept for everyone."""

from __future__ import annotations

from vars_gridview.server.activity import Activity
from vars_gridview.server.userdata import UserData


def test_store_orders_newest_first_and_skips_empty() -> None:
    log = Activity(UserData(None))
    log.add("kevin", "verify", ["b1", "b1", "b2"])
    log.add("kevin", "verify", [])
    log.add("susan", "label", ["b3"], "Nanomia")

    entries = log.find()

    assert [(e.username, e.boxes) for e in entries] == [
        ("susan", ["b3"]),
        ("kevin", ["b1", "b2"]),
    ]
    assert [e.action for e in log.find(actions=["verify"], limit=5)] == ["verify"]
