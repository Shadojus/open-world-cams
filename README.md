# Open World Cams

[![CI](https://github.com/shadojus/open-world-cams/actions/workflows/ci.yml/badge.svg)](https://github.com/shadojus/open-world-cams/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/code-MIT-blue.svg)](LICENSE)
[![deps: 0](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

A zero-dependency directory of **officially published public cameras** — road-weather cams, volcano cams, ocean buoy cams, national-park cams, observatory sky cams — with a spatial SQLite index, GeoJSON **viewing-cone** calculator, REST server, CLI, MCP server and a Python client.

It is a **directory, not a mirror**: records carry coordinates, operator, licence and attribution, the view bearing where one is published, plus a link to the operator's own page or image URL. **This project never re-hosts, proxies, caches or records camera imagery.**

The bundled world catalogue lists 8,127 cameras. **1,305 of them have a known view bearing**; for all others `azimuthDeg` is `null` and the map shows no direction.

**Live Tool:** <https://open-world-cams.shadojus.com> (part of [shadojus.com/open](https://shadojus.com/open)) · Static Explorer: [`docs/`](docs/index.html) — dark-instrument world map of the full catalog with clusters, pinch zoom, directional view cones (where the operator or OpenStreetMap publishes a bearing), category filters and live Digitraffic status. Coastlines: Natural Earth (public domain); place names: GeoNames (CC BY 4.0).

## Quick start

Install from this repository; it is the only official source.

```bash
# CLI (Node >= 22.5)
npx github:Shadojus/open-world-cams near 60.17 24.94 --radius 50
npx github:Shadojus/open-world-cams near 60.17,24.94 --radius 50 --live
npx github:Shadojus/open-world-cams search volcano --category VOLCANO
npx github:Shadojus/open-world-cams cone ct-d01-086 --range 2     # GeoJSON viewing cone

# REST API on 127.0.0.1:8787
npx github:Shadojus/open-world-cams serve
curl "http://localhost:8787/v1/cams/near?lat=60.17&lon=24.94&radius_km=50&live=1"

# MCP (stdio, JSON-RPC 2.0, protocolVersion 2024-11-05)
npx github:Shadojus/open-world-cams --mcp
```

MCP client config:

```json
{ "mcpServers": { "world-cams": { "command": "npx", "args": ["-y", "github:Shadojus/open-world-cams", "--mcp"] } } }
```

Python (>= 3.9, stdlib only):

```bash
pip install "git+https://github.com/Shadojus/open-world-cams#subdirectory=python"
```

```python
from shadojus_world_cams import WorldCams
print(WorldCams().near(60.17, 24.94, radius_km=50))
```

Library:

```js
import { CamIndex, coneGeometry, checkCamHealth, isApprovedMediaUrl } from '@shadojus/open-world-cams';
const idx = new CamIndex();
const [cam] = idx.near(60.17, 24.94, { radiusKm: 50, limit: 1 });
const cone = coneGeometry(cam, 2);          // GeoJSON Feature<Polygon>, range 2 km
const health = await checkCamHealth(cam);   // status-only probe of the operator URL
```

## Data model

`data/seed.json` → `{ schemaVersion, generatedAt, count, cams: [...] }`

| field | meaning |
| --- | --- |
| `id`, `sourceId` | stable id; key into `data/SOURCES.json` |
| `name`, `country` | display name, ISO 3166-1 alpha-2 (`AQ` allowed) |
| `category` | `TRAFFIC` `MOUNTAIN` `VOLCANO` `COAST` `OBSERVATORY` `PARK` `WATERWAY` `OTHER` (webcams from OpenStreetMap whose subject is not stated) |
| `lat`, `lon` | WGS-84. Where the operator publishes no camera position, the official site/summit position is used and noted in `notes` |
| `azimuthDeg` | view bearing (0 = north, clockwise) **or `null` when unknown** — never guessed. Digitraffic publishes no bearing, so those cams render as a ring |
| `fovDeg` | horizontal field of view, default 60 |
| `mediaType` | `snapshot-jpg` (stable operator image URL), `hls-m3u8`, or `official-page` |
| `imageUrl`, `pageUrl` | operator-hosted URLs; both pass `isApprovedMediaUrl` |
| `operator`, `license`, `attribution` | **mandatory** on every record (enforced by `validateCam` and tests) |
| `refreshSeconds`, `verifiedAt`, `notes` | optional |

**Cone geometry** — `coneGeometry(cam, rangeKm = 1, steps = 16)`: a closed GeoJSON polygon — apex, `steps+1` great-circle arc points from `az − fov/2` to `az + fov/2`, apex. `azimuthDeg: null` yields a 72-segment circle. (Python: `cone_geometry`.)

### REST

`GET /health` · `/openapi.json` (OpenAPI 3.1.0) · `/v1/sources` · `/v1/cams?q=&category=&country=&source=&limit=&format=geojson&live=1` · `/v1/cams/near?lat=&lon=&radius_km=&category=&limit=&live=1` · `/v1/cams/:id` · `/v1/cams/:id/cone?range_km=` · `/v1/cams/:id/health`

CORS `*`, SHA-256 `ETag` with `304`, per-client rate limit (IPv6 clients are bucketed by `/64`), GET/HEAD only.

### Spatial index

`npm run build:data` builds `data/cams.sqlite` (`node:sqlite`, with an R\*Tree index) from the seed. The file is git-ignored; the runtime itself needs no database.

## Sources & coverage

| source | operator | licence | live adapter | seed records |
| --- | --- | --- | --- | --- |
| `digitraffic-fi` | Fintraffic (FI) | CC BY 4.0 | yes (`src/sources/digitraffic.mjs`) | road-weather cams, incl. Arctic Lapland |
| `caltrans-cctv` | Caltrans (US-CA) | Public domain | yes (`src/sources/caltrans.mjs`) | highway CCTV, all districts reachable |
| `usgs-volcanoes` | USGS | US public domain | no | HVO + Shasta |
| `noaa-ndbc-buoycam` | NOAA NDBC | US public domain | no | buoy stations |
| `nps-webcams` | US NPS | US public domain | no | Yellowstone, Grand Canyon, Rainier, … |
| `eso-allsky` | ESO | CC BY 4.0 | no | Paranal, Chajnantor |
| `geonet-nz` | GNS Science | CC BY 3.0 NZ | no | Ruapehu, Ngauruhoe, Taranaki |

The bundled world catalogue also contains these sources. They are not part of the curated seed:

| source | operator | licence | catalogue records |
| --- | --- | --- | --- |
| `osm-webcams` | OpenStreetMap contributors | ODbL; imagery under the terms of each operator | 1,461 |
| `tfl-jamcams` | Transport for London (GB) | Open Government Licence v3.0 | 795 |
| `hko-weather-cams` | Hong Kong Observatory (HK) | Hong Kong Open Data (DATA.GOV.HK) | 33 |
| `sg-lta-traffic` | Land Transport Authority (SG) | Singapore Open Data Licence | 8 |

Every seed record was verified against the operator at curation time (`verifiedAt`). Webcams go offline; use `checkCamHealth` / `/v1/cams/:id/health` for a live status. `node tools/build-seed.mjs --live` refreshes the Digitraffic/Caltrans records from the official APIs (`--refresh` refetches everything) and re-validates the whole set.

## Legal & security policy

- **Official, public, intentionally published cameras only.** No private, unsecured, default-credential, IoT, home or RTSP cameras, ever. No scraping of third-party aggregators.
- **`ALLOWED_CAM_HOSTS` + `isApprovedMediaUrl(url)`** gate every URL: HTTPS only, exact allow-listed hostname (no wildcards or suffix matches), no raw IP literals (v4/v6/numeric), no embedded credentials, no custom ports. The host list must equal the union of `allowedHosts` in `data/SOURCES.json` (tested). It covers the curated directory that the CLI, REST API, MCP server and Python client serve. The bundled world catalogue (`loadWorldCams()`, also shown by the explorer) is broader: it also carries OpenStreetMap webcam entries (`osm-webcams`) whose links lead to third-party sites, so treat those URLs as unverified external links and pass them through `isApprovedMediaUrl` before fetching anything. The explorer embeds images from allow-listed hosts and from three open-data feeds pinned to the operator's own path (Transport for London, Hong Kong Observatory, LTA Singapore); it labels every other link as an external site.
- **Never re-host.** The library, server and CLI return operator URLs; the explorer hotlinks with `referrerpolicy="no-referrer"` under a strict CSP. `checkCamHealth` sends a HEAD (or 1-byte ranged GET) to an approved URL, reads status/headers only and discards the body.
- **Attribution travels with the data.** `operator`, `license` and `attribution` are mandatory; show them wherever you show a camera. Licences apply to the operators' imagery — this repository's MIT licence covers only the code and the directory metadata.
- Be a polite client: respect each operator's refresh interval (`refreshSeconds`) and terms; Digitraffic requests carry a `Digitraffic-User` header.
- Cameras can show people and vehicles. Do not use the directory for surveillance, identification or tracking.

## Takedown / Opt-Out

Operators, landowners or anyone depicted can request removal of any record, no justification needed:

1. Open an issue at <https://github.com/shadojus/open-world-cams/issues> titled `Takedown: <camera id or operator>` (or contact the maintainers privately as described in [SECURITY.md](SECURITY.md)).
2. Name the camera id(s) or the whole operator and, if you are the operator, how to verify (e.g. a note on your official page).
3. The record is removed from the curated data (`data/`, `docs/cams.json`, Python package), from the world catalogue (`cameras-world.json.gz` in `data/` and `docs/`) and from the next release **within 7 days** (usually much faster); an operator opt-out also removes the host from `ALLOWED_CAM_HOSTS` and `SOURCES.json`.

Because no imagery is hosted here, removing the directory entry is sufficient; to take a camera offline itself, contact the operator.

## Development

```bash
node --test test/*.test.mjs                  # contract tests
python -m unittest discover -s python/tests  # Python client tests
npm run build:data                           # data/cams.sqlite
```

Adding a camera: append a record to `data/curated.json`, verify the page/image URL returns HTTP 200 from the operator's allow-listed host, then `node tools/build-seed.mjs`. The build rejects any record that fails `validateCam`.

## License

Code and directory metadata: [MIT](LICENSE). Imagery and operator data remain under their operators' licences (see `data/SOURCES.json`).
