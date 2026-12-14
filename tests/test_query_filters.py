"""Query dialog filters constrain the localization view's typed columns (R1.4)."""

import pytest

from vars_gridview.ui.dialogs.query_dialog import (
    GeneratorConstraintResult,
    NotVerifiedConstraintResult,
    VerifiedConstraintResult,
    VerifierConstraintResult,
)


@pytest.mark.parametrize(
    ("result", "column", "fields"),
    [
        (VerifierConstraintResult("brian"), "verifier", {"equals": "brian"}),
        (GeneratorConstraintResult("yolo"), "generator", {"equals": "yolo"}),
        (VerifiedConstraintResult(), "verifier", {"isnull": False}),
        (NotVerifiedConstraintResult(), "verifier", {"isnull": True}),
    ],
)
def test_verification_filters_use_typed_columns(result, column, fields):
    (constraint,) = result.constraints
    assert constraint.column == column
    for name, value in fields.items():
        assert getattr(constraint, name) == value
    assert constraint.like is None and constraint.notlike is None
