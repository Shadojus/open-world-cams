#!/usr/bin/env node
// Cleans data/cameras-world.json.gz in place and mirrors it to docs/. Idempotent, offline.
//   * OSM rows whose "name" is only a tag value (traffic, area, town …) get a readable name
//   * OSM rows that are clearly road cameras move from the default category COAST to TRAFFIC
//   * border cameras with the wrong country get the country they stand in
//     (checked against Natural Earth 1:50m borders plus the operator / place name)
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [ID, SOURCE, NAME, CATEGORY, COUNTRY, OPERATOR] = [0, 1, 2, 3, 4, 13];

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
  if (r[SOURCE] !== 'osm-webcams') return r;
  const raw = String(r[NAME]).trim().toLowerCase();
  if (ROAD_NAMES.has(raw) || ROAD_OPERATORS.has(r[OPERATOR])) r[CATEGORY] = 'TRAFFIC';
  if (TAG_NAMES.has(raw)) r[NAME] = `${ROAD_NAMES.has(raw) ? 'Road webcam' : 'Public Webcam'} (${r[OPERATOR] || 'OpenStreetMap'})`;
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
