# shadojus-world-cams

Curated global directory of officially published public webcams with spatial search, viewing cones, and host security policies. Zero dependencies, pure Python standard library.

## Features

- **Zero dependencies**: Pure Python standard library (>=3.9) with zero external packages.
- **Strict security policy**: Enforces HTTPS, port 443, non-IP hosts, no embedded credentials, and domain allowlists.
- **Spatial queries**: Fast Haversine distance calculations and nearest-neighbor radius filtering.
- **Field of view geometry**: Generates GeoJSON viewing cone polygons from camera coordinates, azimuth, and field of view.
- **Rich CLI**: Easy CLI commands for `near`, `search`, `cone`, and `categories`.

## Installation

```bash
pip install "git+https://github.com/Shadojus/open-world-cams#subdirectory=python"
```

This repository is the only official source.

## Python API

```python
from shadojus_world_cams import WorldCams, cone_geometry, haversine_km

cams = WorldCams()

# Search cameras near coordinates (lat, lon, radius_km)
nearby = cams.near(60.17, 24.94, radius_km=50, category="TRAFFIC")

# Substring search over name, country, operator, id
results = cams.search("Kilauea", category="VOLCANO")

# Generate GeoJSON viewing cone Polygon
cam = cams.get("ct-d01-086")
if cam:
    feature = cone_geometry(cam, range_km=1.5)
```

## CLI Usage

```bash
# Search within 50 km of Helsinki (space or comma coordinates, optional --live)
shadojus-world-cams near 60.17 24.94 --radius 50
shadojus-world-cams near 60.17,24.94 --radius 50 --live

# Text search
shadojus-world-cams search "volcano" --category VOLCANO

# Generate GeoJSON viewing cone
shadojus-world-cams cone ct-d01-086 --range 2.0

# Category summary
shadojus-world-cams categories --json
```

## Legal, Security & Opt-Out / Takedown Notice

All cameras indexed in this library are officially published public streams from national transport agencies, geological surveys, and observatories (e.g. Digitraffic Finland, Caltrans, USGS, NOAA, ESO).

- **No Media Re-hosting**: This project never downloads, caches, or re-hosts camera images or video streams. All URLs point directly to official endpoints.
- **Opt-Out & Takedowns**: If you are an operator or rights holder and wish to update metadata, restrict access, or have feeds removed, please open an issue or contact the maintainers for immediate removal.
