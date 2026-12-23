// Zero-dependency REST server (node:http). Serves the directory only — it never
// proxies or caches camera imagery; clients hotlink the operator's own URL.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { CamIndex, getLiveIndex, loadSources, coneGeometry, checkCamHealth, CATEGORIES } from './index.mjs';

export const VERSION = '1.0.0';

/** Rate-limit key: IPv4 as-is, IPv6 collapsed to its /64. */
export function rateKey(addr = '') {
  let a = String(addr).replace(/^::ffff:/i, '');
  if (!a.includes(':')) return a;
  if (a.includes('::')) {
    const [h, t] = a.split('::');
    const hs = h ? h.split(':') : [], ts = t ? t.split(':') : [];
    a = [...hs, ...Array(Math.max(0, 8 - hs.length - ts.length)).fill('0'), ...ts].join(':');
  }
  return a.split(':').slice(0, 4).map((g) => g.toLowerCase().padStart(4, '0')).join(':') + '::/64';
}

export class RateLimiter {
  constructor({ max = 120, windowMs = 60_000, maxKeys = 10_000, now = Date.now } = {}) {
    this.max = max; this.maxKeys = maxKeys; this.windowMs = windowMs; this.now = now; this.hits = new Map();
  }
  take(addr) {
    const k = rateKey(addr), t = this.now();
    let e = this.hits.get(k);
    if (!e || t - e.start >= this.windowMs) {
      // Re-insert so the map stays ordered by window start; the oldest entries go first.
      this.hits.delete(k);
      e = { start: t, n: 0 };
      this.hits.set(k, e);
      while (this.hits.size > this.maxKeys) this.hits.delete(this.hits.keys().next().value);
    }
    e.n++;
    return { ok: e.n <= this.max, remaining: Math.max(0, this.max - e.n), resetMs: e.start + this.windowMs - t };
  }
}

export function openApi() {
  const q = (name, schema, description) => ({ name, in: 'query', required: false, schema, description });
  const ok = (description) => ({ 200: { description, content: { 'application/json': { schema: { type: 'object' } } } } });
  const camId = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
  return {
    openapi: '3.1.0',
    info: {
      title: 'Open World Cams API', version: VERSION,
      description: 'Directory of officially published public cameras. Records carry operator, license and attribution; imagery is never re-hosted.',
      license: { name: 'MIT', identifier: 'MIT' },
    },
    paths: {
      '/health': { get: { summary: 'Liveness', responses: ok('OK') } },
      '/openapi.json': { get: { summary: 'This document', responses: ok('OpenAPI 3.1 document') } },
      '/v1/sources': { get: { summary: 'Operators, licences and allowed hosts', responses: ok('Sources') } },
      '/v1/cams': {
        get: {
          summary: 'Search cameras',
          parameters: [q('q', { type: 'string' }, 'Substring over id/name/category/country/region/operator/sourceId'), q('category', { type: 'string', enum: CATEGORIES }), q('country', { type: 'string' }), q('source', { type: 'string' }), q('limit', { type: 'integer', minimum: 1, maximum: 500, default: 20 }), q('format', { type: 'string', enum: ['json', 'geojson'] }), q('live', { type: 'string', enum: ['1', 'true'] }, 'Merge live Digitraffic stations (5-minute cache)')],
          responses: ok('Cameras'),
        },
      },
      '/v1/cams/near': {
        get: {
          summary: 'Cameras near a point',
          parameters: [{ ...q('lat', { type: 'number' }), required: true }, { ...q('lon', { type: 'number' }), required: true }, q('radius_km', { type: 'number', default: 50 }), q('category', { type: 'string', enum: CATEGORIES }), q('limit', { type: 'integer', default: 20 }), q('live', { type: 'string', enum: ['1', 'true'] }, 'Merge live Digitraffic stations (5-minute cache)')],
          responses: ok('Cameras with distanceKm'),
        },
      },
      '/v1/cams/{id}': { get: { summary: 'One camera', parameters: [camId, q('live', { type: 'string', enum: ['1', 'true'] })], responses: { ...ok('Camera'), 404: { description: 'Not found' } } } },
      '/v1/cams/{id}/cone': { get: { summary: 'GeoJSON viewing cone', parameters: [camId, q('range_km', { type: 'number', default: 1 }), q('live', { type: 'string', enum: ['1', 'true'] })], responses: ok('GeoJSON Feature<Polygon>') } },
      '/v1/cams/{id}/health': { get: { summary: 'Probe the operator image URL (status only; nothing stored)', parameters: [camId, q('live', { type: 'string', enum: ['1', 'true'] })], responses: ok('Health') } },
    },
  };
}

const num = (v, d) => (v === null || v === '' || v === undefined || !Number.isFinite(Number(v)) ? d : Number(v));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const isLiveParam = (sp) => sp.get('live') === '1' || sp.get('live') === 'true';

/** One probe per camera and TTL, shared by all clients, so the API cannot be used to hammer an operator. */
function cachedHealth(impl, { ttlMs = 30_000, maxKeys = 1000 } = {}) {
  const cache = new Map();
  return (cam) => {
    const hit = cache.get(cam.id);
    if (hit && Date.now() - hit.at < ttlMs) return hit.result;
    const result = Promise.resolve(impl(cam));
    cache.delete(cam.id);
    cache.set(cam.id, { at: Date.now(), result });
    while (cache.size > maxKeys) cache.delete(cache.keys().next().value);
    result.catch(() => { if (cache.get(cam.id)?.result === result) cache.delete(cam.id); });
    return result;
  };
}

export function createServer({ index = new CamIndex(), limiter = new RateLimiter(), healthImpl = checkCamHealth, liveIndexImpl = getLiveIndex } = {}) {
  const sources = loadSources();
  const health = cachedHealth(healthImpl);
  const resolveIndex = async (sp) => (isLiveParam(sp) ? liveIndexImpl({ baseIndex: index }) : index);
  const json = (req, res, status, body, extra = {}) => {
    const payload = JSON.stringify(body);
    const etag = `"${createHash('sha256').update(payload).digest('base64url').slice(0, 27)}"`;
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cache-Control': 'public, max-age=60',
      ETag: etag, ...extra,
    };
    if (status === 200 && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : payload);
  };
  const err = (req, res, status, message) => json(req, res, status, { error: message }, { 'Cache-Control': 'no-store' });

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'If-None-Match', 'Access-Control-Max-Age': '86400' });
        return res.end();
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return err(req, res, 405, 'method not allowed');
      const rl = limiter.take(req.socket.remoteAddress);
      res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
      if (!rl.ok) { res.setHeader('Retry-After', String(Math.ceil(rl.resetMs / 1000))); return err(req, res, 429, 'rate limit exceeded'); }

      let url;
      try { url = new URL(req.url, 'http://localhost'); } catch { return err(req, res, 400, 'bad request'); }
      const p = url.pathname.replace(/\/+$/, '') || '/';
      const sp = url.searchParams;
      const limit = clamp(Math.trunc(num(sp.get('limit'), 20)), 1, 500);

      if (p === '/health') return json(req, res, 200, { status: 'ok', version: VERSION, cams: index.cams.length });
      if (p === '/openapi.json') return json(req, res, 200, openApi());
      if (p === '/v1/sources') return json(req, res, 200, sources);
      if (p === '/v1/cams') {
        const idx = await resolveIndex(sp);
        const hits = idx.search(sp.get('q') ?? '', { category: sp.get('category'), country: sp.get('country'), sourceId: sp.get('source'), limit });
        return json(req, res, 200, sp.get('format') === 'geojson' ? idx.geojson(hits) : { count: hits.length, cams: hits });
      }
      if (p === '/v1/cams/near') {
        const lat = Number(sp.get('lat')), lon = Number(sp.get('lon'));
        if (!sp.get('lat') || !sp.get('lon') || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return err(req, res, 400, 'lat (-90..90) and lon (-180..180) are required');
        const idx = await resolveIndex(sp);
        const cams = idx.near(lat, lon, { radiusKm: clamp(num(sp.get('radius_km'), 50), 0, 20_000), category: sp.get('category'), limit });
        return json(req, res, 200, { count: cams.length, cams });
      }
      const m = p.match(/^\/v1\/cams\/([A-Za-z0-9._-]{1,64})(?:\/(cone|health))?$/);
      if (m) {
        const idx = await resolveIndex(sp);
        const cam = idx.get(m[1]);
        if (!cam) return err(req, res, 404, 'camera not found');
        if (m[2] === 'cone') return json(req, res, 200, coneGeometry(cam, clamp(num(sp.get('range_km'), 1), 0.01, 500)));
        if (m[2] === 'health') return json(req, res, 200, await health(cam), { 'Cache-Control': 'no-store' });
        return json(req, res, 200, cam);
      }
      return err(req, res, 404, 'not found');
    } catch (e) {
      return err(req, res, 500, 'internal error');
    }
  });
  // Slow or stalled clients must not hold sockets (requests here have no body).
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  return server;
}

export function listen({ port = 8787, host = '127.0.0.1', ...opts } = {}) {
  const server = createServer(opts);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
