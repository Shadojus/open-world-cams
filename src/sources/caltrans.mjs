// Caltrans CWWP2 highway CCTV network (California government public record).
// Per-district JSON: https://cwwp2.dot.ca.gov/data/d{N}/cctv/cctvStatusD{NN}.json
// Docs: https://cwwp2.dot.ca.gov/documentation/cctv/cctv.htm
import { isApprovedMediaUrl } from '../policy.mjs';

export const SOURCE_ID = 'caltrans-cctv';
export const DISTRICTS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

export function districtUrl(n) {
  if (!DISTRICTS.includes(n)) throw new Error(`invalid Caltrans district: ${n}`);
  return `https://cwwp2.dot.ca.gov/data/d${n}/cctv/cctvStatusD${String(n).padStart(2, '0')}.json`;
}

export const HEADERS = Object.freeze({ 'User-Agent': 'open-world-cams' });

export async function fetchDistrict(n, { fetchImpl = fetch, timeoutMs = 25000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(districtUrl(n), { headers: HEADERS, signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} for district ${n}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

const MOUNTAIN_HINT = /donner|tahoe|sierra|truckee|grade|summit|pass\b|tioga|echo|kingvale|yuba|cajon|tehachapi|grapevine|siskiyou|shasta|mammoth|big pine|mt\.? |mount /i;
const COAST_HINT = /golden gate|big sur|pacific|santa cruz|monterey|malibu|santa monica|half moon|pismo|carmel|crescent|eureka|fort bragg|bodega|marin|waddell|san clemente|oceanside|del mar|la jolla|point |beach|bay bridge/i;
const VIEW_DIR_AZ = Object.freeze({
  n: 0, north: 0, nb: 0, northbound: 0,
  ne: 45, northeast: 45,
  e: 90, east: 90, eb: 90, eastbound: 90,
  se: 135, southeast: 135,
  s: 180, south: 180, sb: 180, southbound: 180,
  sw: 225, southwest: 225,
  w: 270, west: 270, wb: 270, westbound: 270,
  nw: 315, northwest: 315,
});
const VIEW_DIR_RE = /\b(?:looking|facing|view(?:ing)?(?:\s+to(?:wards?)?)?)\s+(northeast|northwest|southeast|southwest|northbound|southbound|eastbound|westbound|north|south|east|west|ne|nw|se|sw|nb|sb|eb|wb|n|s|e|w)\b/i;

/**
 * Extract compass viewing direction ONLY from explicit camera viewing text
 * (e.g. "Looking South", "Facing NE", "Viewing Northbound"), never from the
 * highway route designation (`location.direction`). Returns null if unknown.
 */
export function extractViewingAzimuth(text) {
  if (!text) return null;
  const m = VIEW_DIR_RE.exec(String(text));
  if (!m) return null;
  const az = VIEW_DIR_AZ[m[1].toLowerCase()];
  return az === undefined ? null : az;
}

export function categoryFor(text) {
  if (MOUNTAIN_HINT.test(text)) return 'MOUNTAIN';
  if (COAST_HINT.test(text)) return 'COAST';
  return 'TRAFFIC';
}

/**
 * Convert one district document into cam records. Only in-service cameras with
 * an approved static JPEG are kept. azimuthDeg is extracted strictly from the
 * camera viewing description (never the highway route direction; null if unknown).
 */
export function toCams(doc) {
  const out = [];
  for (const row of doc?.data ?? []) {
    const c = row.cctv;
    if (!c || String(c.inService) !== 'true') continue;
    const loc = c.location ?? {};
    const img = c.imageData?.static?.currentImageURL;
    const lat = Number(loc.latitude), lon = Number(loc.longitude);
    if (!isApprovedMediaUrl(img) || !Number.isFinite(lat) || !Number.isFinite(lon) || lat === 0) continue;
    const d = String(loc.district).padStart(2, '0');
    const name = `${loc.locationName}${loc.nearbyPlace ? ` (${loc.nearbyPlace})` : ''}`;
    const az = extractViewingAzimuth(`${loc.locationName ?? ''} ${c.imageData?.description ?? ''}`);
    const freq = Number(c.imageData?.static?.currentImageUpdateFrequency);
    out.push({
      id: `ct-d${d}-${String(c.index).padStart(3, '0')}`,
      sourceId: SOURCE_ID,
      name,
      category: categoryFor(`${loc.locationName} ${loc.nearbyPlace ?? ''}`),
      country: 'US',
      lat, lon,
      azimuthDeg: az,
      fovDeg: 60,
      mediaType: 'snapshot-jpg',
      imageUrl: img,
      pageUrl: 'https://cwwp2.dot.ca.gov/documentation/cctv/cctv.htm',
      operator: 'California Department of Transportation (Caltrans)',
      license: 'Public Domain (CA Government Public Record)',
      attribution: 'California Department of Transportation (Caltrans)',
      refreshSeconds: Number.isFinite(freq) && freq > 0 ? freq * 60 : null,
    });
  }
  return out;
}
