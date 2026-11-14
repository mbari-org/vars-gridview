"""Class balance: training boxes per concept across VARS, with coverage.

Annosaurus can't group, so the training boxes' UUIDs and concepts are
downloaded (two narrow columns, distinct, since a box spans one row per
image on its moment) and counted here. Sign-off counts come from GridView's
own database.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass

from vars_gridview.lib.common.tsv import parse_tsv
from vars_gridview.lib.m3.query import QueryConstraint, merge_constraints
from vars_gridview.lib.m3.query import QueryRequest as M3QueryRequest
from vars_gridview.server.schemas import Constraint

# link_value patterns, as the web app's filters write them.
TRAINING = '%"tags":%training%'
VERIFIED = '%"verifier":%'
# More training boxes than this is not a page, it is an archive dump.
ROW_LIMIT = 5_000_000


@dataclass(frozen=True)
class ConceptBalance:
    concept: str
    training: int
    verified: int


def training_balance(annosaurus, constraints: list[Constraint]) -> list[ConceptBalance]:
    """Training boxes per concept (and how many of them are verified),
    within *constraints*, most first.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    base = [
        QueryConstraint(
            column=c.column,
            equals=c.equals,
            in_=c.in_,
            like=c.like,
            notlike=c.notlike,
            contains=c.contains,
            min=c.min,
            max=c.max,
            minmax=c.minmax,
            isnull=c.isnull,
        )
        for c in constraints
    ]
    training = _count(annosaurus, base, [TRAINING])
    verified = _count(annosaurus, base, [TRAINING, VERIFIED])
    return sorted(
        (ConceptBalance(c, n, verified.get(c, 0)) for c, n in training.items()),
        key=lambda b: (-b.training, b.concept),
    )


def _count(annosaurus, base: list[QueryConstraint], likes: list[str]) -> Counter[str]:
    request = M3QueryRequest(
        select=["association_uuid", "concept"],
        distinct=True,
        where=[
            QueryConstraint(column="link_name", equals="bounding box"),
            *merge_constraints(
                [*base, *(QueryConstraint(column="link_value", like=x) for x in likes)]
            ),
        ],
        limit=ROW_LIMIT,
        offset=0,
    )
    response = annosaurus.query_download(request)
    response.raise_for_status()
    headers, rows = parse_tsv(response.text)
    if not rows:
        return Counter()
    uuid, concept = headers.index("association_uuid"), headers.index("concept")
    boxes = {r[uuid]: r[concept] for r in rows if len(r) > max(uuid, concept)}
    return Counter(boxes.values())


__all__ = ["ConceptBalance", "training_balance"]
