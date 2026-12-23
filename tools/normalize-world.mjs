#!/usr/bin/env node
// Cleans data/cameras-world.json.gz in place and mirrors it to docs/. Idempotent, offline.
//   * OSM rows whose "name" is only a tag value (traffic, area, town …) get a readable name
//   * OSM rows that are clearly road cameras move from the default category COAST to TRAFFIC
//   * OSM rows left in the default category COAST although they stand far from the sea move to
//     MOUNTAIN (ski resort or summit in the name) or OTHER (subject unknown)
//   * images the operator stopped updating years ago are no longer offered as snapshots
//   * border cameras with the wrong country get the country they stand in
//     (checked against Natural Earth 1:50m borders plus the operator / place name)
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [ID, SOURCE, NAME, CATEGORY, COUNTRY, LAT, LON, MEDIA, IMAGE, PAGE, OPERATOR] = [0, 1, 2, 3, 4, 6, 7, 10, 11, 12, 13];
const COAST_KM = 6; // docs/land.json is a simplified coastline, so leave some slack

// Last-Modified of both files: March and June 2020 (checked December 2026).
const FROZEN_IMAGES = new Set(['eso-chajnantor-alma-panorama', 'eso-paranal-allsky']);
const SEA_WORDS = /\b(beach|coast|coastguard|harbou?r|marina|praia|playa|spiaggia|plage|bay|surf|seafront|yacht)\b/i;
const MOUNTAIN_WORDS = /\b(ski|snow|piste|glacier|gletscher|refuge|rifugio|mont|monte|mount|mt|peak|cumbre|col|passo|summit|t[ée]l[ée]mix|semnoz|volcano)\b|perisher|bielmonte|whakapapa|monterosa|parquemet|alpin|lesorres|snowland/i;

const RINGS = JSON.parse(readFileSync(join(ROOT, 'docs', 'land.json'), 'utf8')).rings;
const inRing = (r, lat, lon) => {
  let hit = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if ((r[j + 1] > lat) !== (r[i + 1] > lat) && lon < ((r[i] - r[j]) * (lat - r[j + 1])) / (r[i + 1] - r[j + 1]) + r[j]) hit = !hit;
  }
  return hit;
};
const onLand = (lat, lon) => RINGS.some((r) => inRing(r, lat, lon));
// The rings are countries, each simplified on its own. A segment with land about 15 km away on
// both sides is a border between two of them, not a coast.
let segments = null;
const coastSegments = () => (segments ??= RINGS.flatMap((r) => {
  const out = [];
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const [x1, y1, x2, y2] = [r[j], r[j + 1], r[i], r[i + 1]];
    if (Math.abs(x1) === 180 && x1 === x2) continue; // cut along the date line
    const k = Math.max(0.1, Math.cos((y1 + y2) / 2 * Math.PI / 180)), dx = (x2 - x1) * k, dy = y2 - y1, len = Math.hypot(dx, dy);
    if (!len) continue;
    const ox = (-dy / len) * 0.14 / k, oy = (dx / len) * 0.14, mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    if (!(onLand(my + oy, mx + ox) && onLand(my - oy, mx - ox))) out.push([x1, y1, x2, y2]);
  }
  return out;
}));

/** Kilometres to the nearest coastline of docs/land.json; 0 for places outside every land polygon. */
export function coastDistanceKm(lat, lon) {
  if (!onLand(lat, lon)) return 0;
  const kx = Math.cos(lat * Math.PI / 180) * 111.32, ky = 110.57;
  let best = Infinity;
  for (const [x1, y1, x2, y2] of coastSegments()) {
    const ax = (x1 - lon) * kx, ay = (y1 - lat) * ky, dx = (x2 - x1) * kx, dy = (y2 - y1) * ky;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

const ROAD_NAMES = new Set(['traffic', 'parking', 'street', 'crossing', 'watter,traffic', 'public_transport_platform']);
const TAG_NAMES = new Set([...ROAD_NAMES, 'area', 'town', 'public', 'outdoor', 'harbour', 'entrance', 'building',
  'skifield', 'sea', 'marina', 'park', 'church', 'nesting_site', 'playground']);
const ROAD_OPERATORS = new Set(['trafficnz.info', 'ristmikud.tallinn.ee', 'm.hak.hr', 'www.hak.hr', 'www.traffictt.com',
  'www.vegvesen.no', 'www.inforoutes06.fr', 'www.drsc.si', 'DIR Centre-Est']);

const COUNTRY_FIX = {
  DE: ['n6308543592', 'n6308545555'],
  SI: ['n1626123282', 'n13909249260'],
  HR: ['n5399468678', 'n12461053515'],
  CH: ['n10009137538'],
  NO: ['n12916591530', 'n12916686110', 'n12916759304', 'n13095117726'],
  FR: ['n6410382676', 'n6410382680', 'n6410383596', 'n6410383599', 'n6410397178', 'n6410901264', 'n6410901612',
    'n6410901654', 'n6410901676', 'n7061617898', 'n7825397273', 'n9970902672', 'n10707383136', 'n10707383137',
    'n11482667236', 'n11482667237', 'n11482667238', 'n11482667243', 'n11482667247', 'n11482667248', 'n11519584118',
    'n11519584119', 'n11519584120', 'n11519584121', 'n11519584122', 'n11519584123', 'n12000428223', 'n12540080783',
    'n13280056983', 'n13618107357', 'n13650418167', 'n13650489485', 'n13650509811'],
};
const countryById = new Map(Object.entries(COUNTRY_FIX).flatMap(([cc, ids]) => ids.map((n) => [`osm-${n}`, cc])));

export function normalizeRow(row) {
  const r = [...row];
  if (FROZEN_IMAGES.has(r[ID])) { r[MEDIA] = 'official-page'; r[IMAGE] = ''; }
  if (r[SOURCE] !== 'osm-webcams') return r;
  const raw = String(r[NAME]).trim().toLowerCase();
  if (ROAD_NAMES.has(raw) || ROAD_OPERATORS.has(r[OPERATOR])) r[CATEGORY] = 'TRAFFIC';
  if (TAG_NAMES.has(raw)) r[NAME] = `${ROAD_NAMES.has(raw) ? 'Road webcam' : 'Public Webcam'} (${r[OPERATOR] || 'OpenStreetMap'})`;
  if (r[CATEGORY] === 'COAST') {
    const words = `${r[NAME]} ${r[OPERATOR]} ${r[PAGE]}`;
    if (!SEA_WORDS.test(r[NAME]) && coastDistanceKm(r[LAT], r[LON]) > COAST_KM) r[CATEGORY] = MOUNTAIN_WORDS.test(words) ? 'MOUNTAIN' : 'OTHER';
  }
  if (countryById.has(r[ID])) r[COUNTRY] = countryById.get(r[ID]);
  return r;
}

if (process.argv[1] && process.argv[1].endsWith('normalize-world.mjs')) {
  const file = join(ROOT, 'data', 'cameras-world.json.gz');
  const doc = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  let changed = 0;
  doc.cams = doc.cams.map((row) => { const r = normalizeRow(row); if (r.some((v, i) => v !== row[i])) changed++; return r; });
  doc.countryCount = new Set(doc.cams.map((r) => r[COUNTRY]).filter((c) => c && c !== 'XX')).size;
  const gz = gzipSync(JSON.stringify(doc), { level: 9 });
  if (changed) writeFileSync(file, gz);
  writeFileSync(join(ROOT, 'docs', 'cameras-world.json.gz'), changed ? gz : readFileSync(file));
  console.log(`${changed} of ${doc.cams.length} rows changed`);
}
