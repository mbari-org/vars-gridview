from __future__ import annotations

from vars_gridview.services.classify import classify
from vars_gridview.services.vectors import Hit

POEOBIUS = {
    "kingdom": "Animalia",
    "phylum": "Annelida",
    "family": "Flabelligeridae",
    "genus": "Poeobius",
    "species": "Poeobius meseres",
}
OTHER_FLAB = {**POEOBIUS, "genus": "Flota", "species": "Flota flabelligera"}


def hit(score: float, concept: str, taxonomy: dict) -> Hit:
    return Hit("x", score, {"observation": {"concept": concept}, "taxonomy": taxonomy})


def test_decisive_neighbours_suggest_the_concept() -> None:
    hits = [hit(0.95, "Poeobius meseres", POEOBIUS)] * 8 + [hit(0.80, "Beroe", {})]

    result = classify(hits, current="Poeobius meseres")

    assert result.suggestion.name == "Poeobius meseres"
    assert result.suggestion_rank == "concept"
    assert result.agreement > 0.95


def test_split_species_fall_back_to_the_shared_family() -> None:
    hits = [hit(0.9, "Poeobius meseres", POEOBIUS)] * 3 + [
        hit(0.9, "Flota flabelligera", OTHER_FLAB)
    ] * 3

    result = classify(hits, threshold=0.7)

    assert result.suggestion.name == "Flabelligeridae"
    assert result.suggestion_rank == "family"
    assert [r.rank for r in result.ranks][:2] == ["kingdom", "phylum"]


def test_closer_neighbours_outweigh_more_numerous_far_ones() -> None:
    hits = [hit(0.95, "Beroe", {})] * 2 + [hit(0.80, "Bolinopsis", {})] * 10

    assert classify(hits).concepts[0].name == "Beroe"


def test_a_coarser_current_label_gets_credit_for_its_rank() -> None:
    hits = [hit(0.9, "Poeobius meseres", POEOBIUS)] * 5

    assert classify(hits, current="Poeobius").agreement > 0.9
    assert classify(hits, current="Beroe").agreement == 0


def test_no_neighbours_no_suggestion() -> None:
    result = classify([], current="Beroe")
    assert result.suggestion is None and result.neighbors == 0
