"""Class sign-offs kept in the server's database."""

from __future__ import annotations

from vars_gridview.server.config import ServerConfig
from vars_gridview.server.coverage import Coverage
from vars_gridview.server.userdata import UserData


def test_coverage_store_replaces_a_sign_off_per_class() -> None:
    coverage = Coverage(UserData(None))
    coverage.sign(["m1", "m2"], "Aegina", ["b2", "b1"], "kevin")
    coverage.sign(["m1"], "Nanomia", [], "kevin")
    coverage.sign(["m1"], "Aegina", ["b1"], "brian")

    found = coverage.lookup(["m1", "m2", "m3"])

    assert set(found) == {"m1", "m2"}
    assert [(s.concept, s.username) for s in found["m1"]] == [
        ("Aegina", "brian"),
        ("Nanomia", "kevin"),
    ]
    assert found["m1"][1].negative
    assert found["m2"][0].boxes == ["b1", "b2"]
    assert len(coverage.all()) == 3


def test_config_default_keeps_sign_offs_in_memory() -> None:
    assert ServerConfig().db_path is None
