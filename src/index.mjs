// @shadojus/open-world-cams — directory of officially published public cameras.
// Zero dependencies. Never fetches or re-hosts imagery except an explicit,
// opt-in health probe (HEAD/GET status only; the body is discarded).
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import https from 'node:https';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') {
  try { net.setDefaultAutoSelectFamilyAttemptTimeout(500); } catch { /* ignore */ }
}
import { haversineKm, bearingDeg, coneGeometry, destinationPoint } from './geo.mjs';
import { ALLOWED_CAM_HOSTS, CATEGORIES, MEDIA_TYPES, isApprovedMediaUrl, validateCam } from './policy.mjs';
import * as digitraffic from './sources/digitraffic.mjs';
import * as caltrans from './sources/caltrans.mjs';

export { haversineKm, bearingDeg, coneGeometry, destinationPoint, ALLOWED_CAM_HOSTS, CATEGORIES, MEDIA_TYPES, isApprovedMediaUrl, validateCam, digitraffic, caltrans };

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

export const readJson = (name) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8'));
export const loadSources = () => readJson('SOURCES.json');
export const loadCams = () => readJson('seed.json').cams;

/** Loads the bundled global camera catalog (`data/cameras-world.json.gz`). */
export function loadWorldCams() {
  const gzPath = join(DATA_DIR, 'cameras-world.json.gz');
  if (!existsSync(gzPath)) return loadCams();
  const doc = JSON.parse(gunzipSync(readFileSync(gzPath)).toString('utf8'));
  return (doc.cams ?? []).map(([
    id, sourceId, name, category, country, continent,
    lat, lon, azimuthDeg, fovDeg, mediaType, imageUrl,
    pageUrl, operator, license, attribution, refreshSeconds,
  ]) => ({
    id, sourceId, name, category, country, continent: continent || '',
    lat, lon, azimuthDeg: azimuthDeg ?? null, fovDeg: fovDeg ?? 60,
    mediaType: mediaType || 'official-page', imageUrl: imageUrl || null,
    pageUrl: pageUrl || null, operator: operator || '', license: license || '',
    attribution: attribution || '', refreshSeconds: refreshSeconds ?? null,
  }));
}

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
      if (needle && !norm(`${c.id} ${c.name} ${c.category} ${c.country} ${c.region ?? ''} ${c.operator} ${c.sourceId}`).includes(needle)) continue;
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

let _liveCache = { fetchedAt: 0, cams: null };
let _livePending = null; // concurrent callers share one upstream request

export function clearLiveCache() {
  _liveCache = { fetchedAt: 0, cams: null };
  _livePending = null;
}

/**
 * Return a CamIndex merging `baseIndex` with live Digitraffic stations,
 * cached in memory for `ttlMs` (default 5 minutes).
 */
export async function getLiveIndex({
  baseIndex = new CamIndex(),
  ttlMs = 300_000,
  fetchImpl = fetch,
  timeoutMs = 10000,
  now = () => Date.now(),
} = {}) {
  const ts = now();
  let liveCams = _liveCache.cams;
  if (!liveCams || ts - _liveCache.fetchedAt >= ttlMs) {
    const pending = _livePending ??= digitraffic.fetchLiveCams({ fetchImpl, timeoutMs });
    try {
      liveCams = await pending;
      _liveCache = { fetchedAt: ts, cams: liveCams };
    } finally {
      if (_livePending === pending) _livePending = null;
    }
  }
  const merged = new Map(baseIndex.cams.map((c) => [c.id, c]));
  for (const c of liveCams) {
    if (!merged.has(c.id)) merged.set(c.id, c);
  }
  return new CamIndex([...merged.values()]);
}

const MAX_REDIRECTS = 3;
const MEDIA_CT_RE = /^(image\/|video\/|application\/vnd\.apple\.mpegurl|application\/x-mpegurl)/i;

function probeHttpsIpv4Once(url, method, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      { method, family: 4, headers, timeout: timeoutMs },
      (res) => {
        const hdrMap = new Map(
          Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v ?? '')])
        );
        // Discard body immediately — never store or buffer camera imagery
        res.resume();
        res.destroy();
        resolve({
          status: res.statusCode ?? 500,
          headers: { get: (k) => hdrMap.get(String(k).toLowerCase()) ?? null },
        });
      }
    );
    req.on('timeout', () => {
      const err = new Error('timeout');
      err.name = 'AbortError';
      req.destroy(err);
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Opt-in liveness probe for ONE camera image. Only approved URLs are touched;
 * follows up to 3 HTTPS redirects (every hop host must be in ALLOWED_CAM_HOSTS),
 * probes with HEAD and falls back to ranged GET (bytes=0-1023) on non-2xx or
 * network error. The body is cancelled — imagery is never stored, proxied or re-hosted.
 */
export async function checkCamHealth(cam, { fetchImpl = fetch, timeoutMs = 12000, now = () => Date.now() } = {}) {
  const startUrl = cam.imageUrl ?? cam.pageUrl;
  const checkedAt = new Date(now()).toISOString();
  if (!isApprovedMediaUrl(startUrl)) return { id: cam.id, ok: false, status: null, error: 'url not approved', checkedAt };
  const isDefaultFetch = fetchImpl === globalThis.fetch;

  const singleRequest = async (url, method, headers) => {
    if (!isDefaultFetch) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, { method, headers, signal: ctl.signal, redirect: 'manual' });
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        return res;
      } finally { clearTimeout(t); }
    }
    try {
      return await probeHttpsIpv4Once(url, method, headers, timeoutMs);
    } catch {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, { method, headers, signal: ctl.signal, redirect: 'manual' });
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        return res;
      } finally { clearTimeout(t); }
    }
  };

  const probe = async (method) => {
    let current = startUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isApprovedMediaUrl(current)) {
        return { error: 'redirect not approved', status: null, res: null };
      }
      const headers = { 'User-Agent': 'open-world-cams (health-check)' };
      if (method === 'GET') headers.Range = 'bytes=0-1023';
      if (cam.sourceId === 'digitraffic-fi') headers['Digitraffic-User'] = 'open-world-cams';
      const res = await singleRequest(current, method, headers);
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.('location');
        if (!loc) return { error: 'redirect without location', status: res.status, res: null };
        if (hop === MAX_REDIRECTS) return { error: 'too many redirects', status: res.status, res: null };
        try {
          current = new URL(loc, current).toString();
        } catch {
          return { error: 'invalid redirect url', status: res.status, res: null };
        }
        continue;
      }
      return { error: null, status: res.status, res };
    }
    return { error: 'too many redirects', status: null, res: null };
  };

  let result;
  let lastErr = null;
  try {
    result = await probe('HEAD');
  } catch (e) {
    lastErr = e;
    result = null;
  }

  const headGood = result && !result.error && result.res && result.res.status >= 200 && result.res.status < 300;
  if (!headGood && result?.error !== 'redirect not approved') {
    try {
      result = await probe('GET');
      lastErr = null;
    } catch (e) {
      lastErr = e;
      result = null;
    }
  }

  if (lastErr) {
    return { id: cam.id, ok: false, status: null, error: lastErr?.name === 'AbortError' ? 'timeout' : String(lastErr?.message ?? lastErr), checkedAt };
  }
  if (!result || result.error || !result.res) {
    return { id: cam.id, ok: false, status: result?.status ?? null, error: result?.error ?? 'probe failed', checkedAt };
  }

  const res = result.res;
  const contentType = res.headers?.get?.('content-type') ?? null;
  const lm = res.headers?.get?.('last-modified');
  const ageSeconds = lm && Number.isFinite(Date.parse(lm)) ? Math.max(0, Math.round((now() - Date.parse(lm)) / 1000)) : null;
  const statusOk = res.status === 200 || res.status === 206;
  const imageOk = cam.imageUrl ? MEDIA_CT_RE.test(contentType ?? '') : true;
  return { id: cam.id, ok: statusOk && imageOk, status: res.status, contentType, ageSeconds, checkedAt };
}

export default CamIndex;
