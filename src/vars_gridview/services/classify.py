"""Hierarchical label suggestions from a box's nearest neighbours.

Each neighbour votes for its concept and for its taxon at every rank, with
a weight that grows steeply with similarity (a softmax over scores), so a
few close matches outweigh many loose ones. The suggestion is the concept
if the vote is decisive, otherwise the deepest rank that is: "Poeobius
meseres" when neighbours agree on the species, "Flabelligeridae" when they
only agree on the family.

Neighbour labels come from Qdrant, which can lag VARS; treat the result as
a hint for a person, not a label.
"""

from __future__ import annotations

import logging
import math
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field

from vars_gridview.services.vectors import TAXONOMY_RANKS, Hit, get_path

_log = logging.getLogger(__name__)


@dataclass
class Vote:
    name: str
    p: float


@dataclass
class RankVote:
    rank: str
    name: str
    p: float


@dataclass
class Classification:
    """What a box's neighbours say it is.

    Attributes:
        concepts: Most likely concepts, best first.
        ranks: The leading taxon at each rank neighbours have, kingdom first.
        suggestion: The concept, or the deepest confident taxon; None if
            nothing reaches the threshold.
        suggestion_rank: ``concept`` or the rank of the suggested taxon.
        agreement: How much of the vote backs the box's current label
            (its concept, or failing that, the closest rank it shares).
        neighbors: Neighbours that voted.
        relation: How the suggestion relates to the current label: ``same``,
            ``refines`` (more specific), ``contains`` (the label falls under
            the suggested taxon), ``differs``, or ``none`` (no suggestion).
            Filled in by the caller, who knows the concept tree.
    """

    concepts: list[Vote] = field(default_factory=list)
    ranks: list[RankVote] = field(default_factory=list)
    suggestion: Vote | None = None
    suggestion_rank: str | None = None
    agreement: float = 0.0
    neighbors: int = 0
    relation: str = "none"


SUGGESTED_RANKS = ("order", "family", "genus", "species")


def relate(
    suggestion: str | None, current: str, descendants: Callable[[str], Iterable[str]]
) -> str:
    """How a suggested label relates to the current one, by the concept tree."""
    if not suggestion:
        return "none"
    if suggestion == current:
        return "same"
    try:
        if suggestion in set(descendants(current)):
            return "refines"
        if current in set(descendants(suggestion)):
            return "contains"
    except Exception:  # noqa: BLE001
        # The tree only refines the verdict; without it, call it a difference.
        _log.debug("Concept tree lookup failed", exc_info=True)
    return "differs"


def _weights(scores: Sequence[float], temperature: float) -> list[float]:
    top = max(scores)
    raw = [math.exp((s - top) / temperature) for s in scores]
    total = sum(raw)
    return [w / total for w in raw]


def classify(
    hits: Sequence[Hit],
    current: str | None = None,
    threshold: float = 0.6,
    temperature: float = 0.02,
    is_concept: Callable[[str], bool] | None = None,
) -> Classification:
    """Vote over *hits* (payloads with ``observation.concept``, ``taxonomy``).

    *current* is the box's present concept, for the agreement score.
    *is_concept* rules out taxa that are not labels one can apply (a rank
    name the knowledge base doesn't have); a coarser rank is used instead.
    """
    result = Classification(neighbors=len(hits))
    if not hits:
        return result
    weights = _weights([h.score for h in hits], temperature)

    concepts: dict[str, float] = defaultdict(float)
    ranks: dict[str, dict[str, float]] = {r: defaultdict(float) for r in TAXONOMY_RANKS}
    for hit, w in zip(hits, weights, strict=True):
        concept = get_path(hit.payload, "observation.concept")
        if concept:
            concepts[concept] += w
        taxonomy = get_path(hit.payload, "taxonomy") or {}
        for rank in TAXONOMY_RANKS:
            name = taxonomy.get(rank)
            if name:
                ranks[rank][name] += w

    result.concepts = [
        Vote(name, round(p, 4))
        for name, p in sorted(concepts.items(), key=lambda kv: -kv[1])[:5]
    ]
    for rank in TAXONOMY_RANKS:
        if ranks[rank]:
            name, p = max(ranks[rank].items(), key=lambda kv: kv[1])
            result.ranks.append(RankVote(rank, name, round(p, 4)))

    if result.concepts and result.concepts[0].p >= threshold:
        result.suggestion = result.concepts[0]
        result.suggestion_rank = "concept"
    else:
        # Coarser than order says little ("Animalia"); don't offer it.
        for vote in reversed(result.ranks):
            if vote.rank not in SUGGESTED_RANKS:
                continue
            if is_concept is not None and not is_concept(vote.name):
                continue
            if vote.p >= threshold:
                result.suggestion = Vote(vote.name, vote.p)
                result.suggestion_rank = vote.rank
                break

    if current:
        result.agreement = round(concepts.get(current, 0.0), 4)
        # A coarser label than the neighbours' (a genus next to species):
        # credit the vote for that taxon, so it does not read as wrong.
        if not result.agreement:
            for rank in reversed(TAXONOMY_RANKS):
                if ranks[rank].get(current):
                    result.agreement = round(ranks[rank][current], 4)
                    break
    return result


__all__ = [
    "SUGGESTED_RANKS",
    "Classification",
    "RankVote",
    "Vote",
    "classify",
    "relate",
]
