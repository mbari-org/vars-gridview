"""Why a box in a query result could not be shown, and fixing bad boxes.

Loading drops boxes it cannot show (bad box JSON, no frame to draw on).
Each drop is recorded as a :class:`Skip` so the reason can be shown and
the box tracked down, not just logged.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from uuid import UUID

BOX_KEYS = ("x", "y", "width", "height")


@dataclass
class Skip:
    """One box left out of a result.

    Attributes:
        reason: Short, user-facing cause; skips are grouped by it.
        stage: ``row`` (unreadable row), ``box`` (bad box data) or
            ``frame`` (nothing to draw it on).
        association_uuid: The box, when known.
        detail: Specifics, such as the validation error.
        raw: Column values of an unreadable row.
    """

    reason: str
    stage: str
    association_uuid: UUID | None = None
    detail: str = ""
    raw: dict = field(default_factory=dict)


def repair_box(link_value: str | None) -> dict | None:
    """Return *link_value*'s box data made valid, or ``None`` if it can't be.

    Fixes the common faults safely: coordinates that are not integers are
    rounded, and a box hanging off the top or left edge is clipped there.
    Other keys are kept. Anything else (missing keys, bad JSON, no area
    left) needs a person.
    """
    try:
        data = json.loads(link_value or "")
    except ValueError:
        return None
    if not isinstance(data, dict) or any(k not in data for k in BOX_KEYS):
        return None
    try:
        x, y, w, h = (round(float(data[k])) for k in BOX_KEYS)
    except (TypeError, ValueError, OverflowError):
        return None
    if x < 0:
        w, x = w + x, 0
    if y < 0:
        h, y = h + y, 0
    if w <= 0 or h <= 0:
        return None
    fixed = {**data, "x": x, "y": y, "width": w, "height": h}
    return None if fixed == data else fixed


__all__ = ["BOX_KEYS", "Skip", "repair_box"]
