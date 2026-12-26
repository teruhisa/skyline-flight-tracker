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
import { fetchNearbyAircraft, fetchNearbyAircraftFromAirlabs } from './_shared/adsbClient.js';
import { classifyAirportAircraft } from '../../public/js/domain/airportActivityClassifier.js';
import { findAirportByCode, findPrimaryAirport } from '../../public/js/domain/airportLocator.js';
import {
  isKnownArrivalAircraft,
  mergeKnownArrivalObject,
  recordArrivingAircraft,
  serializeKnownArrivalMap,
} from '../../public/js/domain/towerHandoffTracker.js';

const EDGE_CACHE_CONTROL = 'public, max-age=12, s-maxage=15';
const STALE_FALLBACK_TTL_SEC = 90;
const RECENT_ARRIVALS_TTL_SEC = 20 * 60;
const recentArrivalsByAirport = new Map();

export function clearRecentArrivalsCache() {
  recentArrivalsByAirport.clear();
}

function getOrCreateArrivalMap(iata, nowMs) {
  let map = recentArrivalsByAirport.get(iata);
  if (!map) {
    map = new Map();
    recentArrivalsByAirport.set(iata, map);
  } else {
    mergeKnownArrivalObject(map, null, nowMs);
  }
  return map;
}

function applyRecentArrivalsToActivity(classified, arrivalMap, nowMs) {
  if (!classified || !Array.isArray(classified.taxiing) || !arrivalMap?.size) {
    return classified;
  }
  const keptTaxiing = [];
  const arrivedTaxi = [];
  for (const ac of classified.taxiing) {
    if (ac.isArrivingTaxi || isKnownArrivalAircraft(ac, arrivalMap, nowMs)) {
      arrivedTaxi.push({ ...ac, phase: 'ground', isArrivingTaxi: true });
    } else {
      keptTaxiing.push(ac);
    }
  }
  if (!arrivedTaxi.length) return classified;
  const ground = [...arrivedTaxi, ...(classified.ground || [])].sort(
    (a, b) => a.distanceNm - b.distanceNm
  );
  const active =
    (classified.takingOff?.length || 0) +
    keptTaxiing.length +
    (classified.approaching?.length || 0);
  return {
    ...classified,
    taxiing: keptTaxiing,
    ground,
    counts: {
      takingOff: classified.takingOff?.length || 0,
      taxiing: keptTaxiing.length,
      ground: ground.length,
      approaching: classified.approaching?.length || 0,
      overflight: classified.overflight?.length || 0,
      active,
      total: active + ground.length + (classified.overflight?.length || 0),
    },
  };
}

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
  const providerParam = (url.searchParams.get('provider') || '').trim().toLowerCase();
  const useAirlabs = providerParam === 'airlabs';
  const clientAirlabsKey = (context.request.headers.get('X-Airlabs-Key') || '').trim();
  const serverAirlabsKey = (context.env?.AIRLABS_KEY || '').trim();
  const airlabsKey = clientAirlabsKey || serverAirlabsKey;
  const hasByokKey = Boolean(clientAirlabsKey);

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

  if (useAirlabs && !airlabsKey) {
    return jsonResponse(
      { error: 'Add an AirLabs API key in Settings to use AirLabs live radar.' },
      400,
      { 'Cache-Control': 'no-store' },
      cors
    );
  }

  // Bypass PoP cache when a client passes a personal BYOK AirLabs key (zero cross-user leakage);
  // cache free ADS-B (12s) and shared server-key AirLabs (30s) under active zone origin.
  const edgeCache = useAirlabs && hasByokKey ? null : getEdgeCache(context.env);
  const cacheProviderTag = useAirlabs ? '&provider=airlabs' : '';
  const canonicalCacheReq = new Request(
    `${url.origin}/__cache/v1/airport-activity?iata=${airport.iata}&radiusNm=${radiusNm}${cacheProviderTag}`
  );
  const staleCacheReq = !useAirlabs
    ? new Request(
        `${url.origin}/__cache/v1/airport-activity-stale?iata=${airport.iata}&radiusNm=${radiusNm}`
      )
    : null;
  const cacheControlHeader = useAirlabs
    ? hasByokKey
      ? 'private, no-store'
      : 'public, max-age=25, s-maxage=30'
    : EDGE_CACHE_CONTROL;

  const cachedRes = await matchEdgeCache(edgeCache, canonicalCacheReq);
  if (cachedRes) {
    return respondFromCached(cachedRes, cors, cacheControlHeader);
  }

  const upstream = useAirlabs
    ? await fetchNearbyAircraftFromAirlabs(airport.lat, airport.lon, radiusNm, airlabsKey, fetchFn)
    : await fetchNearbyAircraft(airport.lat, airport.lon, radiusNm, fetchFn);
  const nowMs = Date.now();
  let classified = classifyAirportAircraft(upstream.aircraft, airport);
  const isHealthy = upstream.provider !== 'unavailable' && !upstream.error;

  // Track recently approaching aircraft per airport (isolate-local + PoP edge cache, never for BYOK)
  // so arriving flights that touch down and taxi in stay out of DEP queue even after client reload.
  let recentArrivals = {};
  const trackSharedArrivals = !(useAirlabs && hasByokKey);
  if (isHealthy && trackSharedArrivals) {
    const arrivalMap = getOrCreateArrivalMap(airport.iata, nowMs);
    const arrivalsCacheReq = edgeCache
      ? new Request(`${url.origin}/__cache/v1/recent-arrivals?iata=${airport.iata}`)
      : null;
    if (arrivalsCacheReq) {
      const cachedArrRes = await matchEdgeCache(edgeCache, arrivalsCacheReq);
      if (cachedArrRes) {
        const cachedArrJson = await cachedArrRes.json().catch(() => null);
        mergeKnownArrivalObject(arrivalMap, cachedArrJson, nowMs);
      }
    }
    const hadApproaching = Boolean(classified.approaching?.length);
    if (hadApproaching) {
      recordArrivingAircraft(arrivalMap, classified.approaching, nowMs);
    }
    classified = applyRecentArrivalsToActivity(classified, arrivalMap, nowMs);
    recentArrivals = serializeKnownArrivalMap(arrivalMap, nowMs);
    if (arrivalsCacheReq && hadApproaching) {
      const arrivalsRes = new Response(JSON.stringify(recentArrivals), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${RECENT_ARRIVALS_TTL_SEC}`,
        },
      });
      await storeEdgeCache(edgeCache, arrivalsCacheReq, arrivalsRes, context);
    }
  }

  // Stale-if-error PoP fallback: if free ADS-B briefly throttles, serve last healthy <90s snapshot
  if (!isHealthy && edgeCache && staleCacheReq) {
    const staleRes = await matchEdgeCache(edgeCache, staleCacheReq);
    if (staleRes) {
      return respondFromCached(staleRes, cors, 'no-store');
    }
  }

  const payload = {
    ok: true,
    provider: upstream.provider,
    cached: upstream.cached,
    fetchedAt: upstream.fetchedAt,
    error: upstream.error || null,
    recentArrivals,
    ...classified,
  };

  if (edgeCache && isHealthy) {
    const ttl = useAirlabs ? 30 : 15;
    const cachedBody = JSON.stringify({ ...payload, cached: true });
    const cacheable = new Response(cachedBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${ttl}`,
      },
    });
    await storeEdgeCache(edgeCache, canonicalCacheReq, cacheable, context);
    if (staleCacheReq) {
      const staleCopy = new Response(cachedBody, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${STALE_FALLBACK_TTL_SEC}`,
        },
      });
      await storeEdgeCache(edgeCache, staleCacheReq, staleCopy, context);
    }
  }

  return jsonResponse(
    payload,
    200,
    { 'Cache-Control': isHealthy ? cacheControlHeader : 'no-store' },
    cors
  );
}

export function onRequest(context) {
  return methodNotAllowedResponse(context?.request, context?.env, 'GET, OPTIONS');
}
