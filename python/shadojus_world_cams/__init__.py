"""Curated global directory of officially published public webcams."""

from __future__ import annotations

from .client import (
    ALLOWED_CAM_HOSTS,
    EARTH_RADIUS_KM,
    VALID_CATEGORIES,
    VALID_MEDIA_TYPES,
    WorldCams,
    cone_geometry,
    destination_point,
    haversine_km,
    is_approved_media_url,
    validate_cam,
)

__version__ = "1.0.0"

__all__ = [
    "ALLOWED_CAM_HOSTS",
    "EARTH_RADIUS_KM",
    "VALID_CATEGORIES",
    "VALID_MEDIA_TYPES",
    "WorldCams",
    "cone_geometry",
    "destination_point",
    "haversine_km",
    "is_approved_media_url",
    "validate_cam",
]
