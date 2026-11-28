// Media-URL policy: the legal/security gate for every camera link in this repo.
// Only officially published public cameras on an explicit host allow-list.
// HTTPS only, no IP literals, no credentials, no custom ports, never re-hosted.

export const CATEGORIES = Object.freeze([
  'TRAFFIC', 'MOUNTAIN', 'VOLCANO', 'COAST', 'OBSERVATORY', 'PARK', 'WATERWAY',
]);

export const MEDIA_TYPES = Object.freeze(['snapshot-jpg', 'hls-m3u8', 'official-page']);

// Must equal the union of every `allowedHosts` array in data/SOURCES.json
// (enforced by test/contract.test.mjs).
export const ALLOWED_CAM_HOSTS = Object.freeze(new Set([
  'tie.digitraffic.fi',
  'weathercam.digitraffic.fi',
  'liikennetilanne.fintraffic.fi',
  'cwwp2.dot.ca.gov',
  'wzmedia.dot.ca.gov',
  'volcanoes.usgs.gov',
  'www.usgs.gov',
  'www.ndbc.noaa.gov',
  'gml.noaa.gov',
  'www.glerl.noaa.gov',
  'www.nps.gov',
  'www.wsv.de',
  'www.elwis.de',
  'www.eso.org',
  'archive.eso.org',
  'webkamera.atlas.vegvesen.no',
  'www.vegvesen.no',
  'images.geonet.org.nz',
  'www.geonet.org.nz',
  'www.data.jma.go.jp',
  'www.jma.go.jp',
  'images.drivebc.ca',
  'www.drivebc.ca',
  'www.antarctica.gov.au',
  'images.antarctica.gov.au',
]));

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * True only for https URLs on an allow-listed host: no credentials, default
 * port, hostname is not an IP literal (v4, v6, or numeric/hex shorthand).
 */
export function isApprovedMediaUrl(url) {
  if (typeof url !== 'string' || url.length === 0 || url.length > 2048) return false;
  if (/[\u0000-\u0020\u007f\\]/.test(url)) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  if (u.port !== '') return false;
  const host = u.hostname;
  if (!host || host.startsWith('[') || host.includes(':')) return false;
  if (IPV4.test(host) || /^[0-9a-fx.]+$/i.test(host)) return false;
  // Exact, case-sensitive match against the allow-list: no wildcards, no suffix tricks.
  if (host !== host.toLowerCase()) return false;
  return ALLOWED_CAM_HOSTS.has(host);
}

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** Returns a list of error strings; empty means the record is valid. */
export function validateCam(cam) {
  const errs = [];
  if (!cam || typeof cam !== 'object') return ['not an object'];
  if (typeof cam.id !== 'string' || !ID_RE.test(cam.id)) errs.push('id invalid');
  if (typeof cam.sourceId !== 'string' || !cam.sourceId) errs.push('sourceId missing');
  if (typeof cam.name !== 'string' || !cam.name.trim()) errs.push('name missing');
  if (!CATEGORIES.includes(cam.category)) errs.push('category invalid');
  if (!(typeof cam.lat === 'number' && cam.lat >= -90 && cam.lat <= 90)) errs.push('lat invalid');
  if (!(typeof cam.lon === 'number' && cam.lon >= -180 && cam.lon <= 180)) errs.push('lon invalid');
  if (cam.azimuthDeg !== null && !(typeof cam.azimuthDeg === 'number' && cam.azimuthDeg >= 0 && cam.azimuthDeg < 360)) errs.push('azimuthDeg invalid');
  if (!(typeof cam.fovDeg === 'number' && cam.fovDeg > 0 && cam.fovDeg <= 360)) errs.push('fovDeg invalid');
  if (!MEDIA_TYPES.includes(cam.mediaType)) errs.push('mediaType invalid');
  for (const f of ['operator', 'license', 'attribution']) {
    if (typeof cam[f] !== 'string' || !cam[f].trim()) errs.push(`${f} missing`);
  }
  if (!isApprovedMediaUrl(cam.pageUrl)) errs.push('pageUrl not approved');
  if (cam.imageUrl !== null && cam.imageUrl !== undefined && !isApprovedMediaUrl(cam.imageUrl)) errs.push('imageUrl not approved');
  if (cam.mediaType === 'snapshot-jpg' && !cam.imageUrl) errs.push('snapshot-jpg requires imageUrl');
  return errs;
}
