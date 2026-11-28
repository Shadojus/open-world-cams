#!/usr/bin/env node
// Regenerates data/seed.json (and docs/cams.json) from:
//   * Digitraffic + Caltrans live adapters   (only with --live)
//   * data/curated.json (hand-verified official cams for the other operators)
// Without --live, existing Digitraffic/Caltrans records in seed.json are kept.
// Every record must pass validateCam() or the build fails.
import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { validateCam } from '../src/policy.mjs';
import * as digitraffic from '../src/sources/digitraffic.mjs';
import * as caltrans from '../src/sources/caltrans.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEED = join(ROOT, 'data', 'seed.json');
const CURATED = join(ROOT, 'data', 'curated.json');
const refresh = process.argv.includes('--refresh');
const live = refresh || process.argv.includes('--live'); // --live only fetches what is missing; --refresh refetches all

// Hand-picked, geographically spread Digitraffic stations (Finland, incl. Arctic Lapland).
const FI_STATIONS = [
  'C14533', 'C14516', 'C14535', 'C14504', 'C14575', 'C14544', 'C14526', 'C12509', 'C14580', 'C14572',
  'C01507', 'C03524', 'C03555', 'C02590', 'C02526', 'C10502', 'C10512', 'C12503', 'C01503', 'C01513',
  'C03518', 'C03507', 'C07501', 'C08520', 'C04501', 'C09514', 'C12506', 'C12519', 'C06505', 'C03505', 'C01536',
];

const pool = async (items, n, fn) => {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]).catch((e) => { console.warn('skip', items[k], String(e.message ?? e)); return null; }); }
  }));
  return out;
};

async function retry(fn, n = 3) {
  for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= n - 1) throw e; } }
}

async function liveDigitraffic(have) {
  const want = FI_STATIONS.filter((id) => refresh || !have.has(id));
  const docs = await pool(want, 3, (id) => retry(() => digitraffic.fetchStation(id, { timeoutMs: 60000 })));
  return docs.filter(Boolean).flatMap((d) => digitraffic.toCams(d).slice(0, 1));
}

async function liveCaltrans(haveDistricts, perDistrict = 3) {
  const out = [];
  for (const n of caltrans.DISTRICTS) {
    if (!refresh && haveDistricts.has(n)) continue;
    let cams;
    try { cams = caltrans.toCams(await retry(() => caltrans.fetchDistrict(n, { timeoutMs: 120000 }), 2)); } catch (e) { console.warn('district', n, e.message); continue; }
    cams = cams.filter((c) => !/test|\bpt\b/i.test(c.name));
    const pick = [];
    for (const cat of ['MOUNTAIN', 'COAST']) {
      const preferred = cams.filter((c) => c.category === cat && c.azimuthDeg !== null);
      pick.push(...(preferred.length ? preferred : cams.filter((c) => c.category === cat)).slice(0, 1));
    }
    const restPreferred = cams.filter((c) => !pick.includes(c) && c.azimuthDeg !== null);
    const rest = restPreferred.length >= perDistrict - pick.length ? restPreferred : cams.filter((c) => !pick.includes(c));
    const step = Math.max(1, Math.floor(rest.length / perDistrict));
    for (let i = 0; pick.length < perDistrict && i < rest.length; i += step) pick.push(rest[i]);
    out.push(...pick.slice(0, perDistrict));
  }
  return out;
}

const existing = existsSync(SEED) ? JSON.parse(readFileSync(SEED, 'utf8')).cams : [];
const keep = (src) => existing.filter((c) => c.sourceId === src);
const merge = (old, fresh, replaceAll) => [...(replaceAll ? [] : old.filter((o) => !fresh.some((f) => f.id === o.id))), ...fresh];
const haveStations = new Set(keep('digitraffic-fi').map((c) => c.id.slice(3, 9)));
const haveDistricts = new Set(keep('caltrans-cctv').map((c) => Number(c.id.slice(4, 6))));
const fi = live ? merge(keep('digitraffic-fi'), await liveDigitraffic(haveStations), refresh) : keep('digitraffic-fi');
const ct = (live ? merge(keep('caltrans-cctv'), await liveCaltrans(haveDistricts), refresh) : keep('caltrans-cctv'))
  .map((c) => ({ ...c, azimuthDeg: caltrans.extractViewingAzimuth(c.name) }));
const curated = existsSync(CURATED) ? JSON.parse(readFileSync(CURATED, 'utf8')).cams : [];

const FIELDS = ['id', 'sourceId', 'name', 'category', 'country', 'lat', 'lon', 'azimuthDeg', 'fovDeg', 'mediaType', 'imageUrl', 'pageUrl', 'operator', 'license', 'attribution', 'refreshSeconds', 'verifiedAt', 'notes'];
const clean = (c) => {
  const o = {};
  for (const f of FIELDS) if (c[f] !== undefined) o[f] = c[f];
  o.imageUrl ??= null; o.azimuthDeg ??= null; o.fovDeg ??= 60; o.refreshSeconds ??= null;
  o.verifiedAt ??= new Date().toISOString().slice(0, 10);
  return o;
};

const seen = new Set(); const cams = []; let bad = 0;
for (const raw of [...fi, ...ct, ...curated]) {
  const c = clean(raw);
  const errs = validateCam(c);
  if (seen.has(c.id)) errs.push('duplicate id');
  if (errs.length) { bad++; console.error(`REJECT ${c.id}: ${errs.join(', ')}`); continue; }
  seen.add(c.id); cams.push(c);
}
if (bad) { console.error(`${bad} invalid record(s) rejected`); }
cams.sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.id.localeCompare(b.id));

const doc = { schemaVersion: '1.0.0', generatedAt: new Date().toISOString(), count: cams.length, cams };
writeFileSync(SEED, JSON.stringify(doc, null, 1) + '\n');
mkdirSync(join(ROOT, 'docs'), { recursive: true });
copyFileSync(SEED, join(ROOT, 'docs', 'cams.json'));
const pyData = join(ROOT, 'python', 'shadojus_world_cams', 'data');
mkdirSync(pyData, { recursive: true });
copyFileSync(SEED, join(pyData, 'cams.json'));
copyFileSync(join(ROOT, 'data', 'SOURCES.json'), join(pyData, 'SOURCES.json'));
console.log(`wrote ${cams.length} cams (${fi.length} FI, ${ct.length} CT, ${curated.length} curated)`);
process.exitCode = bad ? 1 : 0;
