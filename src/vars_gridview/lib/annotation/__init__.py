"""Annotation-related domain models and helpers."""

from vars_gridview.lib.annotation.box_handler import BoxHandler
from vars_gridview.lib.annotation.localization import BoundingBoxLocalization
from vars_gridview.lib.annotation.observation import Observation

__all__ = ["BoundingBoxLocalization", "BoxHandler", "Observation"]
