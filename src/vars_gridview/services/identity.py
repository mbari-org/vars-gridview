"""Identity references: linking observations of the same individual.

VARS marks repeat sightings of one animal with an ``identity-reference``
association on each observation (``identity-reference | self | "7"``).
The numbers are scoped to a dive, i.e. every video in a video sequence, as
the VARS annotation app does (CachedReferenceNumberDecorator): a new
individual gets one more than the highest number in the dive, whatever the
concept; an existing one is picked from the numbers already used there.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from uuid import UUID

from vars_gridview.lib.common.tsv import parse_tsv
from vars_gridview.lib.m3.query import QueryConstraint, QueryRequest
from vars_gridview.services.annotation_service import AnnotationService
from vars_gridview.services.observation_links import LinkResult, set_links

IDENTITY_LINK = "identity-reference"


def as_number(value: str | None) -> int | None:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


@dataclass
class DiveIdentities:
    """Identity references used in one dive.

    Attributes:
        sequence: The video sequence (dive) name.
        by_observation: Each numbered observation's value.
        concepts: For each value, how many observations of each concept.
    """

    sequence: str
    by_observation: dict[UUID, str] = field(default_factory=dict)
    concepts: dict[str, dict[str, int]] = field(default_factory=dict)

    def next_number(self) -> int:
        numbers = [n for n in map(as_number, self.concepts) if n is not None]
        return max(numbers, default=0) + 1


def load_identities(annosaurus, sequence: str) -> DiveIdentities:
    """Every identity reference in a dive, from one query.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    request = QueryRequest(
        select=["observation_uuid", "concept", "link_value"],
        where=[
            QueryConstraint(column="link_name", equals=IDENTITY_LINK),
            QueryConstraint(column="video_sequence_name", equals=sequence),
        ],
        limit=200_000,
        offset=0,
    )
    response = annosaurus.query_download(request)
    response.raise_for_status()
    headers, rows = parse_tsv(response.text)
    col = {
        name: headers.index(name)
        for name in ("observation_uuid", "concept", "link_value")
    }
    dive = DiveIdentities(sequence)
    counts: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for row in rows:
        try:
            observation = UUID(row[col["observation_uuid"]])
        except (ValueError, IndexError):
            continue
        value = row[col["link_value"]].strip()
        if not value or observation in dive.by_observation:
            continue
        dive.by_observation[observation] = value
        counts[value][row[col["concept"]]] += 1
    dive.concepts = {v: dict(c) for v, c in counts.items()}
    return dive


# Kept for callers; identities are one kind of observation link.
IdentityResult = LinkResult


def set_identities(
    annotations: AnnotationService,
    values: dict[UUID, str | None],
    max_workers: int = 8,
) -> LinkResult:
    """Give observations these identity references (None removes them)."""
    return set_links(annotations, IDENTITY_LINK, values, max_workers)


__all__ = [
    "IDENTITY_LINK",
    "DiveIdentities",
    "IdentityResult",
    "as_number",
    "load_identities",
    "set_identities",
]
