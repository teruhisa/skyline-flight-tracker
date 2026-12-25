/**
 * Free keyless ADS-B & route lookup client with short TTL caching, negative route caching,
 * and per-provider 429/503/timeout circuit-breaker cooldowns.
 *
 * Note: Intentionally avoids sharing unsettled cross-request I/O Promises in module scope
 * so Cloudflare Workers (workerd) isolates never hit Error 1101 on client disconnects.
 */

const USER_AGENT = 'SkylineFlightTracker/1.0 (+https://github.com/teruhisa/skyline-flight-tracker)';
const NEARBY_CACHE_TTL_MS = 15_000;
const OUTAGE_CACHE_TTL_MS = 5_000;
const LIVE_CALLSIGN_TTL_MS = 15_000;
const ROUTE_CACHE_TTL_MS = 10 * 60 * 1000;
const ROUTE_MISS_TTL_MS = 5 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 10_000;
const TIMEOUT_COOLDOWN_MS = 8_000;
const LOW_QUOTA_COOLDOWN_MS = 5 * 60 * 1000;
const LOW_QUOTA_THRESHOLD = 25;
const MAX_COOLDOWN_MS = 45_000;
const METERS_TO_FEET = 3.28084;
const MPS_TO_KNOTS = 1.94384;
const KMH_TO_KNOTS = 0.539957;
const MPS_TO_FPM = 196.8504;
const AIRLABS_KEY_RE = /^[A-Za-z0-9._-]{6,128}$/;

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
      return { ok: false, status: res.status, retryAfter, rateRemaining: null, data: null };
    }
    const rawRem = res.headers?.get?.('x-ratelimit-remaining');
    const parsedRem = rawRem !== null && rawRem !== undefined && rawRem !== '' ? Number(rawRem) : NaN;
    const rateRemaining = Number.isFinite(parsedRem) ? parsedRem : null;
    const data = await res.json();
    return { ok: true, status: res.status, retryAfter: null, rateRemaining, data };
  } catch {
    return { ok: false, status: 0, retryAfter: null, rateRemaining: null, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function maybeCooldownLowQuota(providerName, res) {
  if (
    providerName === 'adsb.lol' &&
    res?.ok &&
    res.rateRemaining !== null &&
    res.rateRemaining <= LOW_QUOTA_THRESHOLD
  ) {
    providerCooldownUntil.set(providerName, Date.now() + LOW_QUOTA_COOLDOWN_MS);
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

function normalizeOpenSkyStates(states) {
  if (!Array.isArray(states)) return [];
  const out = [];
  for (const s of states) {
    if (!Array.isArray(s) || s.length < 12) continue;
    const lon = parseFiniteCoord(s[5]);
    const lat = parseFiniteCoord(s[6]);
    if (lat === null || lon === null) continue;
    const onGround = Boolean(s[8]);
    const baroM = parseFiniteCoord(s[7]);
    const geomM = parseFiniteCoord(s[13]);
    const velMps = parseFiniteCoord(s[9]);
    const track = parseFiniteCoord(s[10]);
    const vrateMps = parseFiniteCoord(s[11]);
    out.push({
      hex: String(s[0] || '').trim().toLowerCase(),
      flight: typeof s[1] === 'string' ? s[1].trim().toUpperCase() : '',
      lat,
      lon,
      alt_baro: onGround ? 'ground' : baroM !== null ? Math.round(baroM * METERS_TO_FEET) : null,
      alt_geom: onGround ? 'ground' : geomM !== null ? Math.round(geomM * METERS_TO_FEET) : null,
      gs: velMps !== null ? Math.round(velMps * MPS_TO_KNOTS) : null,
      track: track !== null ? Math.round(track) : null,
      baro_rate: vrateMps !== null ? Math.round(vrateMps * MPS_TO_FPM) : 0,
      squawk: s[14] || null,
    });
  }
  return out;
}

export function normalizeAirlabsFlights(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const lat = parseFiniteCoord(r.lat);
    const lon = parseFiniteCoord(r.lng ?? r.lon);
    if (lat === null || lon === null) continue;
    const altM = parseFiniteCoord(r.alt);
    const speedKmh = parseFiniteCoord(r.speed);
    const dir = parseFiniteCoord(r.dir);
    const vSpeedMps = parseFiniteCoord(r.v_speed);
    const speedKt = speedKmh !== null ? Math.round(speedKmh * KMH_TO_KNOTS) : null;
    const altFt = altM !== null ? Math.round(altM * METERS_TO_FEET) : null;
    const statusLower = String(r.status || '').toLowerCase();
    const onGround =
      statusLower === 'landed' ||
      (altFt !== null && altFt <= 80 && (speedKt === null || speedKt < 50));
    const callsign = String(r.flight_icao || r.flight_iata || r.reg_number || r.hex || '')
      .trim()
      .toUpperCase();
    out.push({
      hex: String(r.hex || callsign).trim().toLowerCase(),
      flight: callsign,
      r: r.reg_number || null,
      t: r.aircraft_icao || null,
      category: r.flight_iata ? 'A3' : null,
      lat,
      lon,
      alt_baro: onGround ? 'ground' : altFt,
      alt_geom: onGround ? 'ground' : altFt,
      gs: speedKt,
      track: dir !== null ? Math.round(dir) : null,
      baro_rate: vSpeedMps !== null ? Math.round(vSpeedMps * MPS_TO_FPM) : 0,
      squawk: r.squawk || null,
      depIata: r.dep_iata || null,
      arrIata: r.arr_iata || null,
    });
  }
  return out;
}

/**
 * Fetches live aircraft inside a bounding box from AirLabs /api/v9/flights.
 * Never writes personal BYOK responses into shared module cache to prevent cross-user leakage.
 */
export async function fetchNearbyAircraftFromAirlabs(
  lat,
  lon,
  radiusNm = 25,
  apiKey = '',
  fetchFn = fetch,
  options = {}
) {
  const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!AIRLABS_KEY_RE.test(cleanKey)) {
    return {
      provider: 'unavailable',
      aircraft: [],
      fetchedAt: new Date().toISOString(),
      cached: false,
      error: 'Invalid AirLabs API key format.',
    };
  }

  const safeRadius = Math.max(5, Math.min(60, Math.round(Number(radiusNm) || 25)));
  const timeoutMs = Number(options.timeoutMs) || 6500;
  const degLat = safeRadius / 60;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const degLon = safeRadius / (60 * cosLat);
  const lamin = Math.max(-90, lat - degLat).toFixed(4);
  const lamax = Math.min(90, lat + degLat).toFixed(4);
  const lomin = Math.max(-180, lon - degLon).toFixed(4);
  const lomax = Math.min(180, lon + degLon).toFixed(4);

  const fields =
    'hex,reg_number,lat,lng,alt,dir,speed,v_speed,squawk,flight_icao,flight_iata,dep_iata,arr_iata,aircraft_icao,status';
  const url =
    `https://airlabs.co/api/v9/flights?bbox=${lamin},${lomin},${lamax},${lomax}` +
    `&_fields=${fields}&api_key=${encodeURIComponent(cleanKey)}`;

  const res = await fetchJsonWithTimeout(url, fetchFn, timeoutMs);
  if (res.ok && res.data && !res.data.error && Array.isArray(res.data.response)) {
    return {
      provider: 'airlabs',
      aircraft: normalizeAirlabsFlights(res.data.response),
      fetchedAt: new Date().toISOString(),
      cached: false,
    };
  }

  return {
    provider: 'unavailable',
    aircraft: [],
    fetchedAt: new Date().toISOString(),
    cached: false,
    error: res.data?.error?.message || 'AirLabs live radar temporarily unavailable',
  };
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

  const degLat = safeRadius / 60;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const degLon = safeRadius / (60 * cosLat);
  const lamin = Math.max(-90, lat - degLat).toFixed(4);
  const lamax = Math.min(90, lat + degLat).toFixed(4);
  const lomin = Math.max(-180, lon - degLon).toFixed(4);
  const lomax = Math.min(180, lon + degLon).toFixed(4);

  // Never call adsb.fi v2 and v3 back-to-back (violates adsb.fi's 1 req/sec IP limit);
  // keep a single clean chain: adsb.lol -> adsb.fi -> OpenSky (3.5s cap).
  const providers = [
    {
      name: 'adsb.lol',
      url: `https://api.adsb.lol/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${safeRadius}`,
      extract: (d) => (Array.isArray(d?.ac) ? d.ac : []),
      timeoutMs,
    },
    {
      name: 'adsb.fi',
      url: `https://opendata.adsb.fi/api/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${safeRadius}`,
      extract: (d) => (Array.isArray(d?.aircraft) ? d.aircraft : Array.isArray(d?.ac) ? d.ac : []),
      timeoutMs,
    },
    {
      name: 'opensky-network.org',
      url: `https://opensky-network.org/api/states/all?lamin=${lamin}&lomin=${lomin}&lamax=${lamax}&lomax=${lomax}`,
      extract: (d) => normalizeOpenSkyStates(d?.states),
      timeoutMs: Math.min(timeoutMs, 3500),
    },
  ];

  for (const p of providers) {
    if (isProviderCoolingDown(p.name)) continue;
    const res = await fetchJsonWithTimeout(p.url, fetchFn, p.timeoutMs);
    if (res.ok && res.data) {
      maybeCooldownLowQuota(p.name, res);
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
  if (!targets.length) return null;

  // Query all candidate callsigns (e.g. KAL24,KAL024) in a SINGLE comma-separated request
  // so adsb.lol/adsb.fi return padded callsigns in 1 hit without tripping adsb.fi's 1 req/s limit.
  const joined = targets.join(',');
  const cacheKey = `live:${joined}`;
  const cached = getCached(cacheKey);
  if (cached.hit) return cached.value;

  const safeJoined = targets.map((c) => encodeURIComponent(c)).join(',');
  const urls = [
    {
      name: 'adsb.lol',
      url: `https://api.adsb.lol/v2/callsign/${safeJoined}`,
      extract: (d) => (Array.isArray(d?.ac) ? d.ac : []),
    },
    {
      name: 'adsb.fi',
      url: `https://opendata.adsb.fi/api/v2/callsign/${safeJoined}`,
      extract: (d) => (Array.isArray(d?.aircraft) ? d.aircraft : Array.isArray(d?.ac) ? d.ac : []),
    },
  ];

  let found = null;
  for (const p of urls) {
    if (isProviderCoolingDown(p.name)) continue;
    const res = await fetchJsonWithTimeout(p.url, fetchFn, timeoutMs);
    if (res.ok && res.data) {
      maybeCooldownLowQuota(p.name, res);
      const list = p.extract(res.data);
      if (list.length > 0) {
        found = { provider: p.name, raw: list[0], fetchedAt: new Date().toISOString() };
      }
      // Stop on first healthy ADS-B provider response (don't double-query adsb.fi when adsb.lol cleanly returned [])
      break;
    } else {
      applyFailureCooldown(p.name, res);
    }
  }

  setCached(cacheKey, found, LIVE_CALLSIGN_TTL_MS);
  return found;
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
