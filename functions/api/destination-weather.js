import {
  getEdgeCache,
  jsonResponse,
  matchEdgeCache,
  methodNotAllowedResponse,
  optionsResponse,
  rejectIfDisallowedOrigin,
  respondFromCached,
  storeEdgeCache,
} from './_shared/cors.js';
import { findAirportByCode } from '../../public/js/domain/airportLocator.js';

const SHARED_CACHE_CONTROL = 'public, max-age=600, s-maxage=900';
const WEATHER_TIMEOUT_MS = 4500;

export function onRequestOptions(context) {
  return optionsResponse(context?.request, context?.env, { methods: 'GET, OPTIONS' });
}

async function fetchWithTimeout(url, fetchFn, timeoutMs = WEATHER_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeOpenMeteoPayload(raw, airport) {
  if (!raw || typeof raw !== 'object') return null;
  const cur = raw.current || {};
  const hourlyRaw = raw.hourly || {};
  const times = Array.isArray(hourlyRaw.time) ? hourlyRaw.time : [];
  const hourly = [];
  const limit = Math.min(times.length, 48);
  for (let i = 0; i < limit; i += 1) {
    hourly.push({
      time: times[i],
      tempC: Number.isFinite(Number(hourlyRaw.temperature_2m?.[i]))
        ? Math.round(Number(hourlyRaw.temperature_2m[i]))
        : null,
      feelsC: Number.isFinite(Number(hourlyRaw.apparent_temperature?.[i]))
        ? Math.round(Number(hourlyRaw.apparent_temperature[i]))
        : null,
      precipProb: Number.isFinite(Number(hourlyRaw.precipitation_probability?.[i]))
        ? Math.round(Number(hourlyRaw.precipitation_probability[i]))
        : null,
      weatherCode: Number.isFinite(Number(hourlyRaw.weather_code?.[i]))
        ? Number(hourlyRaw.weather_code[i])
        : null,
      windKt: Number.isFinite(Number(hourlyRaw.wind_speed_10m?.[i]))
        ? Math.round(Number(hourlyRaw.wind_speed_10m[i]))
        : null,
      gustKt: Number.isFinite(Number(hourlyRaw.wind_gusts_10m?.[i]))
        ? Math.round(Number(hourlyRaw.wind_gusts_10m[i]))
        : null,
      windDirDeg: Number.isFinite(Number(hourlyRaw.wind_direction_10m?.[i]))
        ? Math.round(Number(hourlyRaw.wind_direction_10m[i]))
        : null,
      visibilityM: Number.isFinite(Number(hourlyRaw.visibility?.[i]))
        ? Math.round(Number(hourlyRaw.visibility[i]))
        : null,
    });
  }

  const sunsets = Array.isArray(raw.daily?.sunset) ? raw.daily.sunset : [];

  return {
    iata: airport.iata,
    timezone: raw.timezone || null,
    utcOffsetSec: Number.isFinite(Number(raw.utc_offset_seconds))
      ? Number(raw.utc_offset_seconds)
      : null,
    fetchedAt: new Date().toISOString(),
    provider: 'open-meteo',
    current: {
      time: cur.time || null,
      tempC: Number.isFinite(Number(cur.temperature_2m)) ? Math.round(Number(cur.temperature_2m)) : null,
      feelsC: Number.isFinite(Number(cur.apparent_temperature))
        ? Math.round(Number(cur.apparent_temperature))
        : null,
      weatherCode: Number.isFinite(Number(cur.weather_code)) ? Number(cur.weather_code) : null,
      windKt: Number.isFinite(Number(cur.wind_speed_10m)) ? Math.round(Number(cur.wind_speed_10m)) : null,
      gustKt: Number.isFinite(Number(cur.wind_gusts_10m)) ? Math.round(Number(cur.wind_gusts_10m)) : null,
      windDirDeg: Number.isFinite(Number(cur.wind_direction_10m))
        ? Math.round(Number(cur.wind_direction_10m))
        : null,
    },
    hourly,
    sunsets,
  };
}

function parseFallbackCoords(searchParams) {
  const rawLat = searchParams.get('lat');
  const rawLon = searchParams.get('lon');
  if (rawLat === null && rawLon === null) {
    return { supplied: false, valid: false };
  }
  const latStr = String(rawLat ?? '').trim();
  const lonStr = String(rawLon ?? '').trim();
  if (!latStr || !lonStr) {
    return { supplied: true, valid: false };
  }
  const lat = Number(latStr);
  const lon = Number(lonStr);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return { supplied: true, valid: false };
  }
  return { supplied: true, valid: true, lat, lon };
}

export async function onRequestGet(context) {
  const { cors, rejected } = rejectIfDisallowedOrigin(context.request, context.env, {
    methods: 'GET, OPTIONS',
  });
  if (rejected) return rejected;

  const url = new URL(context.request.url);
  const iataParam = (url.searchParams.get('iata') || '').trim().toUpperCase();
  if (!/^[A-Z]{3,4}$/.test(iataParam)) {
    return jsonResponse({ error: 'Valid airport IATA/ICAO code is required.' }, 400, {}, cors);
  }

  const staticAirport = findAirportByCode(iataParam);
  let airport = staticAirport;
  if (!airport) {
    const coords = parseFallbackCoords(url.searchParams);
    if (coords.supplied && !coords.valid) {
      return jsonResponse({ error: 'Valid lat/lon coordinates are required.' }, 400, {}, cors);
    }
    if (coords.valid) {
      airport = { iata: iataParam, lat: coords.lat, lon: coords.lon };
    } else {
      return jsonResponse({ error: `Unknown airport code: ${iataParam}` }, 404, {}, cors);
    }
  }

  const edgeCache = getEdgeCache(context.env);
  const cacheQuery = staticAirport
    ? `iata=${encodeURIComponent(airport.iata)}`
    : `iata=${encodeURIComponent(airport.iata)}&lat=${airport.lat.toFixed(2)}&lon=${airport.lon.toFixed(2)}`;
  const canonicalCacheReq = new Request(
    `${url.origin}/__cache/v1/destination-weather?${cacheQuery}`
  );
  const cachedRes = await matchEdgeCache(edgeCache, canonicalCacheReq);
  if (cachedRes) {
    return respondFromCached(cachedRes, cors, SHARED_CACHE_CONTROL);
  }

  const fetchFn = context.env?.FETCH_FN || fetch;
  const params = new URLSearchParams({
    latitude: airport.lat.toFixed(4),
    longitude: airport.lon.toFixed(4),
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m',
    hourly: 'temperature_2m,apparent_temperature,precipitation_probability,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,visibility',
    daily: 'sunset',
    wind_speed_unit: 'kn',
    timezone: 'auto',
    forecast_days: '2',
  });
  const upstreamUrl = `https://api.open-meteo.com/v1/forecast?${params.toString()}`;

  try {
    const res = await fetchWithTimeout(upstreamUrl, fetchFn, WEATHER_TIMEOUT_MS);
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return jsonResponse({ ok: false, error: `Weather upstream HTTP ${res.status}` }, 502, {}, cors);
    }
    const raw = await res.json();
    const weather = normalizeOpenMeteoPayload(raw, airport);
    if (!weather) {
      return jsonResponse({ ok: false, error: 'Malformed weather upstream response' }, 502, {}, cors);
    }
    const payload = { ok: true, weather };
    if (edgeCache) {
      const cacheable = new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=900',
        },
      });
      await storeEdgeCache(edgeCache, canonicalCacheReq, cacheable, context);
    }
    return jsonResponse(payload, 200, { 'Cache-Control': SHARED_CACHE_CONTROL }, cors);
  } catch {
    return jsonResponse({ ok: false, error: 'Destination weather temporarily unavailable' }, 503, {}, cors);
  }
}

export function onRequest(context) {
  return methodNotAllowedResponse(context?.request, context?.env, 'GET, OPTIONS');
}
