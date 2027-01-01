import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import {
  CamIndex, loadCams, loadWorldCams, loadSources, ALLOWED_CAM_HOSTS, CATEGORIES, isApprovedMediaUrl, validateCam,
  haversineKm, bearingDeg, coneGeometry, checkCamHealth, getLiveIndex, clearLiveCache, digitraffic, caltrans,
} from '../src/index.mjs';
import { createServer, RateLimiter, rateKey } from '../src/server.mjs';
import { fetchJson } from '../src/sources/http.mjs';
import { createHandler, PROTOCOL_VERSION } from '../src/mcp.mjs';
import { run as runCli } from '../src/cli.mjs';
import { buildDb, boxQuery } from '../tools/build-data.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const cams = loadCams();
const index = new CamIndex(cams);
const goodCam = () => ({
  id: 't-1', sourceId: 'digitraffic-fi', name: 'Test', category: 'TRAFFIC', country: 'FI', lat: 60, lon: 24,
  azimuthDeg: 90, fovDeg: 60, mediaType: 'snapshot-jpg', imageUrl: 'https://weathercam.digitraffic.fi/C0150301.jpg',
  pageUrl: 'https://liikennetilanne.fintraffic.fi/', operator: 'Op', license: 'CC BY 4.0', attribution: 'Attr',
});

// ---------- policy ----------
test('isApprovedMediaUrl accepts only https on allow-listed hosts', () => {
  for (const u of ['https://weathercam.digitraffic.fi/C0150301.jpg', 'https://cwwp2.dot.ca.gov/data/d3/cctv/image/x/x.jpg', 'https://www.nps.gov/yell/'])
    assert.equal(isApprovedMediaUrl(u), true, u);
  for (const u of [
    'http://weathercam.digitraffic.fi/a.jpg', 'rtsp://weathercam.digitraffic.fi/a', 'https://127.0.0.1/a.jpg', 'https://[::1]/a.jpg',
    'https://2130706433/a.jpg', 'https://0x7f.1/a.jpg', 'https://user:pw@weathercam.digitraffic.fi/a.jpg', 'https://weathercam.digitraffic.fi:8443/a.jpg',
    'https://weathercam.digitraffic.fi.evil.com/a.jpg', 'https://evilweathercam.digitraffic.fi/a.jpg', 'https://example.com/a.jpg',
    'https://sub.weathercam.digitraffic.fi/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AAAA', 'file:///etc/passwd', '', null, undefined, 42,
    'https://weathercam.digitraffic.fi\\@evil.com/', ' https://weathercam.digitraffic.fi/a.jpg',
  ]) assert.equal(isApprovedMediaUrl(u), false, String(u));
});

test('ALLOWED_CAM_HOSTS equals the union of data/SOURCES.json allowedHosts', () => {
  const union = new Set(loadSources().sources.flatMap((s) => s.allowedHosts));
  assert.deepEqual([...ALLOWED_CAM_HOSTS].sort(), [...union].sort());
  for (const h of ALLOWED_CAM_HOSTS) assert.match(h, /^[a-z0-9.-]+\.[a-z]{2,}$/);
});

test('SOURCES.json policy forbids re-hosting, private streams and raw IPs', () => {
  const { policy, sources } = loadSources();
  assert.equal(policy.httpsOnly, true);
  assert.equal(policy.rehostingProhibited, true);
  assert.equal(policy.privateStreamsProhibited, true);
  assert.equal(policy.rawIpProhibited, true);
  for (const s of sources) for (const f of ['operator', 'license', 'attribution', 'licenseUrl', 'docsUrl']) assert.ok(s[f], `${s.id}.${f}`);
});

test('validateCam enforces mandatory operator/license/attribution and approved URLs', () => {
  assert.deepEqual(validateCam(goodCam()), []);
  for (const f of ['operator', 'license', 'attribution']) assert.ok(validateCam({ ...goodCam(), [f]: '' }).some((e) => e.startsWith(f)));
  assert.ok(validateCam({ ...goodCam(), imageUrl: 'http://weathercam.digitraffic.fi/a.jpg' }).includes('imageUrl not approved'));
  assert.ok(validateCam({ ...goodCam(), pageUrl: 'https://evil.example/' }).includes('pageUrl not approved'));
  assert.ok(validateCam({ ...goodCam(), category: 'PORN' }).includes('category invalid'));
  assert.ok(validateCam({ ...goodCam(), azimuthDeg: 360 }).includes('azimuthDeg invalid'));
  assert.ok(validateCam({ ...goodCam(), lat: 91 }).includes('lat invalid'));
  assert.ok(validateCam({ ...goodCam(), imageUrl: null }).includes('snapshot-jpg requires imageUrl'));
  assert.ok(validateCam(null).length);
});

// ---------- dataset ----------
test('seed dataset: >= 90 valid unique cams across all 7 categories', () => {
  assert.ok(cams.length >= 90, `only ${cams.length}`);
  const ids = new Set();
  for (const c of cams) {
    assert.deepEqual(validateCam(c), [], c.id);
    assert.ok(!ids.has(c.id), `dup ${c.id}`); ids.add(c.id);
  }
  const counts = index.categories();
  // OTHER exists only in the world catalogue: the curated directory always states its subject.
  for (const cat of CATEGORIES.filter((c) => c !== 'OTHER')) assert.ok(counts[cat] > 0, `no cams in ${cat}`);
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'data', 'seed.json'), 'utf8')).count, cams.length);
});

test('seed dataset: every cam belongs to a known source with matching operator and hosts, and no 0-cam phantom sources', () => {
  const src = new Map(loadSources().sources.map((s) => [s.id, s]));
  const countsBySrc = new Map();
  for (const c of cams) {
    const s = src.get(c.sourceId);
    assert.ok(s, `unknown source ${c.sourceId} (${c.id})`);
    assert.equal(c.operator, s.operator, c.id);
    countsBySrc.set(c.sourceId, (countsBySrc.get(c.sourceId) ?? 0) + 1);
    for (const u of [c.pageUrl, c.imageUrl].filter(Boolean)) assert.ok(s.allowedHosts.includes(new URL(u).hostname), `${c.id}: ${u} not in ${s.id} hosts`);
  }
  for (const s of src.values()) {
    assert.ok(s.liveAdapter || (countsBySrc.get(s.id) ?? 0) > 0, `phantom 0-cam source: ${s.id}`);
  }
  const berry = index.get('ct-d01-086');
  assert.ok(berry, 'ct-d01-086 present');
  assert.equal(berry.azimuthDeg, 180, 'ct-d01-086 Looking South must be 180, not 270');
});

test('docs/cams.json mirrors data/seed.json', () => {
  assert.equal(readFileSync(join(ROOT, 'docs', 'cams.json'), 'utf8'), readFileSync(join(ROOT, 'data', 'seed.json'), 'utf8'));
});

test('docs world catalog mirrors data/ and is already normalised', async () => {
  const { gunzipSync } = await import('node:zlib');
  const { normalizeRow } = await import('../tools/normalize-world.mjs');
  const gz = readFileSync(join(ROOT, 'data', 'cameras-world.json.gz'));
  assert.ok(gz.equals(readFileSync(join(ROOT, 'docs', 'cameras-world.json.gz'))));
  const doc = JSON.parse(gunzipSync(gz).toString('utf8'));
  assert.equal(doc.cams.length, doc.count);
  assert.equal(new Set(doc.cams.map((r) => r[0])).size, doc.count);
  for (const row of doc.cams) {
    assert.deepEqual(normalizeRow(row), row);
    assert.ok(!/^(traffic|area|town|parking|street)$/i.test(row[2]), `${row[0]} has a bare tag as name`);
  }
});

test('docs/land.json rings stay in range and never jump across the date line', () => {
  const { rings } = JSON.parse(readFileSync(join(ROOT, 'docs', 'land.json'), 'utf8'));
  assert.ok(rings.length > 200);
  for (const r of rings) {
    assert.equal(r.length % 2, 0);
    for (let i = 0; i < r.length; i += 2) {
      assert.ok(Math.abs(r[i + 1]) <= 90);
      if (i && r[i + 1] > -60) assert.ok(Math.abs(r[i] - r[i - 2]) < 180);
    }
  }
});

test('no repo text file contains credentialed, raw-IP or rtsp URLs', () => {
  const walk = (d) => readdirSync(d).flatMap((n) => {
    if (['.git', 'node_modules'].includes(n)) return [];
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  for (const f of walk(ROOT).filter((p) => /\.(json|mjs|js|py|html|css|md|yml|toml)$/.test(p) && !/[\\/]tests?[\\/]/.test(p))) {
    const t = readFileSync(f, 'utf8');
    assert.ok(!/https?:\/\/[^\s/@"']+:[^\s/@"']+@/.test(t), `${f} has credentialed URL`);
    assert.ok(!/https?:\/\/\d{1,3}(\.\d{1,3}){3}[/:"' ]/.test(t.replace(/http:\/\/127\.0\.0\.1[:/]?\d*/g, '')), `${f} has raw-IP URL`);
  }
});

test('package.json is zero-dependency with MIT license', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, {});
  assert.ok(!pkg.devDependencies || Object.keys(pkg.devDependencies).length === 0);
  assert.equal(pkg.license, 'MIT');
});

test('README has a Takedown / Opt-Out section and a no-rehosting statement', () => {
  const md = readFileSync(join(ROOT, 'README.md'), 'utf8');
  assert.match(md, /^## Takedown \/ Opt-Out/m);
  assert.match(md, /never re-host/i);
});

// ---------- geometry ----------
test('haversine / bearing known values', () => {
  const d = haversineKm(60.1699, 24.9384, 59.437, 24.7536);
  assert.ok(d > 78 && d < 83, String(d));
  assert.equal(haversineKm(10, 10, 10, 10), 0);
  assert.ok(Math.abs(bearingDeg(0, 0, 1, 0)) < 1e-9);
  assert.ok(Math.abs(bearingDeg(0, 0, 0, 1) - 90) < 1e-9);
});

test('coneGeometry: closed wedge ring for directional cams', () => {
  const f = coneGeometry({ id: 'x', lat: 60, lon: 24, azimuthDeg: 0, fovDeg: 60 }, 2, 16);
  const ring = f.geometry.coordinates[0];
  assert.equal(f.geometry.type, 'Polygon');
  assert.equal(ring.length, 1 + 17 + 1);
  assert.deepEqual(ring[0], [24, 60]);
  assert.deepEqual(ring.at(-1), ring[0]);
  for (const [lon, lat] of ring.slice(1, -1)) { assert.ok(lat > 60); assert.ok(Math.abs(haversineKm(60, 24, lat, lon) - 2) < 0.01); }
  assert.ok(ring[1][0] < 24 && ring[17][0] > 24, 'arc sweeps west→east when facing north');
  assert.deepEqual(f.properties, { id: 'x', azimuthDeg: 0, fovDeg: 60, rangeKm: 2 });
});

test('coneGeometry: null azimuth yields a closed 72-segment circle; east cone points east', () => {
  const c = coneGeometry({ id: 'y', lat: 0, lon: 0, azimuthDeg: null }, 1).geometry.coordinates[0];
  assert.equal(c.length, 73);
  assert.deepEqual(c[0], c.at(-1));
  const e = coneGeometry({ id: 'z', lat: 0, lon: 0, azimuthDeg: 90, fovDeg: 30 }, 1).geometry.coordinates[0];
  for (const [lon] of e.slice(1, -1)) assert.ok(lon > 0);
});

// ---------- index ----------
test('CamIndex near / search / get / geojson', () => {
  const hel = index.near(60.17, 24.94, { radiusKm: 100, limit: 50 });
  assert.ok(hel.length > 0);
  for (let i = 1; i < hel.length; i++) assert.ok(hel[i].distanceKm >= hel[i - 1].distanceKm);
  assert.deepEqual(index.near(60.17, 24.94, { radiusKm: 100, category: 'volcano', limit: 5 }), []);
  assert.equal(index.near(0, -150, { radiusKm: 10 }).length, 0);
  assert.equal(index.near(60.17, 24.94, { radiusKm: 100000, limit: 3 }).length, 3);
  const first = cams[0];
  assert.equal(index.get(first.id).id, first.id);
  assert.equal(index.get('nope'), null);
  assert.ok(index.search(first.name.slice(0, 6)).some((c) => c.id === first.id));
  assert.ok(index.search('', { country: 'fi', limit: 500 }).every((c) => c.country === 'FI'));
  const allVolcanoes = index.search('', { category: 'VOLCANO', limit: 500 });
  const qVolcanoes = index.search('volcano', { category: 'VOLCANO', limit: 500 });
  assert.equal(qVolcanoes.length, allVolcanoes.length, 'search volcano --category VOLCANO returns all volcano cams');
  assert.ok(index.search('digitraffic-fi', { limit: 500 }).length > 0, 'search matches sourceId');
  const gj = index.geojson(cams.slice(0, 3));
  assert.equal(gj.type, 'FeatureCollection');
  assert.deepEqual(gj.features[0].geometry.coordinates, [cams[0].lon, cams[0].lat]);
  assert.equal(index.cones(cams.slice(0, 2)).features.length, 2);
});

// ---------- source adapters ----------
test('digitraffic.toCams normalises presets and never invents azimuth', () => {
  const detail = {
    geometry: { coordinates: [23.99616, 60.05374, 0] },
    properties: {
      id: 'C01503', name: 'kt51_Inkoo', collectionInterval: 600, names: { en: 'Road 51 Inkoo' },
      presets: [{ id: 'C0150301', presentationName: 'Inkooseen', inCollection: true }, { id: 'C0150399', inCollection: false }, { id: 'bad', inCollection: true }],
    },
  };
  const out = digitraffic.toCams(detail);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'fi-C0150301');
  assert.equal(out[0].imageUrl, 'https://weathercam.digitraffic.fi/C0150301.jpg');
  assert.equal(out[0].azimuthDeg, null);
  assert.deepEqual(validateCam(out[0]), []);
  assert.throws(() => digitraffic.fetchStation('../etc'), /invalid/);
});

test('caltrans.toCams keeps only in-service approved cams and extracts viewing direction only', () => {
  const row = (over = {}, loc = {}) => ({ cctv: { index: '7', inService: 'true', location: { district: '3', locationName: 'Hwy 5 at Pocket', nearbyPlace: 'Sacramento', latitude: '38.48', longitude: '-121.51', direction: 'North', ...loc }, imageData: { static: { currentImageURL: 'https://cwwp2.dot.ca.gov/data/d3/cctv/image/a/a.jpg', currentImageUpdateFrequency: '2' } }, ...over } });
  const out = caltrans.toCams({
    data: [
      row({}, { locationName: 'SR-299 : Berry Summit - Looking South (C035)', direction: 'West' }),
      row({ inService: 'false' }),
      row({ imageData: { static: { currentImageURL: 'http://evil.example/a.jpg' } } }),
      row({}, { locationName: 'Hwy 5 at Pocket', direction: 'North' }),
      row({}, { locationName: 'SR-20 : At SR-1 - Looking NE', direction: 'East' }),
    ],
  });
  assert.equal(out.length, 3);
  assert.equal(out[0].id, 'ct-d03-007');
  assert.equal(out[0].azimuthDeg, 180);
  assert.equal(out[0].refreshSeconds, 120);
  assert.equal(out[1].azimuthDeg, null);
  assert.equal(out[2].azimuthDeg, 45);
  assert.deepEqual(validateCam(out[0]), []);
  assert.throws(() => caltrans.districtUrl(99), /invalid/);
});

// ---------- health ----------
test('checkCamHealth: probes approved URLs only, follows approved redirects, falls back to ranged GET', async () => {
  const calls = [];
  const mk = (status, headers = {}) => async (url, init) => { calls.push({ url, ...init }); return { status, headers: new Map(Object.entries(headers)), body: { cancel: async () => {} } }; };
  const ok = await checkCamHealth(goodCam(), { fetchImpl: mk(200, { 'content-type': 'image/jpeg', 'last-modified': 'Sat, 28 Nov 2026 09:00:00 GMT' }), now: () => Date.parse('Sat, 28 Nov 2026 09:10:00 GMT') });
  assert.equal(ok.ok, true); assert.equal(ok.ageSeconds, 600); assert.equal(calls[0].method, 'HEAD');
  assert.equal(calls[0].headers['Digitraffic-User'], 'open-world-cams');
  assert.equal((await checkCamHealth(goodCam(), { fetchImpl: mk(200, { 'content-type': 'text/html' }) })).ok, false);
  assert.equal((await checkCamHealth(goodCam(), { fetchImpl: mk(404) })).ok, false);
  const n = calls.length;
  const bad = await checkCamHealth({ ...goodCam(), imageUrl: 'http://10.0.0.1/a.jpg' }, { fetchImpl: mk(200) });
  assert.equal(bad.ok, false); assert.equal(bad.error, 'url not approved'); assert.equal(calls.length, n, 'no request for unapproved URL');
  const boom = await checkCamHealth(goodCam(), { fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(boom.ok, false); assert.equal(boom.error, 'down');
  const g = [];
  const fb = await checkCamHealth(goodCam(), {
    fetchImpl: async (u, i) => {
      g.push({ method: i.method, range: i.headers.Range });
      return i.method === 'HEAD' ? { status: 403, headers: new Map() } : { status: 206, headers: new Map([['content-type', 'image/jpeg']]) };
    },
  });
  assert.equal(fb.ok, true);
  assert.deepEqual(g, [{ method: 'HEAD', range: undefined }, { method: 'GET', range: 'bytes=0-1023' }]);
  // Approved redirect followed
  let hops = 0;
  const redirOk = await checkCamHealth(goodCam(), {
    fetchImpl: async (u) => {
      hops++;
      if (hops === 1) return { status: 302, headers: new Map([['location', 'https://tie.digitraffic.fi/final.jpg']]) };
      return { status: 200, headers: new Map([['content-type', 'image/jpeg']]) };
    },
  });
  assert.equal(redirOk.ok, true); assert.equal(hops, 2);
  // Unapproved redirect rejected
  const redirBad = await checkCamHealth(goodCam(), {
    fetchImpl: async () => ({ status: 302, headers: new Map([['location', 'https://evil.example/steal.jpg']]) }),
  });
  assert.equal(redirBad.ok, false); assert.equal(redirBad.error, 'redirect not approved');
});

test('getLiveIndex merges live Digitraffic stations with 5-minute cache', async () => {
  clearLiveCache();
  let fetches = 0;
  const fakeFetch = async () => {
    fetches++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [24.94, 60.17, 0] },
          properties: { id: 'C99999', name: 'TestLive', presets: [{ id: 'C9999901', inCollection: true }] },
        }],
      }),
    };
  };
  let t = 1_000_000;
  const idx1 = await getLiveIndex({ baseIndex: index, fetchImpl: fakeFetch, now: () => t });
  assert.ok(idx1.get('fi-C9999901'));
  assert.equal(fetches, 1);
  t += 60_000;
  await getLiveIndex({ baseIndex: index, fetchImpl: fakeFetch, now: () => t });
  assert.equal(fetches, 1, 'cached within 5 minutes');
  t += 300_000;
  await getLiveIndex({ baseIndex: index, fetchImpl: fakeFetch, now: () => t });
  assert.equal(fetches, 2, 'refetched after 5 minutes');
  clearLiveCache();
});

// ---------- sqlite ----------
test('SQLite build + R*Tree box query agree with the in-memory index', () => {
  const db = buildDb(':memory:', { cams, sources: loadSources().sources });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cams').get().n, cams.length);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sources').get().n, loadSources().sources.length);
  const boxed = boxQuery(db, 60.17, 24.94, 100).filter((c) => haversineKm(60.17, 24.94, c.lat, c.lon) <= 100).map((c) => c.id).sort();
  assert.deepEqual(boxed, index.near(60.17, 24.94, { radiusKm: 100, limit: 1000 }).map((c) => c.id).sort());
  assert.ok(boxed.length > 0);
  db.close();
});

// ---------- HTTP ----------
async function withServer(opts, fn) {
  const srv = createServer(opts);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try { await fn(base); } finally { await new Promise((r) => srv.close(r)); }
}

test('HTTP: health, OpenAPI 3.1.0, CORS, near, cams, cone, 404/400/405', async () => {
  await withServer({ healthImpl: async (c) => ({ id: c.id, ok: true, status: 200 }) }, async (base) => {
    const j = async (p, init) => { const r = await fetch(base + p, init); return [r, await r.json().catch(() => null)]; };
    let [r, b] = await j('/health');
    assert.equal(r.status, 200); assert.equal(b.status, 'ok'); assert.equal(r.headers.get('access-control-allow-origin'), '*');
    [r, b] = await j('/openapi.json');
    assert.equal(b.openapi, '3.1.0'); assert.ok(b.paths['/v1/cams/near']);
    [r, b] = await j('/v1/sources'); assert.ok(b.sources.length >= 7);
    [r, b] = await j('/v1/cams/near?lat=60.17&lon=24.94&radius_km=100&limit=5');
    assert.ok(b.count > 0 && b.count <= 5); assert.ok(b.cams[0].distanceKm >= 0);
    [r, b] = await j('/v1/cams?category=volcano&limit=3'); assert.ok(b.cams.every((c) => c.category === 'VOLCANO'));
    [r, b] = await j('/v1/cams?format=geojson&limit=2'); assert.equal(b.type, 'FeatureCollection');
    const id = cams[0].id;
    [r, b] = await j(`/v1/cams/${id}`); assert.equal(b.id, id); assert.ok(b.operator && b.license && b.attribution);
    [r, b] = await j(`/v1/cams/${id}/cone?range_km=3`); assert.equal(b.properties.rangeKm, 3);
    [r, b] = await j(`/v1/cams/${id}/health`); assert.equal(b.ok, true);
    [r, b] = await j('/v1/cams/does-not-exist'); assert.equal(r.status, 404);
    [r, b] = await j('/v1/cams/near?lat=abc&lon=1'); assert.equal(r.status, 400);
    [r, b] = await j('/v1/cams/near?lat=95&lon=1'); assert.equal(r.status, 400);
    [r, b] = await j('/nope'); assert.equal(r.status, 404);
    [r] = await j('/health', { method: 'POST' }); assert.equal(r.status, 405);
    r = await fetch(base + '/health', { method: 'OPTIONS' }); assert.equal(r.status, 204);
  });
});

test('HTTP: SHA-256 ETag returns 304 on If-None-Match', async () => {
  await withServer({}, async (base) => {
    const r1 = await fetch(`${base}/v1/sources`);
    const etag = r1.headers.get('etag'); await r1.arrayBuffer();
    assert.match(etag, /^"[A-Za-z0-9_-]{27}"$/);
    const r2 = await fetch(`${base}/v1/sources`, { headers: { 'If-None-Match': etag } });
    assert.equal(r2.status, 304);
    const r3 = await fetch(`${base}/v1/sources`, { headers: { 'If-None-Match': '"other"' } });
    assert.equal(r3.status, 200); await r3.arrayBuffer();
  });
});

test('RateLimiter + IPv6 /64 keys', async () => {
  assert.equal(rateKey('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(rateKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), rateKey('2001:DB8:1:2::1'));
  assert.notEqual(rateKey('2001:db8:1:2::1'), rateKey('2001:db8:1:3::1'));
  assert.equal(rateKey('2001:db8:1:2::1'), '2001:0db8:0001:0002::/64');
  let t = 0; const rl = new RateLimiter({ max: 2, windowMs: 1000, now: () => t });
  assert.equal(rl.take('1.1.1.1').ok, true); assert.equal(rl.take('1.1.1.1').ok, true); assert.equal(rl.take('1.1.1.1').ok, false);
  assert.equal(rl.take('2.2.2.2').ok, true); t = 1000; assert.equal(rl.take('1.1.1.1').ok, true);
  await withServer({ limiter: new RateLimiter({ max: 1 }) }, async (base) => {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    const r = await fetch(`${base}/health`); assert.equal(r.status, 429); assert.ok(r.headers.get('retry-after'));
  });
});

test('HTTP: ?live=1 uses liveIndexImpl; /health and /openapi.json never trigger live fetches', async () => {
  let liveCalls = 0;
  const liveCam = { ...goodCam(), id: 'fi-C8888801', name: 'Live Only Cam' };
  const liveIndexImpl = async ({ baseIndex }) => { liveCalls++; return new CamIndex([...baseIndex.cams, liveCam]); };
  await withServer({ liveIndexImpl }, async (base) => {
    assert.equal((await fetch(`${base}/health?live=1`)).status, 200);
    assert.equal((await fetch(`${base}/openapi.json?live=1`)).status, 200);
    assert.equal(liveCalls, 0);
    const r = await fetch(`${base}/v1/cams/fi-C8888801?live=1`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).id, 'fi-C8888801');
    assert.equal(liveCalls, 1);
  });
});

// ---------- CLI ----------
async function cli(args, extra = {}) {
  const out = [], err = [];
  const code = await runCli(args, { out: (s) => out.push(s), errOut: (s) => err.push(s), index, ...extra });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('CLI: near (space & comma) / cam / search / cone / sources / errors / --json / --live', async () => {
  let r = await cli(['near', '60.17', '24.94', '--radius', '100', '--limit', '3', '--json']);
  assert.equal(r.code, 0); const arr = JSON.parse(r.out); assert.ok(arr.length > 0 && arr.length <= 3); assert.ok('distanceKm' in arr[0]);
  r = await cli(['--json', 'near', '60.17,24.94', '--radius', '100', '--limit', '3']);
  assert.equal(r.code, 0); assert.equal(JSON.parse(r.out).length, arr.length);
  const liveCam = { ...goodCam(), id: 'fi-C7777701', name: 'Live CLI Cam' };
  r = await cli(['--live', '--json', 'cam', 'fi-C7777701'], { liveIndexImpl: async ({ baseIndex }) => new CamIndex([...baseIndex.cams, liveCam]) });
  assert.equal(r.code, 0); assert.equal(JSON.parse(r.out).id, 'fi-C7777701');
  r = await cli(['near', '60.17', '24.94', '--radius', '100']);
  assert.match(r.out, /km\]/);
  r = await cli(['cam', cams[0].id]); assert.equal(r.code, 0); assert.match(r.out, /attribution:/);
  r = await cli(['cam', 'nope']); assert.equal(r.code, 1);
  r = await cli(['search', cams[0].name.slice(0, 5), '--json']); assert.ok(JSON.parse(r.out).length >= 1);
  r = await cli(['cone', cams[0].id, '--range', '2']); assert.equal(JSON.parse(r.out).geometry.type, 'Polygon');
  r = await cli(['sources']); assert.match(r.out, /digitraffic-fi/);
  r = await cli(['near', 'x', 'y']); assert.equal(r.code, 2);
  r = await cli(['near', '95', '10']); assert.equal(r.code, 2);
  r = await cli(['bogus']); assert.equal(r.code, 2);
  r = await cli([]); assert.equal(r.code, 1); assert.match(r.out, /Usage/);
  r = await cli(['--help']); assert.equal(r.code, 0);
});

test('CLI process: real `node src/cli.mjs near` prints JSON', async () => {
  const out = await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [join(ROOT, 'src', 'cli.mjs'), 'near', '60.17', '24.94', '--radius', '100', '--json']);
    let s = ''; p.stdout.on('data', (d) => (s += d)); p.on('error', reject); p.on('close', (c) => (c === 0 ? resolve(s) : reject(new Error(`exit ${c}`))));
  });
  assert.ok(Array.isArray(JSON.parse(out)));
});

// ---------- MCP ----------
test('MCP handler: initialize, tools/list, tools/call, live, errors', async () => {
  const liveCam = { ...goodCam(), id: 'fi-C6666601', name: 'Live MCP Cam' };
  const h = createHandler({
    index,
    healthImpl: async (c) => ({ id: c.id, ok: true }),
    liveIndexImpl: async ({ baseIndex }) => new CamIndex([...baseIndex.cams, liveCam]),
  });
  const call = (method, params, id = 1) => h({ jsonrpc: '2.0', id, method, params });
  let r = await call('initialize', {});
  assert.equal(r.result.protocolVersion, PROTOCOL_VERSION); assert.equal(PROTOCOL_VERSION, '2024-11-05'); assert.ok(r.result.capabilities.tools);
  assert.equal(await h({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  r = await call('tools/list'); assert.ok(r.result.tools.map((t) => t.name).includes('cams_near'));
  r = await call('tools/call', { name: 'cams_near', arguments: { lat: 60.17, lon: 24.94, radius_km: 100, limit: 2 } });
  assert.ok(JSON.parse(r.result.content[0].text).length > 0);
  r = await call('tools/call', { name: 'cam_get', arguments: { id: 'fi-C6666601', live: true } });
  assert.equal(JSON.parse(r.result.content[0].text).id, 'fi-C6666601');
  r = await call('tools/call', { name: 'cams_near', arguments: { lat: 'x', lon: 1 } }); assert.equal(r.result.isError, true);
  r = await call('tools/call', { name: 'cam_get', arguments: { id: cams[0].id } }); assert.equal(JSON.parse(r.result.content[0].text).id, cams[0].id);
  r = await call('tools/call', { name: 'cam_cone', arguments: { id: cams[0].id } }); assert.equal(JSON.parse(r.result.content[0].text).type, 'Feature');
  r = await call('tools/call', { name: 'cam_health', arguments: { id: cams[0].id } }); assert.equal(JSON.parse(r.result.content[0].text).ok, true);
  r = await call('tools/call', { name: 'cam_get', arguments: { id: 'nope' } }); assert.equal(r.result.isError, true);
  r = await call('tools/call', { name: 'nope' }); assert.equal(r.error.code, -32602);
  r = await call('bogus'); assert.equal(r.error.code, -32601);
  r = await h({ nope: 1 }); assert.equal(r.error.code, -32600);
});

test('MCP stdio: spawned `--mcp` server speaks JSON-RPC 2.0', async () => {
  const p = spawn(process.execPath, [join(ROOT, 'src', 'cli.mjs'), '--mcp']);
  const lines = []; let buf = '';
  const waiters = [];
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } waiters.splice(0).forEach((w) => w()); });
  const next = async (n) => { const t = Date.now(); while (lines.length < n) { if (Date.now() - t > 10000) throw new Error('timeout'); await new Promise((r) => { waiters.push(r); setTimeout(r, 100); }); } return lines[n - 1]; };
  try {
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
    assert.equal((await next(1)).result.serverInfo.name, 'open-world-cams');
    p.stdin.write('not json\n');
    assert.equal((await next(2)).error.code, -32700);
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'cams_search', arguments: { q: 'a', limit: 1 } } }) + '\n');
    assert.equal(JSON.parse((await next(3)).result.content[0].text).length, 1);
  } finally { p.kill(); }
});

test('python bundled data mirrors data/seed.json and SOURCES.json', () => {
  const py = (n) => readFileSync(join(ROOT, 'python', 'shadojus_world_cams', 'data', n), 'utf8');
  assert.equal(py('cams.json'), readFileSync(join(ROOT, 'data', 'seed.json'), 'utf8'));
  assert.equal(py('SOURCES.json'), readFileSync(join(ROOT, 'data', 'SOURCES.json'), 'utf8'));
});


// ---------- untrusted input ----------
const jsonStream = (text, status = 200, headers = {}) => new Response(status < 300 ? text : null, { status, headers });

test('live adapters: redirects stay on the allow-list and bodies are capped', async () => {
  const seen = [];
  const redirect = (to) => async (u) => { seen.push(u); return u === to ? jsonStream('{"ok":1}') : jsonStream('', 302, { location: to }); };
  await assert.rejects(digitraffic.fetchStation('C01503', { fetchImpl: redirect('http://127.0.0.1/x') }), /not approved/);
  await assert.rejects(caltrans.fetchDistrict(3, { fetchImpl: redirect('https://evil.example/x') }), /not approved/);
  assert.equal(seen.length, 2, 'the redirect target is never requested');
  assert.deepEqual(await digitraffic.fetchStation('C01503', { fetchImpl: redirect('https://tie.digitraffic.fi/moved') }), { ok: 1 });
  await assert.rejects(fetchJson('https://tie.digitraffic.fi/x', { fetchImpl: async () => jsonStream(`"${'a'.repeat(200)}"`), maxBytes: 100 }), /too large/);
});

test('live adapters: control and bidi characters never reach a camera name', () => {
  const [cam] = digitraffic.toCams({
    geometry: { coordinates: [24, 60] },
    properties: { id: 'C01503', name: 'x', names: { en: 'A\u001b[31mB' }, presets: [{ id: 'C0150301', presentationName: 'C\u202eD\n' }] },
  });
  assert.equal(cam.name, 'A [31mB → C D');
});

test('getLiveIndex: concurrent callers share one upstream request', async () => {
  clearLiveCache();
  let fetches = 0;
  const fetchImpl = async () => { fetches++; await new Promise((r) => setTimeout(r, 20)); return jsonStream('{"type":"FeatureCollection","features":[]}'); };
  await Promise.all([1, 2, 3].map(() => getLiveIndex({ baseIndex: index, fetchImpl })));
  assert.equal(fetches, 1);
  clearLiveCache();
});

test('RateLimiter memory is bounded', () => {
  const rl = new RateLimiter({ max: 1, maxKeys: 3, now: () => 0 });
  for (let i = 0; i < 50; i++) rl.take(`10.0.0.${i}`);
  assert.equal(rl.hits.size, 3);
  assert.equal(rl.take('10.0.0.49').ok, false, 'recent clients stay limited');
});

test('HTTP: repeated health requests probe the operator once', async () => {
  let probes = 0;
  await withServer({ healthImpl: async (c) => { probes++; return { id: c.id, ok: true }; } }, async (base) => {
    for (let i = 0; i < 3; i++) assert.equal((await fetch(`${base}/v1/cams/${cams[0].id}/health`)).status, 200);
  });
  assert.equal(probes, 1);
});

test('MCP: out-of-range limits are clamped', async () => {
  const h = createHandler({ index });
  const count = async (limit) => JSON.parse((await h({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cams_near', arguments: { lat: 0, lon: 0, radius_km: 30000, limit } } })).result.content[0].text).length;
  assert.equal(await count(-1), 0);
  assert.equal(await count(5), 5);
  assert.equal(await count(undefined), 10);
  assert.ok(await count(1e9) <= 100);
});

test('world catalogue: https links only, no credentials, ports, IP hosts or control characters', () => {
  const world = loadWorldCams();
  assert.ok(world.length > 8000);
  for (const c of world) {
    assert.ok(!/[\u0000-\u001f\u007f-\u009f<>]/.test(`${c.id}${c.name}${c.operator}`), c.id);
    for (const link of [c.pageUrl, c.imageUrl].filter(Boolean)) {
      const u = new URL(link);
      assert.ok(u.protocol === 'https:' && !u.username && !u.password && !u.port, c.id);
      assert.ok(!u.hostname.startsWith('[') && !/^[\d.]+$/.test(u.hostname) && !/(^|\.)(localhost|local|internal|lan)$/.test(u.hostname), c.id);
    }
  }
});

test('docs install from this repository', () => {
  for (const f of ['README.md', 'python/README.md', 'docs/explorer.js']) {
    const t = readFileSync(join(ROOT, f), 'utf8');
    assert.ok(!/npx (-y )?@shadojus|"@shadojus\/|pip install shadojus/.test(t), f);
  }
});

test('README states how many world cameras have a known bearing', () => {
  const world = loadWorldCams();
  const known = world.filter((c) => typeof c.azimuthDeg === 'number').length;
  const n = (v) => v.toLocaleString('en-US');
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes(`lists ${n(world.length)} cameras`) && readme.includes(`${n(known)} of them have a known view bearing`));
});

test('explorer: external links are plain https to public hosts, images stay on the allow-list', () => {
  const src = readFileSync(join(ROOT, 'docs', 'explorer.js'), 'utf8');
  const body = src.match(/export function isSafeExternalUrl\(u\) (\{[\s\S]*?\n\})/)[1];
  const safe = new Function('u', body.slice(1, -1));
  for (const u of ['javascript:alert(1)', 'http://a.example/', 'https://u:p@a.example/', 'https://a.example:8443/', 'https://127.0.0.1/', 'https://2130706433/', 'https://[::1]/', 'https://localhost/', 'https://cam.local/', 'https://a.example\\@b.example/', null]) assert.equal(safe(u), false, String(u));
  assert.equal(safe('https://www.example.org/webcam?x=1'), true);
  for (const c of loadWorldCams()) if (c.pageUrl) assert.ok(safe(c.pageUrl), c.id);
  const feeds = new Function(`return ${src.match(/const IMAGE_FEEDS = (\[[\s\S]*?\n\]);/)[1]}`)();
  const embeds = (u) => isApprovedMediaUrl(u) || (!u.includes('..') && feeds.some((re) => re.test(u)));
  for (const u of ['https://s3-eu-west-1.amazonaws.com/other-bucket/a.jpg', 'https://s3-eu-west-1.amazonaws.com.evil.example/jamcams.tfl.gov.uk/a.jpg', 'https://www.hko.gov.hk/wxinfo/../x.jpg', 'http://www.hko.gov.hk/wxinfo/a.jpg']) assert.equal(embeds(u), false, u);
  const sources = new Set(loadWorldCams().filter((c) => c.imageUrl && embeds(c.imageUrl)).map((c) => c.sourceId));
  assert.ok(!sources.has('osm-webcams'), 'images behind OpenStreetMap entries are never embedded');
  assert.ok(sources.has('tfl-jamcams') && sources.has('hko-weather-cams'));
  // Every image address goes through the check before it reaches an <img>.
  assert.match(src, /const hasImage = \(c\) => isSg\(c\) \|\| isEmbeddableImageUrl\(c\.imageUrl\);/);
  assert.equal((src.match(/img\.src = /g) || []).length, 3);
  assert.match(src, /if \(!isEmbeddableImageUrl\(u\)\) throw/);
});

test('world catalogue: COAST means close to the sea', async () => {
  const { coastDistanceKm } = await import('../tools/normalize-world.mjs');
  assert.ok(coastDistanceKm(45.88, 6.74) > 100, 'a land border is not a coast');
  assert.ok(coastDistanceKm(-37.66, 176.17) < 6);
  const osm = loadWorldCams().filter((c) => c.sourceId === 'osm-webcams');
  assert.ok(osm.filter((c) => c.category === 'COAST').length < 200);
  assert.ok(osm.some((c) => c.category === 'OTHER'));
});

test('docs/places.json: valid coordinates, biggest places first, licence named', () => {
  const j = JSON.parse(readFileSync(join(ROOT, 'docs', 'places.json'), 'utf8'));
  assert.match(j.source, /GeoNames.*CC BY 4\.0/);
  assert.ok(j.places.length > 3000);
  for (const [name, lat, lon] of j.places) assert.ok(name && Math.abs(lat) <= 90 && Math.abs(lon) <= 180, name);
  assert.match(readFileSync(join(ROOT, 'docs', 'index.html'), 'utf8'), /GeoNames \(CC BY 4\.0\)/);
});

test('HTTP: a request target that is no valid URL is a client error, not a server error', () => withServer({}, async (base) => {
  const { request } = await import('node:http');
  const { port } = new URL(base);
  for (const path of ['//', 'http://[::1']) {
    const status = await new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port, path }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
    });
    assert.equal(status, 400, path);
  }
}));

test('live adapters skip null or malformed upstream entries instead of crashing', () => {
  const cal = caltrans.toCams({
    data: [
      null,
      { cctv: { index: '1', inService: 'true', location: { district: '4', latitude: '37.77', longitude: '-122.42', locationName: 'Valid Cam' }, imageData: { static: { currentImageURL: 'https://cwwp2.dot.ca.gov/data/d4/cctv/image/test.jpg' } } } },
    ],
  });
  assert.equal(cal.length, 1);
  assert.equal(cal[0].id, 'ct-d04-001');

  const dig = digitraffic.toCams({
    type: 'FeatureCollection',
    features: [
      null,
      { type: 'Feature', geometry: { type: 'Point', coordinates: [24.94, 60.17] }, properties: { id: 'C01501', name: 'Test', presets: [null, { id: 'C0150101', presentationName: 'North' }] } },
    ],
  });
  assert.equal(dig.length, 1);
  assert.equal(dig[0].id, 'fi-C0150101');
});
