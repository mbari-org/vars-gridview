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
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from uuid import UUID

from vars_gridview.lib.common.tsv import parse_tsv
from vars_gridview.lib.m3.query import QueryConstraint, QueryRequest
from vars_gridview.services.annotation_service import AnnotationService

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


@dataclass
class IdentityResult:
    """Outcome of setting identities: (before, after) per observation."""

    changed: dict[UUID, tuple[str | None, str | None]] = field(default_factory=dict)
    failures: dict[UUID, str] = field(default_factory=dict)


def set_identities(
    annotations: AnnotationService,
    values: dict[UUID, str | None],
    max_workers: int = 8,
) -> IdentityResult:
    """Give observations these identity references (None removes them).

    Reads each observation first, so an existing reference is updated in
    place rather than duplicated, and extra copies are removed.
    """
    result = IdentityResult()

    def one(observation_uuid: UUID) -> tuple[str | None, str | None]:
        value = values[observation_uuid]
        current = annotations.get_observation(observation_uuid)
        refs = [
            a
            for a in current.get("associations", [])
            if a.get("link_name") == IDENTITY_LINK
        ]
        before = (refs[0].get("link_value") or None) if refs else None
        extras = [UUID(str(a["uuid"])) for a in refs[1:]] if value is not None else []
        if value is None:
            if refs:
                annotations.delete_associations([UUID(str(a["uuid"])) for a in refs])
        elif refs:
            if before != value:
                annotations.set_association_value(UUID(str(refs[0]["uuid"])), value)
        else:
            annotations.create_association(
                observation_uuid,
                {"link_name": IDENTITY_LINK, "to_concept": "self", "link_value": value},
            )
        if extras:
            annotations.delete_associations(extras)
        return before, value

    uuids: Sequence[UUID] = list(values)
    with ThreadPoolExecutor(max(1, min(max_workers, len(uuids)))) as pool:
        futures = {u: pool.submit(one, u) for u in uuids}
        for uuid, future in futures.items():
            try:
                result.changed[uuid] = future.result()
            except Exception as exc:  # noqa: BLE001
                result.failures[uuid] = str(exc)
    return result


__all__ = [
    "IDENTITY_LINK",
    "DiveIdentities",
    "IdentityResult",
    "as_number",
    "load_identities",
    "set_identities",
]
