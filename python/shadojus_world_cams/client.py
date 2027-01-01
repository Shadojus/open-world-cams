from __future__ import annotations

import ipaddress
import json
import math
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple, Union
from urllib.parse import urlparse
import urllib.request
import zlib

EARTH_RADIUS_KM: float = 6371.0088

# Union of every allowedHosts array in data/SOURCES.json
ALLOWED_CAM_HOSTS: frozenset[str] = frozenset({
    "tie.digitraffic.fi",
    "weathercam.digitraffic.fi",
    "liikennetilanne.fintraffic.fi",
    "cwwp2.dot.ca.gov",
    "wzmedia.dot.ca.gov",
    "volcanoes.usgs.gov",
    "www.usgs.gov",
    "www.ndbc.noaa.gov",
    "gml.noaa.gov",
    "www.glerl.noaa.gov",
    "www.nps.gov",
    "www.eso.org",
    "archive.eso.org",
    "images.geonet.org.nz",
    "www.geonet.org.nz",
})

VALID_CATEGORIES: frozenset[str] = frozenset({
    "TRAFFIC",
    "MOUNTAIN",
    "VOLCANO",
    "COAST",
    "OBSERVATORY",
    "PARK",
    "WATERWAY",
    "OTHER",
})

VALID_MEDIA_TYPES: frozenset[str] = frozenset({
    "snapshot-jpg",
    "official-page",
    "hls-m3u8",
})


# Every upstream response is untrusted input: cap its size and clean its text.
MAX_JSON_BYTES: int = 32 * 1024 * 1024
_UNSAFE_TEXT = re.compile("[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+")


def _clean_text(value: Any, limit: int = 200) -> str:
    return _UNSAFE_TEXT.sub(" ", str(value)).strip()[:limit]


def _gunzip_bounded(raw: bytes) -> bytes:
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    data = decoder.decompress(raw, MAX_JSON_BYTES + 1)
    if len(data) > MAX_JSON_BYTES:
        raise ValueError("response too large")
    if not decoder.eof:
        raise ValueError("truncated gzip response")
    return data


class _ApprovedRedirects(urllib.request.HTTPRedirectHandler):
    """Follow redirects only while every hop stays on the allow-list."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        if not is_approved_media_url(newurl):
            raise ValueError("redirect not approved")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_opener = urllib.request.build_opener(_ApprovedRedirects)


def _is_ip_literal(host: str) -> bool:
    cleaned = host.strip("[]")
    try:
        ipaddress.ip_address(cleaned)
        return True
    except ValueError:
        return False


def is_approved_media_url(url: Any) -> bool:
    """Validate a media/page URL against the strict policy:
    - Must be a non-empty string
    - HTTPS scheme only (rejects http, rtsp, file, javascript, data, etc.)
    - Hostname present and NOT an IPv4 or IPv6 literal
    - No username or password embedded in URL
    - Port must be None or 443
    - Hostname (case-insensitive) exact match in ALLOWED_CAM_HOSTS (no wildcard subdomains)
    """
    if not isinstance(url, str):
        return False
    url_str = url.strip()
    if not url_str or len(url_str) > 2048 or re.search(r"[\x00-\x20\x7f\\]", url_str):
        return False

    try:
        parsed = urlparse(url_str)
    except Exception:
        return False

    if parsed.scheme.lower() != "https":
        return False

    # Check for credentials
    if parsed.username is not None or parsed.password is not None:
        return False
    netloc = parsed.netloc or ""
    if "@" in netloc:
        return False

    # Check port
    try:
        port = parsed.port
    except ValueError:
        return False
    if port not in (None, 443):
        return False

    hostname = parsed.hostname
    if not hostname:
        return False

    if _is_ip_literal(hostname):
        return False

    host_lower = hostname.lower()
    if host_lower not in ALLOWED_CAM_HOSTS:
        return False

    return True


def validate_cam(cam: Any) -> List[str]:
    """Validate a camera record dictionary against schema rules.
    Returns a list of error descriptions (empty list if valid).
    """
    if not isinstance(cam, dict):
        return ["cam must be a dictionary"]

    errors: List[str] = []

    # id: required non-empty string
    cam_id = cam.get("id")
    if not isinstance(cam_id, str) or not cam_id.strip():
        errors.append("id is required and must be a non-empty string")

    # name: required non-empty string
    name = cam.get("name")
    if not isinstance(name, str) or not name.strip():
        errors.append("name is required and must be a non-empty string")

    # category: UPPERCASE in VALID_CATEGORIES
    category = cam.get("category")
    if category not in VALID_CATEGORIES:
        errors.append(f"category must be one of {sorted(VALID_CATEGORIES)}")

    # lat: number -90 .. 90
    lat = cam.get("lat")
    if lat is None or isinstance(lat, bool) or not isinstance(lat, (int, float)) or not (-90.0 <= float(lat) <= 90.0):
        errors.append("lat must be a number between -90 and 90")

    # lon: number -180 .. 180
    lon = cam.get("lon")
    if lon is None or isinstance(lon, bool) or not isinstance(lon, (int, float)) or not (-180.0 <= float(lon) <= 180.0):
        errors.append("lon must be a number between -180 and 180")

    # azimuthDeg: None or number 0 <= x < 360
    azimuth = cam.get("azimuthDeg")
    if azimuth is not None:
        if isinstance(azimuth, bool) or not isinstance(azimuth, (int, float)) or not (0 <= float(azimuth) < 360):
            errors.append("azimuthDeg must be None or a number between 0 and 359 (0 <= azimuthDeg < 360)")

    # fovDeg: optional number > 0 and <= 360
    fov = cam.get("fovDeg")
    if fov is not None:
        if isinstance(fov, bool) or not isinstance(fov, (int, float)) or not (0 < float(fov) <= 360):
            errors.append("fovDeg must be a positive number up to 360")

    # operator: non-empty string
    operator = cam.get("operator")
    if not isinstance(operator, str) or not operator.strip():
        errors.append("operator is required and must be a non-empty string")

    # license: non-empty string
    cam_license = cam.get("license")
    if not isinstance(cam_license, str) or not cam_license.strip():
        errors.append("license is required and must be a non-empty string")

    # attribution: non-empty string
    attribution = cam.get("attribution")
    if not isinstance(attribution, str) or not attribution.strip():
        errors.append("attribution is required and must be a non-empty string")

    # pageUrl: approved HTTPS URL
    page_url = cam.get("pageUrl")
    if not is_approved_media_url(page_url):
        errors.append("pageUrl must be an approved HTTPS URL from ALLOWED_CAM_HOSTS")

    # imageUrl: None or approved HTTPS URL
    image_url = cam.get("imageUrl")
    if image_url is not None and not is_approved_media_url(image_url):
        errors.append("imageUrl must be None or an approved HTTPS URL from ALLOWED_CAM_HOSTS")

    # mediaType: optional string in VALID_MEDIA_TYPES
    media_type = cam.get("mediaType")
    if media_type is not None and media_type not in VALID_MEDIA_TYPES:
        errors.append(f"mediaType must be one of {sorted(VALID_MEDIA_TYPES)}")

    return errors


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calculate the great-circle distance between two points on the Earth in kilometers.
    Uses spherical radius R = 6371.0088 km.
    """
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)

    a = (math.sin(delta_phi / 2.0) ** 2 +
         math.cos(phi1) * math.cos(phi2) * (math.sin(delta_lambda / 2.0) ** 2))
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_KM * c


def destination_point(lat: float, lon: float, distance_km: float, bearing_deg: float) -> Tuple[float, float]:
    """Calculate the destination point given a start point (lat, lon), distance (km),
    and initial bearing (degrees) on a sphere with R = 6371.0088 km.
    Returns (dest_lat, dest_lon) in degrees.
    """
    delta = distance_km / EARTH_RADIUS_KM
    theta = math.radians(bearing_deg)
    phi1 = math.radians(lat)
    lambda1 = math.radians(lon)

    phi2 = math.asin(
        math.sin(phi1) * math.cos(delta) +
        math.cos(phi1) * math.sin(delta) * math.cos(theta)
    )
    lambda2 = lambda1 + math.atan2(
        math.sin(theta) * math.sin(delta) * math.cos(phi1),
        math.cos(delta) - math.sin(phi1) * math.sin(phi2)
    )
    dest_lat = math.degrees(phi2)
    dest_lon = (math.degrees(lambda2) + 540.0) % 360.0 - 180.0
    return dest_lat, dest_lon


def cone_geometry(cam: Dict[str, Any], range_km: float = 1.0, steps: int = 16) -> Dict[str, Any]:
    """Generate a GeoJSON Polygon Feature representing the camera's field-of-view cone.
    - If azimuthDeg is None: full 360° circle polygon with 72 segments (radius range_km).
    - Else: viewing cone starting at apex [lon, lat], sweeping from
      (azimuth - fov/2) to (azimuth + fov/2) over (steps + 1) points, and closing back at apex.
    - Coordinates [lon, lat] are rounded to 6 decimals.
    - Properties contain {id, azimuthDeg, fovDeg, rangeKm}.
    """
    lat = float(cam["lat"])
    lon = float(cam["lon"])
    apex = [round(lon, 6), round(lat, 6)]

    azimuth = cam.get("azimuthDeg")
    fov_raw = cam.get("fovDeg")
    fov = 60.0 if fov_raw is None else float(fov_raw)

    if azimuth is None:
        num_segments = 72
        ring: List[List[float]] = []
        for i in range(num_segments + 1):
            bearing = (i * 360.0) / num_segments
            pt_lat, pt_lon = destination_point(lat, lon, range_km, bearing)
            ring.append([round(pt_lon, 6), round(pt_lat, 6)])
        az_val = None
    else:
        az_val = float(azimuth)
        start_bearing = az_val - fov / 2.0
        arc_points: List[List[float]] = []
        for i in range(steps + 1):
            bearing = start_bearing + (i * fov) / steps
            pt_lat, pt_lon = destination_point(lat, lon, range_km, bearing)
            arc_points.append([round(pt_lon, 6), round(pt_lat, 6)])
        ring = [apex] + arc_points + [apex]

    return {
        "type": "Feature",
        "geometry": {
            "type": "Polygon",
            "coordinates": [ring],
        },
        "properties": {
            "id": cam.get("id"),
            "azimuthDeg": az_val,
            "fovDeg": fov,
            "rangeKm": range_km,
        },
    }


class WorldCams:
    """Directory and query interface for curated open world cameras."""

    def __init__(self, path: Optional[Union[str, Path]] = None, live: bool = False) -> None:
        self.cams: List[Dict[str, Any]] = []
        self._sources: List[Dict[str, Any]] = []
        self._load(path)
        if live:
            self.merge_live()

    def _load(self, path: Optional[Union[str, Path]]) -> None:
        if path is not None:
            p = Path(path)
            if p.exists():
                with open(p, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    self.cams = data.get("cams", [])
                    return

        # Try bundled cams.json
        bundled = Path(__file__).resolve().parent / "data" / "cams.json"
        if bundled.exists():
            try:
                with open(bundled, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    self.cams = data.get("cams", [])
                    return
            except Exception:
                pass

        # Check repository root data/seed.json if available
        repo_seed = Path(__file__).resolve().parents[2] / "data" / "seed.json"
        if repo_seed.exists():
            try:
                with open(repo_seed, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    self.cams = data.get("cams", [])
                    return
            except Exception:
                pass

        self.cams = []

    def get(self, cam_id: str) -> Optional[Dict[str, Any]]:
        """Retrieve a single camera by ID or None."""
        for cam in self.cams:
            if cam.get("id") == cam_id:
                return dict(cam)
        return None

    def near(
        self,
        lat: float,
        lon: float,
        radius_km: float = 50.0,
        category: Optional[str] = None,
        limit: int = 20,
    ) -> List[Dict[str, Any]]:
        """Find cameras within radius_km, sorted ascending by distanceKm."""
        results: List[Dict[str, Any]] = []
        cat_upper = category.upper() if category else None

        for cam in self.cams:
            if cat_upper is not None:
                if str(cam.get("category", "")).upper() != cat_upper:
                    continue
            cam_lat = cam.get("lat")
            cam_lon = cam.get("lon")
            if cam_lat is None or cam_lon is None:
                continue

            dist = haversine_km(lat, lon, float(cam_lat), float(cam_lon))
            if dist <= radius_km:
                cam_copy = dict(cam)
                cam_copy["distanceKm"] = round(dist, 3)
                results.append(cam_copy)

        results.sort(key=lambda x: x["distanceKm"])
        return results[:limit]

    def search(
        self,
        q: str,
        category: Optional[str] = None,
        country: Optional[str] = None,
        limit: int = 20,
    ) -> List[Dict[str, Any]]:
        """Case-insensitive substring search over id, name, category, country, region, operator, and sourceId."""
        q_lower = q.lower().strip()
        cat_upper = category.upper().strip() if category else None
        country_upper = country.upper().strip() if country else None
        results: List[Dict[str, Any]] = []

        for cam in self.cams:
            if cat_upper is not None:
                if str(cam.get("category", "")).upper() != cat_upper:
                    continue
            if country_upper is not None:
                if str(cam.get("country", "")).upper() != country_upper:
                    continue

            name = str(cam.get("name", "")).lower()
            cam_id = str(cam.get("id", "")).lower()
            c_cat = str(cam.get("category", "")).lower()
            c_country = str(cam.get("country", "")).lower()
            c_region = str(cam.get("region", "") or "").lower()
            operator = str(cam.get("operator", "")).lower()
            source_id = str(cam.get("sourceId", "")).lower()

            searchable = f"{cam_id} {name} {c_cat} {c_country} {c_region} {operator} {source_id}"
            if not q_lower or q_lower in searchable:
                results.append(dict(cam))
                if len(results) >= limit:
                    break

        return results

    def categories(self) -> Dict[str, int]:
        """Return counts of cameras grouped by category."""
        counts: Dict[str, int] = {}
        for cam in self.cams:
            cat = cam.get("category")
            if cat:
                counts[cat] = counts.get(cat, 0) + 1
        return counts

    def sources(self) -> List[Dict[str, Any]]:
        """Return source definitions from bundled SOURCES.json if present, else empty list."""
        candidates = [
            Path(__file__).resolve().parent / "data" / "SOURCES.json",
            Path(__file__).resolve().parent / "data" / "sources.json",
            Path(__file__).resolve().parents[2] / "data" / "SOURCES.json",
        ]
        for candidate in candidates:
            if candidate.exists():
                try:
                    with open(candidate, "r", encoding="utf-8") as f:
                        data = json.load(f)
                        if isinstance(data, dict) and "sources" in data:
                            return data["sources"]
                except Exception:
                    continue
        return []

    def geojson(self) -> Dict[str, Any]:
        """Return all cameras as a GeoJSON FeatureCollection of Point features."""
        features: List[Dict[str, Any]] = []
        for cam in self.cams:
            lat = cam.get("lat")
            lon = cam.get("lon")
            if lat is not None and lon is not None:
                features.append({
                    "type": "Feature",
                    "geometry": {
                        "type": "Point",
                        "coordinates": [round(float(lon), 6), round(float(lat), 6)],
                    },
                    "properties": dict(cam),
                })
        return {
            "type": "FeatureCollection",
            "features": features,
        }

    _live_cache_ts: float = 0.0
    _live_cache_cams: Optional[List[Dict[str, Any]]] = None

    @staticmethod
    def live_digitraffic(station_id: Optional[str] = None, timeout: float = 10.0) -> Dict[str, Any]:
        """Fetch live metadata for Finnish Digitraffic weather camera station(s).
        When station_id is None, fetches the GeoJSON FeatureCollection of all stations.
        When station_id is provided, validates format (^C\\d{5}$) before requesting.
        Sends Accept-Encoding: gzip and decompresses gzipped responses.
        Zero third-party dependencies, standard library urllib only.
        """
        if station_id is None:
            url = "https://tie.digitraffic.fi/api/weathercam/v1/stations"
        else:
            if not isinstance(station_id, str) or not re.fullmatch(r"C[0-9]{5}", station_id):
                raise ValueError(f"Invalid Digitraffic station ID '{station_id}', expected format C##### (e.g. C01501)")
            url = f"https://tie.digitraffic.fi/api/weathercam/v1/stations/{station_id}"

        req = urllib.request.Request(
            url,
            headers={
                "Digitraffic-User": "open-world-cams",
                "Accept": "application/json",
                "Accept-Encoding": "gzip",
            },
        )
        with _opener.open(req, timeout=timeout) as response:
            raw = response.read(MAX_JSON_BYTES + 1)
            if len(raw) > MAX_JSON_BYTES:
                raise ValueError("response too large")
            encoding = ""
            headers = getattr(response, "headers", None)
            if headers is not None and hasattr(headers, "get"):
                encoding = str(headers.get("Content-Encoding") or headers.get("content-encoding") or "")
            elif hasattr(response, "getheader"):
                encoding = str(response.getheader("Content-Encoding") or "")
            if "gzip" in encoding.lower():
                raw = _gunzip_bounded(raw)
            return json.loads(raw.decode("utf-8"))

    @classmethod
    def live_digitraffic_cams(cls, timeout: float = 10.0, ttl_seconds: float = 300.0) -> List[Dict[str, Any]]:
        """Fetch and normalize live Digitraffic stations into camera records (5-min cache)."""
        now = time.monotonic()
        if cls._live_cache_cams is not None and (now - cls._live_cache_ts) < ttl_seconds:
            return [dict(c) for c in cls._live_cache_cams]

        fc = cls.live_digitraffic(None, timeout=timeout)
        cams: List[Dict[str, Any]] = []
        for feat in fc.get("features", []) if isinstance(fc, dict) else []:
            if not isinstance(feat, dict):
                continue
            props = feat.get("properties")
            if not isinstance(props, dict) or not props.get("id"):
                continue
            geom = feat.get("geometry")
            coords = geom.get("coordinates") if isinstance(geom, dict) else None
            if not isinstance(coords, (list, tuple)) or len(coords) < 2:
                continue
            try:
                lon, lat = float(coords[0]), float(coords[1])
            except (TypeError, ValueError):
                continue
            if not (math.isfinite(lat) and math.isfinite(lon) and -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
                continue
            names = props.get("names") if isinstance(props.get("names"), dict) else {}
            place = _clean_text(names.get("en") or names.get("fi") or props.get("name") or props.get("id"))
            presets = props.get("presets")
            for preset in presets if isinstance(presets, list) else []:
                if not isinstance(preset, dict) or preset.get("inCollection") is False:
                    continue
                pid = preset.get("id")
                if not isinstance(pid, str) or not re.fullmatch(r"C[0-9]{7}", pid):
                    continue
                img_url = f"https://weathercam.digitraffic.fi/{pid}.jpg"
                pres_name = _clean_text(preset.get("presentationName") or "")
                label = f"{place} \u2192 {pres_name}" if pres_name else str(place)
                cams.append({
                    "id": f"fi-{pid}",
                    "sourceId": "digitraffic-fi",
                    "name": label,
                    "category": "TRAFFIC",
                    "country": "FI",
                    "lat": round(lat, 6),
                    "lon": round(lon, 6),
                    "azimuthDeg": None,
                    "fovDeg": 60,
                    "mediaType": "snapshot-jpg",
                    "imageUrl": img_url if is_approved_media_url(img_url) else None,
                    "pageUrl": "https://liikennetilanne.fintraffic.fi/",
                    "operator": "Fintraffic Tie Oy (Finland)",
                    "license": "CC BY 4.0",
                    "attribution": "Traffic Management Finland / Fintraffic Digitraffic (CC BY 4.0)",
                    "refreshSeconds": props.get("collectionInterval") or 600,
                })
        cls._live_cache_cams = cams
        cls._live_cache_ts = now
        return [dict(c) for c in cams]

    def merge_live(self, timeout: float = 10.0) -> None:
        """Merge live Digitraffic stations into this WorldCams instance."""
        existing_ids = {c.get("id") for c in self.cams}
        for cam in self.live_digitraffic_cams(timeout=timeout):
            if cam.get("id") not in existing_ids:
                self.cams.append(cam)
                existing_ids.add(cam.get("id"))
