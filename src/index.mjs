// @shadojus/open-world-cams — directory of officially published public cameras.
// Zero dependencies. Never fetches or re-hosts imagery except an explicit,
// opt-in health probe (HEAD/GET status only; the body is discarded).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { haversineKm, bearingDeg, coneGeometry, destinationPoint } from './geo.mjs';
import { ALLOWED_CAM_HOSTS, CATEGORIES, MEDIA_TYPES, isApprovedMediaUrl, validateCam } from './policy.mjs';
import * as digitraffic from './sources/digitraffic.mjs';
import * as caltrans from './sources/caltrans.mjs';

export { haversineKm, bearingDeg, coneGeometry, destinationPoint, ALLOWED_CAM_HOSTS, CATEGORIES, MEDIA_TYPES, isApprovedMediaUrl, validateCam, digitraffic, caltrans };

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

export const readJson = (name) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8'));
export const loadSources = () => readJson('SOURCES.json');
export const loadCams = () => readJson('seed.json').cams;

const norm = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export class CamIndex {
  constructor(cams = loadCams()) {
    this.cams = cams;
    this.byId = new Map(cams.map((c) => [c.id, c]));
  }

  get(id) { return this.byId.get(id) ?? null; }

  /** Cams within radiusKm of a point, nearest first, each with `distanceKm`. */
  near(lat, lon, { radiusKm = 50, category, limit = 20 } = {}) {
    const cat = category ? String(category).toUpperCase() : null;
    const out = [];
    for (const c of this.cams) {
      if (cat && c.category !== cat) continue;
      const d = haversineKm(lat, lon, c.lat, c.lon);
      if (d <= radiusKm) out.push({ ...c, distanceKm: Math.round(d * 1000) / 1000 });
    }
    out.sort((a, b) => a.distanceKm - b.distanceKm);
    return out.slice(0, limit);
  }

  search(q = '', { category, country, sourceId, limit = 20 } = {}) {
    const needle = norm(q);
    const cat = category ? String(category).toUpperCase() : null;
    const cc = country ? String(country).toUpperCase() : null;
    const out = [];
    for (const c of this.cams) {
      if (cat && c.category !== cat) continue;
      if (cc && c.country !== cc) continue;
      if (sourceId && c.sourceId !== sourceId) continue;
      if (needle && !norm(`${c.id} ${c.name} ${c.country} ${c.operator}`).includes(needle)) continue;
      out.push(c);
      if (out.length >= limit) break;
    }
    return out;
  }

  categories() {
    const o = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
    for (const c of this.cams) o[c.category] = (o[c.category] ?? 0) + 1;
    return o;
  }

  geojson(cams = this.cams) {
    return {
      type: 'FeatureCollection',
      features: cams.map((c) => ({
        type: 'Feature',
        id: c.id,
        properties: { ...c, lat: undefined, lon: undefined },
        geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
      })),
    };
  }

  cones(cams = this.cams, rangeKm = 1) {
    return { type: 'FeatureCollection', features: cams.map((c) => coneGeometry(c, rangeKm)) };
  }
}

/**
 * Opt-in liveness probe for ONE camera image. Only approved URLs are touched;
 * only status/headers are read (HEAD, falling back to a ranged GET) and the
 * body is cancelled — imagery is never stored, proxied or re-hosted.
 */
export async function checkCamHealth(cam, { fetchImpl = fetch, timeoutMs = 8000, now = () => Date.now() } = {}) {
  const url = cam.imageUrl ?? cam.pageUrl;
  const checkedAt = new Date(now()).toISOString();
  if (!isApprovedMediaUrl(url)) return { id: cam.id, ok: false, status: null, error: 'url not approved', checkedAt };
  const probe = async (method) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const headers = { 'User-Agent': 'open-world-cams (health-check)' };
      if (method === 'GET') headers.Range = 'bytes=0-0';
      if (cam.sourceId === 'digitraffic-fi') headers['Digitraffic-User'] = 'open-world-cams';
      const res = await fetchImpl(url, { method, headers, signal: ctl.signal, redirect: 'error' });
      try { await res.body?.cancel?.(); } catch { /* ignore */ }
      return res;
    } finally { clearTimeout(t); }
  };
  try {
    let res = await probe('HEAD');
    if (res.status === 405 || res.status === 501) res = await probe('GET');
    const contentType = res.headers?.get?.('content-type') ?? null;
    const lm = res.headers?.get?.('last-modified');
    const ageSeconds = lm && Number.isFinite(Date.parse(lm)) ? Math.max(0, Math.round((now() - Date.parse(lm)) / 1000)) : null;
    const imageOk = cam.imageUrl ? /^image\//i.test(contentType ?? '') : true;
    return { id: cam.id, ok: res.status >= 200 && res.status < 300 && imageOk, status: res.status, contentType, ageSeconds, checkedAt };
  } catch (e) {
    return { id: cam.id, ok: false, status: null, error: e?.name === 'AbortError' ? 'timeout' : String(e?.message ?? e), checkedAt };
  }
}

export default CamIndex;
