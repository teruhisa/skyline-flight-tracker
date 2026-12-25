/**
 * Free keyless ADS-B & route lookup client with short TTL caching, negative route caching,
 * and per-provider 429/503/timeout circuit-breaker cooldowns.
 *
 * Note: Intentionally avoids sharing unsettled cross-request I/O Promises in module scope
 * so Cloudflare Workers (workerd) isolates never hit Error 1101 on client disconnects.
 */

const USER_AGENT = 'SkylineFlightTracker/1.0 (+https://github.com/teruhisa/skyline-flight-tracker)';
const NEARBY_CACHE_TTL_MS = 12_000;
const OUTAGE_CACHE_TTL_MS = 5_000;
const LIVE_CALLSIGN_TTL_MS = 12_000;
const ROUTE_CACHE_TTL_MS = 10 * 60 * 1000;
const ROUTE_MISS_TTL_MS = 5 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 30_000;
const TIMEOUT_COOLDOWN_MS = 15_000;
const MAX_COOLDOWN_MS = 120_000;

const responseCache = new Map();
const providerCooldownUntil = new Map();

export function clearAdsbCache() {
  responseCache.clear();
  providerCooldownUntil.clear();
}

function parseFiniteCoord(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function getCached(key, nowMs = Date.now()) {
  if (!responseCache.has(key)) return { hit: false, value: null };
  const entry = responseCache.get(key);
  if (nowMs > entry.expiresAt) {
    responseCache.delete(key);
    return { hit: false, value: null };
  }
  return { hit: true, value: entry.value };
}

function setCached(key, value, ttlMs, nowMs = Date.now()) {
  if (responseCache.size > 250) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { value, expiresAt: nowMs + ttlMs });
}

function isProviderCoolingDown(providerName, nowMs = Date.now()) {
  const until = providerCooldownUntil.get(providerName) || 0;
  return nowMs < until;
}

function markProviderCooldown(
  providerName,
  retryAfterHeader = null,
  fallbackMs = DEFAULT_COOLDOWN_MS,
  nowMs = Date.now()
) {
  let ms = fallbackMs;
  if (retryAfterHeader) {
    const sec = Number(retryAfterHeader);
    if (Number.isFinite(sec) && sec > 0) {
      ms = Math.min(MAX_COOLDOWN_MS, Math.max(5000, Math.round(sec * 1000)));
    } else {
      const dateMs = Date.parse(retryAfterHeader);
      if (Number.isFinite(dateMs) && dateMs > nowMs) {
        ms = Math.min(MAX_COOLDOWN_MS, Math.max(5000, dateMs - nowMs));
      }
    }
  }
  providerCooldownUntil.set(providerName, nowMs + ms);
}

async function fetchJsonWithTimeout(url, fetchFn, timeoutMs = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) {
      const retryAfter = res.headers?.get?.('retry-after') || null;
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, status: res.status, retryAfter, data: null };
    }
    const data = await res.json();
    return { ok: true, status: res.status, retryAfter: null, data };
  } catch {
    return { ok: false, status: 0, retryAfter: null, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function applyFailureCooldown(providerName, res) {
  if (res.status === 429 || res.status === 503) {
    markProviderCooldown(providerName, res.retryAfter, DEFAULT_COOLDOWN_MS);
  } else if (res.status === 0 || res.status >= 500) {
    markProviderCooldown(providerName, res.retryAfter, TIMEOUT_COOLDOWN_MS);
  }
}

/**
 * Prefer 3-letter ICAO callsigns (which ADS-B transponders actually broadcast)
 * and cap candidates to 2 to avoid upstream amplification.
 */
function selectAdsbCallsigns(candidates = []) {
  const unique = Array.from(new Set(candidates.filter(Boolean)));
  const icaoLike = unique.filter((c) => /^[A-Z]{3}\d/.test(c));
  return (icaoLike.length ? icaoLike : unique).slice(0, 2);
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
  if (cached.hit) return { ...cached.value, cached: true };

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
    if (isProviderCoolingDown(p.name)) continue;
    const res = await fetchJsonWithTimeout(p.url, fetchFn, timeoutMs);
    if (res.ok && res.data) {
      const result = {
        provider: p.name,
        aircraft: p.extract(res.data),
        fetchedAt: new Date().toISOString(),
      };
      setCached(cacheKey, result, NEARBY_CACHE_TTL_MS);
      return { ...result, cached: false };
    }
    applyFailureCooldown(p.name, res);
  }

  const outage = {
    provider: 'unavailable',
    aircraft: [],
    fetchedAt: new Date().toISOString(),
    error: 'Upstream ADS-B providers temporarily unavailable',
  };
  setCached(cacheKey, outage, OUTAGE_CACHE_TTL_MS);
  return { ...outage, cached: false };
}

export async function fetchLiveAircraftByCallsigns(candidates, fetchFn = fetch, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 5000;
  const targets = selectAdsbCallsigns(candidates);

  for (const callsign of targets) {
    const cacheKey = `live:${callsign}`;
    const cached = getCached(cacheKey);
    if (cached.hit) {
      if (cached.value) return cached.value;
      continue;
    }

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
    let found = null;
    for (const p of urls) {
      if (isProviderCoolingDown(p.name)) continue;
      const res = await fetchJsonWithTimeout(p.url, fetchFn, timeoutMs);
      if (res.ok && res.data) {
        const list = p.extract(res.data);
        if (list.length > 0) {
          found = { provider: p.name, raw: list[0], fetchedAt: new Date().toISOString() };
          break;
        }
      } else {
        applyFailureCooldown(p.name, res);
      }
    }

    setCached(cacheKey, found, LIVE_CALLSIGN_TTL_MS);
    if (found) return found;
  }
  return null;
}

export async function fetchRouteByCallsigns(candidates, fetchFn = fetch, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 5500;
  const targets = selectAdsbCallsigns(candidates);

  for (const callsign of targets) {
    const cacheKey = `route:${callsign}`;
    const cached = getCached(cacheKey);
    if (cached.hit) {
      if (cached.value) return cached.value;
      continue;
    }

    if (isProviderCoolingDown('adsbdb.com')) return null;

    const url = `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`;
    const res = await fetchJsonWithTimeout(url, fetchFn, timeoutMs);
    if (!res.ok) {
      applyFailureCooldown('adsbdb.com', res);
      if (res.status === 404) {
        setCached(cacheKey, null, ROUTE_MISS_TTL_MS);
        continue;
      }
      return null;
    }

    const fr = res.data?.response?.flightroute;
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

    setCached(cacheKey, null, ROUTE_MISS_TTL_MS);
  }
  return null;
}
