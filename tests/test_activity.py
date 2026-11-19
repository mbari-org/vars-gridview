"""The activity log: who changed which boxes, kept for everyone."""

from __future__ import annotations

from vars_gridview.server.activity import Activity
from vars_gridview.server.userdata import UserData

D = "https://m3.example.org/config"


def test_store_orders_newest_first_and_skips_empty() -> None:
    log = Activity(UserData(None))
    log.add(D, "kevin", "verify", ["b1", "b1", "b2"])
    log.add(D, "kevin", "verify", [])
    log.add(D, "susan", "label", ["b3"], "Nanomia")

    entries = log.find(D)

    assert [(e.username, e.boxes) for e in entries] == [
        ("susan", ["b3"]),
        ("kevin", ["b1", "b2"]),
    ]
    assert [e.action for e in log.find(D, actions=["verify"], limit=5)] == ["verify"]


def test_entries_belong_to_their_deployment() -> None:
    log = Activity(UserData(None))
    log.add(D, "kevin", "verify", ["b1"])
    log.add("https://vars.example.edu/config", "susan", "label", ["b2"])

    assert [e.username for e in log.find(D)] == ["kevin"]
    assert log.users(D) == ["kevin"]
