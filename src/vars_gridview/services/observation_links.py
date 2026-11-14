"""Associations that describe a whole observation (``link | self | value``).

Identity references and population quantities are both kept this way: one
association per observation, its value in ``link_value``.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from uuid import UUID

from vars_gridview.lib.common.tsv import parse_tsv
from vars_gridview.lib.m3.query import QueryConstraint, QueryRequest
from vars_gridview.services.annotation_service import AnnotationService

# Observation UUIDs per lookup query.
_BATCH = 500


@dataclass
class LinkResult:
    """Outcome of setting links: (before, after) per observation."""

    changed: dict[UUID, tuple[str | None, str | None]] = field(default_factory=dict)
    failures: dict[UUID, str] = field(default_factory=dict)


def load_links(
    annosaurus, link: str, observations: Iterable[UUID | str]
) -> dict[str, str]:
    """Each observation's value for *link*, for those that have one.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    return load_link_sets(annosaurus, [link], observations)[link]


def load_link_sets(
    annosaurus, links: Sequence[str], observations: Iterable[UUID | str]
) -> dict[str, dict[str, str]]:
    """Per link, each observation's value, in one query per batch.

    Raises:
        requests.HTTPError: If Annosaurus rejects the query.
    """
    unique = sorted({str(o) for o in observations})
    out: dict[str, dict[str, str]] = {link: {} for link in links}
    for start in range(0, len(unique), _BATCH):
        batch = unique[start : start + _BATCH]
        request = QueryRequest(
            select=["observation_uuid", "link_name", "link_value"],
            where=[
                QueryConstraint(column="link_name", in_=list(links)),
                QueryConstraint(column="observation_uuid", in_=batch),
            ],
            limit=len(batch) * 4 * len(links),
            offset=0,
        )
        response = annosaurus.query_download(request)
        response.raise_for_status()
        headers, rows = parse_tsv(response.text)
        if not rows:
            continue
        obs = headers.index("observation_uuid")
        name = headers.index("link_name")
        value = headers.index("link_value")
        last = max(obs, name, value)
        for row in rows:
            if len(row) > last and row[value].strip() and row[name] in out:
                out[row[name]].setdefault(row[obs].lower(), row[value].strip())
    return out


def set_links(
    annotations: AnnotationService,
    link: str,
    values: dict[UUID, str | None],
    max_workers: int = 8,
) -> LinkResult:
    """Give observations these values for *link* (None removes it).

    Reads each observation first, so an existing association is updated in
    place rather than duplicated, and extra copies are removed.
    """
    result = LinkResult()

    def one(observation_uuid: UUID) -> tuple[str | None, str | None]:
        value = values[observation_uuid]
        current = annotations.get_observation(observation_uuid)
        refs = [
            a for a in current.get("associations", []) if a.get("link_name") == link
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
                {"link_name": link, "to_concept": "self", "link_value": value},
            )
        if extras:
            annotations.delete_associations(extras)
        return before, value

    uuids: Sequence[UUID] = list(values)
    if not uuids:
        return result
    with ThreadPoolExecutor(max(1, min(max_workers, len(uuids)))) as pool:
        futures = {u: pool.submit(one, u) for u in uuids}
        for uuid, future in futures.items():
            try:
                result.changed[uuid] = future.result()
            except Exception as exc:  # noqa: BLE001
                result.failures[uuid] = str(exc)
    return result


__all__ = ["LinkResult", "load_link_sets", "load_links", "set_links"]
