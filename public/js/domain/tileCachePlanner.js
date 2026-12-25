import { greatCirclePath, haversineKm, latLonToTile, radiusToTiles } from './geoMath.js';

export const DEFAULT_TILE_TEMPLATE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';

export const DEFAULT_LABEL_TILE_TEMPLATE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}';

// High-contrast airfield taxiway/terrain tiles (OSM Humanitarian) for live Airport view;
// Esri DEFAULT_TILE_TEMPLATE remains the offline route-pack source to honor OSM fair-use.
export const AIRPORT_HOT_TILE_TEMPLATE =
  'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png';

export const TIER_DEFAULTS = Object.freeze({
  airportDetailedZooms: [10, 11, 12, 13],
  airportRadiusKm: 16,
  // Tighter radii at high zooms keep runway detail crisp while cutting Esri tile load ~3.5x
  airportRadiusByZoom: Object.freeze({ 10: 16, 11: 16, 12: 10, 13: 6 }),
  corridorZooms: [3, 4, 5],
  corridorBufferTiles: 1,
  avgTileKb: 16,
  postArrivalBufferHours: 6,
});

function tileKey(z, x, y) {
  return `${z}/${x}/${y}`;
}

export function buildTileUrl(z, x, y, template = DEFAULT_TILE_TEMPLATE) {
  return template
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
}

/**
 * Plans a tiered offline tile cache for a flight:
 * - Detailed map around Origin airport (z=10..13 with zoom-scaled radius)
 * - Detailed map around Destination airport (z=10..13 with zoom-scaled radius)
 * - Zoomed-out corridor only along the great-circle route in between (z=3..5)
 */
export function planFlightTileCache(origin, dest, options = {}) {
  if (!origin || !dest) {
    return {
      tiles: [],
      urls: [],
      summary: {
        originTileCount: 0,
        destTileCount: 0,
        corridorTileCount: 0,
        totalTiles: 0,
        estimatedMb: 0,
        distanceKm: 0,
        airportZoomRange: '',
        corridorZoomRange: '',
      },
      expiresAt: null,
    };
  }

  const cfg = { ...TIER_DEFAULTS, ...options };
  const template = cfg.tileTemplate || DEFAULT_TILE_TEMPLATE;
  const tileMap = new Map();

  const radiusForZoom = (z) =>
    options.airportRadiusKm
      ? cfg.airportRadiusKm
      : cfg.airportRadiusByZoom?.[z] ?? cfg.airportRadiusKm;

  const addTile = (tile, tier) => {
    const key = tileKey(tile.z, tile.x, tile.y);
    if (!tileMap.has(key)) {
      tileMap.set(key, {
        ...tile,
        key,
        tier,
        url: buildTileUrl(tile.z, tile.x, tile.y, template),
      });
    }
  };

  let originCount = 0;
  for (const z of cfg.airportDetailedZooms) {
    const tiles = radiusToTiles(origin.lat, origin.lon, radiusForZoom(z), z);
    for (const tile of tiles) {
      const before = tileMap.size;
      addTile(tile, 'origin');
      if (tileMap.size > before) originCount += 1;
    }
  }

  let destCount = 0;
  for (const z of cfg.airportDetailedZooms) {
    const tiles = radiusToTiles(dest.lat, dest.lon, radiusForZoom(z), z);
    for (const tile of tiles) {
      const before = tileMap.size;
      addTile(tile, 'destination');
      if (tileMap.size > before) destCount += 1;
    }
  }

  const distanceKm = Math.round(haversineKm(origin.lat, origin.lon, dest.lat, dest.lon));
  const sampleSteps = Math.max(24, Math.min(200, Math.ceil(distanceKm / 80)));
  const pathPoints = greatCirclePath(origin, dest, sampleSteps);

  let corridorCount = 0;
  for (const z of cfg.corridorZooms) {
    const n = 2 ** z;
    const pad = z <= 4 ? cfg.corridorBufferTiles : Math.min(1, cfg.corridorBufferTiles);
    for (const pt of pathPoints) {
      const center = latLonToTile(pt.lat, pt.lon, z);
      for (let dx = -pad; dx <= pad; dx += 1) {
        const nx = ((center.x + dx) % n + n) % n;
        for (let dy = -pad; dy <= pad; dy += 1) {
          const ny = Math.max(0, Math.min(n - 1, center.y + dy));
          const before = tileMap.size;
          addTile({ z, x: nx, y: ny }, 'corridor');
          if (tileMap.size > before) corridorCount += 1;
        }
      }
    }
  }

  const tiles = Array.from(tileMap.values());
  const labelTemplate = cfg.labelTileTemplate ?? DEFAULT_LABEL_TILE_TEMPLATE;
  const urls = [];
  for (const t of tiles) {
    urls.push(t.url);
    if (labelTemplate) {
      urls.push(buildTileUrl(t.z, t.x, t.y, labelTemplate));
    }
  }
  const estimatedMb = Math.round(((urls.length * (cfg.avgTileKb * 0.6)) / 1024) * 10) / 10;

  const nowMs = options.nowMs ?? Date.now();
  const estFlightHours = Math.max(2, distanceKm / 820 + 1);
  const arrivalMs = options.arrivalIso ? Date.parse(options.arrivalIso) : NaN;
  const baseEndMs = Number.isFinite(arrivalMs)
    ? arrivalMs
    : nowMs + estFlightHours * 3600 * 1000;
  const expiresAt = new Date(
    baseEndMs + cfg.postArrivalBufferHours * 3600 * 1000
  ).toISOString();

  const minAz = Math.min(...cfg.airportDetailedZooms);
  const maxAz = Math.max(...cfg.airportDetailedZooms);
  const minCz = Math.min(...cfg.corridorZooms);
  const maxCz = Math.max(...cfg.corridorZooms);

  return {
    tiles,
    urls,
    summary: {
      originTileCount: originCount,
      destTileCount: destCount,
      corridorTileCount: corridorCount,
      totalTiles: tiles.length,
      estimatedMb,
      distanceKm,
      airportZoomRange: `z${minAz}-${maxAz}`,
      corridorZoomRange: `z${minCz}-${maxCz}`,
    },
    expiresAt,
  };
}
