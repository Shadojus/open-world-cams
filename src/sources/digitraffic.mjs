// Fintraffic Digitraffic road weather cameras (CC BY 4.0).
// API: https://tie.digitraffic.fi/api/weathercam/v1/stations  (GeoJSON)
// Docs: https://www.digitraffic.fi/en/road-traffic/#weather-cameras
// Digitraffic asks clients to send a `Digitraffic-User` header.
import { isApprovedMediaUrl } from '../policy.mjs';
import { cleanText, fetchJson } from './http.mjs';

export const SOURCE_ID = 'digitraffic-fi';
export const BASE = 'https://tie.digitraffic.fi/api/weathercam/v1';
export const HEADERS = Object.freeze({ 'Digitraffic-User': 'open-world-cams', 'Accept-Encoding': 'gzip' });
export const STATION_ID_RE = /^C\d{5}$/;
export const PRESET_ID_RE = /^C\d{7}$/;

const MOUNTAIN_HINT = /ylläs|yllas|kilpisj|saariselk|ivalo|utsjoki|inari|sodankyl|levi|kittil|muonio|enont|salla|kuusamo|ruka|pallas|nuorgam|raja-?jooseppi|kaamanen/i;
const COAST_HINT = /hanko|åland|aland|eckerö|kruunupyy|lohtaja|parainen|virolahti|kemi\b|tornio|merikarvia|pori\b|uusikaupunki|kristiinankaupunki|kasko|vaasa|kokkola|oulu|rauma|loviisa|kotka|hamina|porvoo|naantali|turku|ahvenanmaa|\bsaaristo|lauttasaari/i;

export function categoryFor(name) {
  if (MOUNTAIN_HINT.test(name)) return 'MOUNTAIN';
  if (COAST_HINT.test(name)) return 'COAST';
  return 'TRAFFIC';
}

const getJson = (url, { fetchImpl = fetch, timeoutMs = 10000 } = {}) => fetchJson(url, { headers: HEADERS, fetchImpl, timeoutMs });

export const fetchStations = (opts) => getJson(`${BASE}/stations`, opts);

export function fetchStation(stationId, opts) {
  if (!STATION_ID_RE.test(stationId)) throw new Error(`invalid Digitraffic station id: ${stationId}`);
  return getJson(`${BASE}/stations/${stationId}`, opts);
}

/**
 * Normalise one station detail document (GET /stations/{id}) into cam records,
 * one per collected preset. Digitraffic publishes no compass azimuth, so
 * azimuthDeg stays null (honest unknown) unless supplied via `overrides`.
 */
export function toCams(detail, { overrides = {}, license } = {}) {
  if (detail?.type === 'FeatureCollection' && Array.isArray(detail.features)) {
    return detail.features.flatMap((f) => toCams(f, { overrides, license }));
  }
  const p = detail?.properties ?? detail;
  const coords = detail?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2 || !p?.id) return [];
  const [lon, lat] = coords;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return [];
  const place = cleanText(p.names?.en ?? p.names?.fi ?? p.name);
  const out = [];
  for (const preset of Array.isArray(p.presets) ? p.presets : []) {
    if (!preset || typeof preset !== 'object' || preset.inCollection === false) continue;
    if (!PRESET_ID_RE.test(preset.id)) continue;
    const imageUrl = `https://weathercam.digitraffic.fi/${preset.id}.jpg`;
    const o = overrides[preset.id] ?? {};
    const label = preset.presentationName ? `${place} → ${cleanText(preset.presentationName)}` : place;
    out.push({
      id: `fi-${preset.id}`,
      sourceId: SOURCE_ID,
      name: label,
      category: o.category ?? categoryFor(`${p.name} ${place}`),
      country: 'FI',
      lat: Math.round(lat * 1e6) / 1e6,
      lon: Math.round(lon * 1e6) / 1e6,
      azimuthDeg: o.azimuthDeg ?? null,
      fovDeg: o.fovDeg ?? 60,
      mediaType: 'snapshot-jpg',
      imageUrl: isApprovedMediaUrl(imageUrl) ? imageUrl : null,
      pageUrl: 'https://liikennetilanne.fintraffic.fi/',
      operator: 'Fintraffic Tie Oy (Finland)',
      license: license ?? 'CC BY 4.0',
      attribution: 'Traffic Management Finland / Fintraffic Digitraffic (CC BY 4.0)',
      refreshSeconds: p.collectionInterval ?? 600,
    });
  }
  return out;
}

export async function fetchLiveCams(opts = {}) {
  const fc = await fetchStations(opts);
  return toCams(fc, opts);
}
