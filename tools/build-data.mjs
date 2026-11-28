#!/usr/bin/env node
// Builds data/cams.sqlite (node:sqlite) from data/seed.json: cams table, R*Tree
// spatial index, and sources table. Run: npm run build:data
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function buildDb(path, { cams, sources }) {
  if (path !== ':memory:') rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = DELETE;
    CREATE TABLE sources (id TEXT PRIMARY KEY, operator TEXT NOT NULL, country TEXT, license TEXT NOT NULL, attribution TEXT NOT NULL, doc TEXT NOT NULL);
    CREATE TABLE cams (
      rowid INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, source_id TEXT NOT NULL, name TEXT NOT NULL,
      category TEXT NOT NULL, country TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL,
      azimuth_deg REAL, fov_deg REAL NOT NULL, media_type TEXT NOT NULL, image_url TEXT, page_url TEXT NOT NULL,
      operator TEXT NOT NULL, license TEXT NOT NULL, attribution TEXT NOT NULL, doc TEXT NOT NULL
    );
    CREATE INDEX cams_category ON cams(category);
    CREATE INDEX cams_country ON cams(country);
    CREATE VIRTUAL TABLE cams_rtree USING rtree(rowid, min_lat, max_lat, min_lon, max_lon);
  `);
  const si = db.prepare('INSERT INTO sources VALUES (?,?,?,?,?,?)');
  for (const s of sources) si.run(s.id, s.operator, s.country, s.license, s.attribution, JSON.stringify(s));
  const ci = db.prepare('INSERT INTO cams (id,source_id,name,category,country,lat,lon,azimuth_deg,fov_deg,media_type,image_url,page_url,operator,license,attribution,doc) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const ri = db.prepare('INSERT INTO cams_rtree VALUES (?,?,?,?,?)');
  db.exec('BEGIN');
  try {
    for (const c of cams) {
      const r = ci.run(c.id, c.sourceId, c.name, c.category, c.country, c.lat, c.lon, c.azimuthDeg, c.fovDeg, c.mediaType, c.imageUrl, c.pageUrl, c.operator, c.license, c.attribution, JSON.stringify(c));
      ri.run(Number(r.lastInsertRowid), c.lat, c.lat, c.lon, c.lon);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return db;
}

/** Bounding-box prefilter via the R*Tree; callers refine with haversine. */
export function boxQuery(db, lat, lon, radiusKm) {
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  return db.prepare(`SELECT c.doc FROM cams_rtree r JOIN cams c ON c.rowid = r.rowid
    WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lon >= ? AND r.max_lon <= ?`)
    .all(lat - dLat, lat + dLat, lon - dLon, lon + dLon).map((row) => JSON.parse(row.doc));
}

if (process.argv[1] && process.argv[1].endsWith('build-data.mjs')) {
  const cams = JSON.parse(readFileSync(join(ROOT, 'data', 'seed.json'), 'utf8')).cams;
  const sources = JSON.parse(readFileSync(join(ROOT, 'data', 'SOURCES.json'), 'utf8')).sources;
  const out = join(ROOT, 'data', 'cams.sqlite');
  const db = buildDb(out, { cams, sources });
  const n = db.prepare('SELECT COUNT(*) AS n FROM cams').get().n;
  db.close();
  console.log(`wrote ${out} (${n} cams)`);
}
