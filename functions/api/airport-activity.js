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
import { fetchNearbyAircraft } from './_shared/adsbClient.js';
import { classifyAirportAircraft } from '../../public/js/domain/airportActivityClassifier.js';
import { findAirportByCode, findPrimaryAirport } from '../../public/js/domain/airportLocator.js';

const EDGE_CACHE_CONTROL = 'public, max-age=10, s-maxage=12';

function quantizeRadiusNm(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 25;
  if (n <= 15) return 15;
  if (n <= 30) return 25;
  if (n <= 45) return 40;
  return 60;
}

export function onRequestOptions(context) {
  return optionsResponse(context?.request, context?.env, { methods: 'GET, OPTIONS' });
}

export async function onRequestGet(context) {
  const { cors, rejected } = rejectIfDisallowedOrigin(context.request, context.env, {
    methods: 'GET, OPTIONS',
  });
  if (rejected) return rejected;

  const url = new URL(context.request.url);
  const fetchFn = context.env?.FETCH_FN || fetch;

  const iataParam = (url.searchParams.get('iata') || '').trim();
  if (iataParam.length > 8) {
    return jsonResponse({ error: 'Invalid airport code.' }, 400, {}, cors);
  }

  const rawLat = url.searchParams.get('lat');
  const rawLon = url.searchParams.get('lon');
  const hasCoords = rawLat !== null && rawLat.trim() !== '' && rawLon !== null && rawLon.trim() !== '';
  const latParam = hasCoords ? Number(rawLat) : NaN;
  const lonParam = hasCoords ? Number(rawLon) : NaN;
  const radiusNm = quantizeRadiusNm(url.searchParams.get('radiusNm') || 25);

  let airport = iataParam ? findAirportByCode(iataParam) : null;
  if (
    !airport &&
    !iataParam &&
    Number.isFinite(latParam) &&
    Number.isFinite(lonParam) &&
    latParam >= -90 &&
    latParam <= 90 &&
    lonParam >= -180 &&
    lonParam <= 180
  ) {
    airport = findPrimaryAirport(latParam, lonParam);
  }

  if (!airport) {
    return jsonResponse(
      { error: 'Provide a valid airport ?iata=SFO or coordinates ?lat=...&lon=...' },
      400,
      {},
      cors
    );
  }

  // Canonical PoP edge cache key derived from active zone origin (ignores raw lat/lon precision & junk params)
  const edgeCache = getEdgeCache(context.env);
  const canonicalCacheReq = new Request(
    `${url.origin}/__cache/v1/airport-activity?iata=${airport.iata}&radiusNm=${radiusNm}`
  );
  const cachedRes = await matchEdgeCache(edgeCache, canonicalCacheReq);
  if (cachedRes) {
    return respondFromCached(cachedRes, cors, EDGE_CACHE_CONTROL);
  }

  const upstream = await fetchNearbyAircraft(airport.lat, airport.lon, radiusNm, fetchFn);
  const classified = classifyAirportAircraft(upstream.aircraft, airport);
  const isHealthy = upstream.provider !== 'unavailable' && !upstream.error;

  const payload = {
    ok: true,
    provider: upstream.provider,
    cached: upstream.cached,
    fetchedAt: upstream.fetchedAt,
    error: upstream.error || null,
    ...classified,
  };

  if (edgeCache && isHealthy) {
    const cacheable = new Response(JSON.stringify({ ...payload, cached: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=12',
      },
    });
    await storeEdgeCache(edgeCache, canonicalCacheReq, cacheable, context);
  }

  return jsonResponse(
    payload,
    200,
    { 'Cache-Control': isHealthy ? EDGE_CACHE_CONTROL : 'no-store' },
    cors
  );
}

export function onRequest(context) {
  return methodNotAllowedResponse(context?.request, context?.env, 'GET, OPTIONS');
}
