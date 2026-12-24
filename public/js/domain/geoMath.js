/**
 * Pure geographic, spherical great-circle, and Web Mercator tile utilities.
 * Handles anti-meridian crossing (e.g., SFO -> HND across +-180 longitude).
 */

const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_NM = 1.852;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_MERCATOR_LAT = 85.05112878;

export function toRadians(deg) {
  return deg * DEG_TO_RAD;
}

export function toDegrees(rad) {
  return rad * RAD_TO_DEG;
}

export function normalizeLon(lon) {
  let wrapped = ((lon + 180) % 360 + 360) % 360 - 180;
  if (wrapped === -180 && lon > 0) wrapped = 180;
  return wrapped;
}

export function clampLat(lat) {
  return Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function haversineNm(lat1, lon1, lat2, lon2) {
  return haversineKm(lat1, lon1, lat2, lon2) / KM_PER_NM;
}

export function initialBearingDeg(lat1, lon1, lat2, lon2) {
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);
  const dLon = toRadians(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(rLat2);
  const x =
    Math.cos(rLat1) * Math.sin(rLat2) -
    Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLon);
  return (toDegrees(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Computes smallest angular difference in degrees [0, 180].
 */
export function angularDiffDeg(a, b) {
  const diff = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return diff;
}

/**
 * Spherical linear interpolation (slerp) along the shortest great-circle arc.
 * Returns array of { lat, lon } in standard [-180, 180] longitude range.
 */
export function greatCirclePath(origin, dest, steps = 64) {
  if (!origin || !dest) return [];
  const count = Math.max(2, Math.floor(steps));
  const lat1 = toRadians(origin.lat);
  const lon1 = toRadians(origin.lon);
  const lat2 = toRadians(dest.lat);
  const lon2 = toRadians(dest.lon);

  const p1 = [
    Math.cos(lat1) * Math.cos(lon1),
    Math.cos(lat1) * Math.sin(lon1),
    Math.sin(lat1),
  ];
  const p2 = [
    Math.cos(lat2) * Math.cos(lon2),
    Math.cos(lat2) * Math.sin(lon2),
    Math.sin(lat2),
  ];

  const dot = Math.max(-1, Math.min(1, p1[0] * p2[0] + p1[1] * p2[1] + p1[2] * p2[2]));
  const omega = Math.acos(dot);

  if (omega < 1e-6) {
    return [
      { lat: origin.lat, lon: normalizeLon(origin.lon) },
      { lat: dest.lat, lon: normalizeLon(dest.lon) },
    ];
  }

  const sinOmega = Math.sin(omega);
  const points = [];
  for (let i = 0; i <= count; i += 1) {
    const f = i / count;
    const a = Math.sin((1 - f) * omega) / sinOmega;
    const b = Math.sin(f * omega) / sinOmega;
    const x = a * p1[0] + b * p2[0];
    const y = a * p1[1] + b * p2[1];
    const z = a * p1[2] + b * p2[2];
    const lat = toDegrees(Math.atan2(z, Math.sqrt(x * x + y * y)));
    const lon = normalizeLon(toDegrees(Math.atan2(y, x)));
    points.push({ lat, lon });
  }
  return points;
}

/**
 * Unwraps longitude discontinuities (> 180 deg jump) so Leaflet polylines draw
 * smoothly across the International Date Line (e.g. SFO -> HND) instead of cutting across Europe.
 */
export function unwrapPathForLeaflet(points) {
  if (!points.length) return [];
  const result = [{ lat: points[0].lat, lon: points[0].lon }];
  let offset = 0;
  for (let i = 1; i < points.length; i += 1) {
    const prevRaw = points[i - 1].lon;
    const currRaw = points[i].lon;
    const delta = currRaw - prevRaw;
    if (delta > 180) offset -= 360;
    else if (delta < -180) offset += 360;
    result.push({ lat: points[i].lat, lon: currRaw + offset });
  }
  return result;
}

/**
 * Converts geographic coordinates to Web Mercator slippy tile indices (x, y) at zoom z.
 */
export function latLonToTile(lat, lon, zoom) {
  const z = Math.max(0, Math.floor(zoom));
  const n = 2 ** z;
  const safeLat = clampLat(lat);
  const safeLon = normalizeLon(lon);
  const latRad = toRadians(safeLat);

  const rawX = Math.floor(((safeLon + 180) / 360) * n);
  const x = ((rawX % n) + n) % n;
  const rawY = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  const y = Math.max(0, Math.min(n - 1, rawY));
  return { z, x, y };
}

/**
 * Computes all Web Mercator tiles covering a circular area around (lat, lon) of radiusKm at zoom z.
 */
export function radiusToTiles(lat, lon, radiusKm, zoom) {
  const z = Math.max(0, Math.floor(zoom));
  const n = 2 ** z;
  const latDelta = (radiusKm / EARTH_RADIUS_KM) * RAD_TO_DEG;
  const cosLat = Math.max(0.08, Math.cos(toRadians(clampLat(lat))));
  const lonDelta = Math.min(180, latDelta / cosLat);

  const northLat = clampLat(lat + latDelta);
  const southLat = clampLat(lat - latDelta);
  const minY = latLonToTile(northLat, lon, z).y;
  const maxY = latLonToTile(southLat, lon, z).y;

  const tiles = [];
  if (lonDelta >= 179.9) {
    for (let x = 0; x < n; x += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        tiles.push({ z, x, y });
      }
    }
    return tiles;
  }

  const westLon = normalizeLon(lon - lonDelta);
  const eastLon = normalizeLon(lon + lonDelta);
  const minX = latLonToTile(lat, westLon, z).x;
  const maxX = latLonToTile(lat, eastLon, z).x;

  const xValues = [];
  if (minX <= maxX) {
    for (let x = minX; x <= maxX; x += 1) xValues.push(x);
  } else {
    // Anti-meridian wrap
    for (let x = minX; x < n; x += 1) xValues.push(x);
    for (let x = 0; x <= maxX; x += 1) xValues.push(x);
  }

  for (const x of xValues) {
    for (let y = minY; y <= maxY; y += 1) {
      tiles.push({ z, x, y });
    }
  }
  return tiles;
}
