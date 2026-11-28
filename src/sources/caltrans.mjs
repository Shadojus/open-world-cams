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

export async function fetchDistrict(n, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(districtUrl(n), { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} for district ${n}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

const MOUNTAIN_HINT = /donner|tahoe|sierra|truckee|grade|summit|pass\b|tioga|echo|kingvale|yuba|cajon|tehachapi|grapevine|siskiyou|shasta|mammoth|big pine|mt\.? |mount /i;
const COAST_HINT = /golden gate|big sur|pacific|santa cruz|monterey|malibu|santa monica|half moon|pismo|carmel|crescent|eureka|fort bragg|bodega|marin|waddell|san clemente|oceanside|del mar|la jolla|point |beach|bay bridge/i;
const DIRECTION_AZ = { north: 0, northbound: 0, east: 90, eastbound: 90, south: 180, southbound: 180, west: 270, westbound: 270 };

export function categoryFor(text) {
  if (MOUNTAIN_HINT.test(text)) return 'MOUNTAIN';
  if (COAST_HINT.test(text)) return 'COAST';
  return 'TRAFFIC';
}

/**
 * Convert one district document into cam records. Only in-service cameras with
 * an approved static JPEG are kept. azimuthDeg is the cardinal heading from the
 * operator's `direction` field (approximate; null for Median/unknown).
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
    const az = DIRECTION_AZ[String(loc.direction ?? '').toLowerCase()];
    const freq = Number(c.imageData?.static?.currentImageUpdateFrequency);
    out.push({
      id: `ct-d${d}-${String(c.index).padStart(3, '0')}`,
      sourceId: SOURCE_ID,
      name,
      category: categoryFor(`${loc.locationName} ${loc.nearbyPlace ?? ''}`),
      country: 'US',
      lat, lon,
      azimuthDeg: az ?? null,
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
