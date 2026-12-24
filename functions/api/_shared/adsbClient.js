/**
 * Free keyless ADS-B & route lookup client with short in-memory TTL caching
 * and automatic fallback between adsb.lol and adsb.fi.
 */

const CACHE_TTL_MS = 3000;
const ROUTE_CACHE_TTL_MS = 10 * 60 * 1000;
const responseCache = new Map();

export function clearAdsbCache() {
  responseCache.clear();
}

function parseFiniteCoord(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function getCached(key, nowMs = Date.now()) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (nowMs > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value, ttlMs, nowMs = Date.now()) {
  if (responseCache.size > 200) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { value, expiresAt: nowMs + ttlMs });
}

async function fetchJsonWithTimeout(url, fetchFn, timeoutMs = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'SkylineFlightTracker/1.0' },
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchNearbyAircraft(
  lat,
  lon,
  radiusNm = 25,
  fetchFn = fetch,
  options = {}
) {
  const safeRadius = Math.max(5, Math.min(60, Math.round(Number(radiusNm) || 25)));
  const timeoutMs = Number(options.timeoutMs) || 6500;
  const cacheKey = `nearby:${lat.toFixed(2)}:${lon.toFixed(2)}:${safeRadius}`;
  const cached = getCached(cacheKey);
  if (cached) return { ...cached, cached: true };

  const providers = [
    {
      name: 'adsb.lol',
      url: `https://api.adsb.lol/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${safeRadius}`,
      extract: (d) => (Array.isArray(d?.ac) ? d.ac : []),
    },
    {
      name: 'adsb.fi',
      url: `https://opendata.adsb.fi/api/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${safeRadius}`,
      extract: (d) => (Array.isArray(d?.aircraft) ? d.aircraft : Array.isArray(d?.ac) ? d.ac : []),
    },
  ];

  for (const p of providers) {
    const res = await fetchJsonWithTimeout(p.url, fetchFn, timeoutMs);
    if (res.ok && res.data) {
      const result = {
        provider: p.name,
        aircraft: p.extract(res.data),
        fetchedAt: new Date().toISOString(),
      };
      setCached(cacheKey, result, CACHE_TTL_MS);
      return { ...result, cached: false };
    }
  }

  return {
    provider: 'unavailable',
    aircraft: [],
    fetchedAt: new Date().toISOString(),
    cached: false,
    error: 'Upstream ADS-B providers temporarily unavailable',
  };
}

export async function fetchLiveAircraftByCallsigns(candidates, fetchFn = fetch, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 5000;
  for (const callsign of candidates) {
    const safe = encodeURIComponent(callsign);
    const urls = [
      {
        name: 'adsb.lol',
        url: `https://api.adsb.lol/v2/callsign/${safe}`,
        extract: (d) => (Array.isArray(d?.ac) ? d.ac : []),
      },
      {
        name: 'adsb.fi',
        url: `https://opendata.adsb.fi/api/v2/callsign/${safe}`,
        extract: (d) => (Array.isArray(d?.aircraft) ? d.aircraft : Array.isArray(d?.ac) ? d.ac : []),
      },
    ];
    for (const p of urls) {
      const res = await fetchJsonWithTimeout(p.url, fetchFn, timeoutMs);
      if (res.ok && res.data) {
        const list = p.extract(res.data);
        if (list.length > 0) {
          return { provider: p.name, raw: list[0], fetchedAt: new Date().toISOString() };
        }
      }
    }
  }
  return null;
}

export async function fetchRouteByCallsigns(candidates, fetchFn = fetch, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 5500;
  for (const callsign of candidates) {
    const cacheKey = `route:${callsign}`;
    const cached = getCached(cacheKey);
    if (cached) return cached;

    const url = `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`;
    const res = await fetchJsonWithTimeout(url, fetchFn, timeoutMs);
    const fr = res.ok ? res.data?.response?.flightroute : null;
    if (fr && fr.origin && fr.destination) {
      const oLat = parseFiniteCoord(fr.origin.latitude);
      const oLon = parseFiniteCoord(fr.origin.longitude);
      const dLat = parseFiniteCoord(fr.destination.latitude);
      const dLon = parseFiniteCoord(fr.destination.longitude);
      if (oLat === null || oLon === null || dLat === null || dLon === null) continue;
      const normalized = {
        provider: 'adsbdb.com',
        callsign: fr.callsign || callsign,
        airlineName: fr.airline?.name || null,
        origin: {
          iata: fr.origin.iata_code || null,
          icao: fr.origin.icao_code || null,
          name: fr.origin.name || '',
          city: fr.origin.municipality || '',
          country: fr.origin.country_iso_name || '',
          lat: oLat,
          lon: oLon,
        },
        destination: {
          iata: fr.destination.iata_code || null,
          icao: fr.destination.icao_code || null,
          name: fr.destination.name || '',
          city: fr.destination.municipality || '',
          country: fr.destination.country_iso_name || '',
          lat: dLat,
          lon: dLon,
        },
      };
      setCached(cacheKey, normalized, ROUTE_CACHE_TTL_MS);
      return normalized;
    }
  }
  return null;
}
