"""Load every bounding box on one imaged moment (the "other boxes" overlay)."""

from __future__ import annotations

import logging
from uuid import UUID

from pydantic import ValidationError

from vars_gridview.lib.annotation.coordinates import CoordinateError
from vars_gridview.lib.annotation.localization import (
    BOUNDING_BOX,
    BoundingBoxLocalization,
    FrameSize,
    LocalizationRecord,
)
from vars_gridview.lib.annotation.observation import Observation
from vars_gridview.lib.m3.clients import AnnosaurusClient

_log = logging.getLogger(__name__)


def load_frame_boxes(
    client: AnnosaurusClient,
    imaged_moment_uuid: UUID,
    frame: FrameSize,
) -> list[BoundingBoxLocalization]:
    """Every bounding-box localization on one imaged moment, whatever the
    query was, bound to *frame* (the media the tile shows).

    Reads ``GET /imagedmoments/{uuid}`` (observations with their
    localizations).

    Raises:
        requests.HTTPError: If Annosaurus refuses the request.
    """
    response = client.get_imaged_moment(str(imaged_moment_uuid))
    response.raise_for_status()
    moment = response.json()

    boxes: list[BoundingBoxLocalization] = []
    for obs in moment.get("observations", []) or []:
        try:
            observation = Observation(
                uuid=UUID(str(obs["uuid"])),
                concept=obs.get("concept") or "",
                observer=obs.get("observer") or "",
                group=obs.get("group") or "",
                imaged_moment_uuid=imaged_moment_uuid,
            )
        except (KeyError, ValueError) as exc:
            _log.debug(f"Skipping malformed observation: {exc}")
            continue
        for loc in obs.get("localizations", []) or []:
            if loc.get("localization_type") != BOUNDING_BOX:
                continue
            try:
                record = LocalizationRecord.model_validate(
                    {"observation_uuid": str(observation.uuid), **loc}
                )
                boxes.append(BoundingBoxLocalization(record, observation, frame))
            except (ValidationError, CoordinateError, ValueError) as exc:
                _log.debug(f"Skipping invalid bounding box: {exc}")
    return boxes


__all__ = ["load_frame_boxes"]
