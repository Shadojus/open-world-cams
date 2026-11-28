// Spherical geometry helpers (R = 6371.0088 km mean Earth radius).
export const EARTH_RADIUS_KM = 6371.0088;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const round6 = (n) => Math.round(n * 1e6) / 1e6;

export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial great-circle bearing from point 1 to point 2, degrees in [0,360). */
export function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = rad(lat1), p2 = rad(lat2), dl = rad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Great-circle destination from [lon,lat] along bearing for distanceKm. Returns [lon,lat]. */
export function destinationPoint(lat, lon, bearing, distanceKm) {
  const d = distanceKm / EARTH_RADIUS_KM;
  const b = rad(bearing);
  const p1 = rad(lat), l1 = rad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [round6(((deg(l2) + 540) % 360) - 180), round6(deg(p2))];
}

/**
 * GeoJSON Feature<Polygon> of a camera's viewing cone.
 * azimuthDeg === null -> full circle (72 segments). Otherwise: apex, (steps+1)
 * arc points from az-fov/2 to az+fov/2 inclusive, apex again (closed ring).
 */
export function coneGeometry(cam, rangeKm = 1, steps = 16) {
  const { lat, lon } = cam;
  const fov = typeof cam.fovDeg === 'number' ? cam.fovDeg : 60;
  const az = cam.azimuthDeg ?? null;
  const apex = [round6(lon), round6(lat)];
  let ring;
  if (az === null) {
    ring = [];
    for (let i = 0; i < 72; i++) ring.push(destinationPoint(lat, lon, (i * 360) / 72, rangeKm));
    ring.push(ring[0]);
  } else {
    const n = Math.max(1, Math.floor(steps));
    ring = [apex];
    for (let i = 0; i <= n; i++) ring.push(destinationPoint(lat, lon, az - fov / 2 + (fov * i) / n, rangeKm));
    ring.push(apex);
  }
  return {
    type: 'Feature',
    properties: { id: cam.id, azimuthDeg: az, fovDeg: fov, rangeKm },
    geometry: { type: 'Polygon', coordinates: [ring] },
  };
}
