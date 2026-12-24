import { clampLat, normalizeLon, toRadians } from './geoMath.js';

/**
 * Pure Web Mercator pixel projection for deterministic zoom-aware proximity clustering.
 */
export function latLonToWorldPx(lat, lon, zoom) {
  const z = Math.max(0, Number(zoom) || 10);
  const scale = 256 * 2 ** z;
  const safeLat = clampLat(lat);
  const safeLon = normalizeLon(lon);
  const x = ((safeLon + 180) / 360) * scale;
  const sinLat = Math.sin(toRadians(safeLat));
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

export function clusterRadiusForZoom(zoom) {
  const z = Math.round(Number(zoom) || 10);
  if (z <= 10) return 28;
  if (z === 11) return 24;
  if (z === 12) return 18;
  if (z === 13) return 12;
  if (z === 14) return 7;
  return 0;
}

/**
 * Finds the minimum zoom in [minZoom, maxZoom] where targetAc has no neighbor
 * within clusterRadiusForZoom(z) pixels, guaranteeing an unclustered solo view.
 */
export function computeUnclusteredZoomForAircraft(
  targetAc,
  aircraftList,
  { minZoom = 13, maxZoom = 16 } = {}
) {
  const floorZ = Math.min(minZoom, maxZoom);
  if (!targetAc || !Number.isFinite(targetAc.lat) || !Number.isFinite(targetAc.lon)) {
    return floorZ;
  }
  const targetKey = targetAc.hex || targetAc.callsign;
  const others = (aircraftList || []).filter(
    (ac) =>
      ac &&
      (ac.hex || ac.callsign) !== targetKey &&
      Number.isFinite(ac.lat) &&
      Number.isFinite(ac.lon)
  );
  if (!others.length) return floorZ;

  for (let z = floorZ; z <= maxZoom; z += 1) {
    const r = clusterRadiusForZoom(z);
    if (r <= 0) return z;
    const tPx = latLonToWorldPx(targetAc.lat, targetAc.lon, z);
    const hasCloseNeighbor = others.some((other) => {
      const oPx = latLonToWorldPx(other.lat, other.lon, z);
      return Math.hypot(tPx.x - oPx.x, tPx.y - oPx.y) <= r;
    });
    if (!hasCloseNeighbor) return z;
  }
  return maxZoom;
}

const PHASE_PRIORITY = {
  taking_off: 0,
  taxiing: 1,
  approaching: 2,
  ground: 3,
  overflight: 4,
};

/**
 * D1 Smart Proximity Clusterer:
 * Groups aircraft whose projected screen positions fall within radiusPx at the given zoom.
 * Prioritizes taking-off aircraft as cluster seeds and flags clusters containing any takeoff.
 * Any aircraft key in options.excludeKeys is always rendered solo (never hidden in a cluster).
 */
export function clusterAircraftByProximity(
  aircraftList,
  zoom = 10,
  radiusPx = clusterRadiusForZoom(zoom),
  options = {}
) {
  if (!Array.isArray(aircraftList) || !aircraftList.length) return [];

  const excludeKeys = options?.excludeKeys instanceof Set ? options.excludeKeys : null;
  const projected = aircraftList
    .filter((ac) => ac && Number.isFinite(ac.lat) && Number.isFinite(ac.lon))
    .map((ac) => ({
      ac,
      key: ac.hex || ac.callsign,
      pinnedSolo: Boolean(excludeKeys && excludeKeys.has(ac.hex || ac.callsign)),
      px: latLonToWorldPx(ac.lat, ac.lon, zoom),
      priority: PHASE_PRIORITY[ac.phase] ?? 9,
    }))
    .sort((a, b) => a.priority - b.priority);

  const used = new Array(projected.length).fill(false);
  const clusters = [];

  for (let i = 0; i < projected.length; i += 1) {
    if (used[i]) continue;
    used[i] = true;
    const seed = projected[i];
    const members = [seed];

    if (!seed.pinnedSolo && radiusPx > 0) {
      for (let j = i + 1; j < projected.length; j += 1) {
        if (used[j]) continue;
        const cand = projected[j];
        if (cand.pinnedSolo) continue;
        const dist = Math.hypot(seed.px.x - cand.px.x, seed.px.y - cand.px.y);
        if (dist <= radiusPx) {
          used[j] = true;
          members.push(cand);
        }
      }
    }

    const items = members.map((m) => m.ac);
    const lat = items.reduce((s, a) => s + a.lat, 0) / items.length;
    const lon = items.reduce((s, a) => s + a.lon, 0) / items.length;
    const lats = items.map((a) => a.lat);
    const lons = items.map((a) => a.lon);

    const takingOffCount = items.filter((a) => a.phase === 'taking_off').length;
    const taxiingCount = items.filter((a) => a.phase === 'taxiing').length;
    const approachingCount = items.filter((a) => a.phase === 'approaching').length;
    const groundCount = items.filter((a) => a.phase === 'ground').length;

    clusters.push({
      isCluster: items.length > 1,
      count: items.length,
      lat,
      lon,
      hasTakeoff: takingOffCount > 0,
      hasTaxiing: taxiingCount > 0,
      dominantPhase:
        takingOffCount > 0
          ? 'taking_off'
          : taxiingCount > 0
            ? 'taxiing'
            : approachingCount > 0
              ? 'approaching'
              : 'ground',
      counts: {
        takingOff: takingOffCount,
        taxiing: taxiingCount,
        approaching: approachingCount,
        ground: groundCount,
      },
      bounds: {
        south: Math.min(...lats),
        north: Math.max(...lats),
        west: Math.min(...lons),
        east: Math.max(...lons),
      },
      items,
    });
  }

  return clusters;
}
