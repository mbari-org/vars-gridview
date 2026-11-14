"""Population quantity: one box drawn around a group of animals.

VARS records it as ``population-quantity | self | N`` on the observation.
Annotators use 999 for "a bunch" when they didn't count. For training,
such a box is a crowd region (COCO's ``iscrowd``): neither one instance nor
background.
"""

from __future__ import annotations

POPULATION_LINK = "population-quantity"
# What annotators enter for "many, not counted".
MANY = "999"

__all__ = ["MANY", "POPULATION_LINK"]
