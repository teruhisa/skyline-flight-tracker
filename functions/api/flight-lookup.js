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
import { fetchLiveAircraftByCallsigns, fetchRouteByCallsigns } from './_shared/adsbClient.js';
import { fetchOptionalSchedule } from './_shared/scheduleClient.js';
import {
  isFlightDateWithinLiveWindow,
  normalizeFlightDate,
  parseFlightCode,
} from '../../public/js/domain/flightCodeParser.js';
import { normalizeAdsbAircraft } from '../../public/js/domain/airportActivityClassifier.js';
import { resolveAuthoritativeRoute } from '../../public/js/domain/routeValidator.js';

const ALLOWED_PHASES = new Set(['taking_off', 'taxiing', 'approaching', 'ground', 'overflight']);
const SHARED_CACHE_CONTROL = 'public, max-age=15, s-maxage=20';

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

  const codeParam = (url.searchParams.get('code') || '').trim();
  const dateParam = (url.searchParams.get('date') || '').trim();
  const contextAirportRaw = (url.searchParams.get('airport') || '').trim().toUpperCase();
  const contextPhaseRaw = (url.searchParams.get('phase') || '').trim().toLowerCase();
  const isPreview = url.searchParams.get('preview') === '1';

  if (codeParam.length > 16 || dateParam.length > 16 || contextAirportRaw.length > 8) {
    return jsonResponse({ error: 'Invalid query parameter length.' }, 400, {}, cors);
  }

  const parsed = parseFlightCode(codeParam);
  if (!parsed) {
    return jsonResponse(
      { error: 'Invalid flight code. Examples: UA1947, JL01, DL405.' },
      400,
      {},
      cors
    );
  }

  const contextAirport = /^[A-Z]{3,4}$/.test(contextAirportRaw) ? contextAirportRaw : null;
  const contextPhase = ALLOWED_PHASES.has(contextPhaseRaw) ? contextPhaseRaw : null;
  const contextHoldingShort =
    url.searchParams.get('holdingShort') === '1' && contextPhase === 'taxiing';
  const flightDate = normalizeFlightDate(dateParam);

  const clientAvKey = (context.request.headers.get('X-Aviationstack-Key') || '').trim();
  const clientAirlabsKey = (context.request.headers.get('X-Airlabs-Key') || '').trim();
  const hasByokKeys = Boolean(clientAvKey || clientAirlabsKey);

  const aviationstackKey = clientAvKey || (context.env?.AVIATIONSTACK_KEY || '').trim();
  const airlabsKey = clientAirlabsKey || (context.env?.AIRLABS_KEY || '').trim();
  const usesAnyScheduleKey = Boolean(aviationstackKey || airlabsKey);

  // Bypass PoP cache ONLY when client sends personal BYOK headers (zero cross-user leakage);
  // cache shared keyless and server-key responses under active zone origin to protect quota.
  const edgeCache = !hasByokKeys ? getEdgeCache(context.env) : null;
  const canonicalCacheReq = new Request(
    `${url.origin}/__cache/v1/flight-lookup?code=${encodeURIComponent(parsed.iataCode)}&date=${encodeURIComponent(flightDate)}&airport=${contextAirport || ''}&phase=${contextPhase || ''}&holdingShort=${contextHoldingShort ? '1' : '0'}&preview=${isPreview ? '1' : '0'}`
  );
  const cachedRes = await matchEdgeCache(edgeCache, canonicalCacheReq);
  if (cachedRes) {
    return respondFromCached(cachedRes, cors, SHARED_CACHE_CONTROL);
  }

  // Skip live ADS-B transponder lookup for preview=1 OR flights more than ±1 day from today
  const envNow = context.env?.NOW_MS;
  const nowMs =
    envNow !== undefined && envNow !== null && envNow !== '' && Number.isFinite(Number(envNow))
      ? Number(envNow)
      : Date.now();
  const isWithinLiveWindow = isFlightDateWithinLiveWindow(flightDate, nowMs);
  const skipLiveAdsb = isPreview || !isWithinLiveWindow;

  const [route, liveRaw, schedule] = await Promise.all([
    fetchRouteByCallsigns(parsed.callsignCandidates, fetchFn),
    skipLiveAdsb ? Promise.resolve(null) : fetchLiveAircraftByCallsigns(parsed.callsignCandidates, fetchFn),
    usesAnyScheduleKey
      ? fetchOptionalSchedule(
          {
            iataCode: parsed.iataCode,
            icaoCode: parsed.icaoCode,
            date: flightDate,
            aviationstackKey,
            airlabsKey,
            airportIata: contextAirport,
            phase: contextPhase,
            holdingShort: contextHoldingShort,
            nowMs,
          },
          fetchFn
        )
      : Promise.resolve(null),
  ]);

  const normalizedLive = liveRaw?.raw ? normalizeAdsbAircraft(liveRaw.raw) : null;
  const liveAdsb = normalizedLive
    ? { ...normalizedLive, provider: liveRaw.provider, updatedAt: liveRaw.fetchedAt }
    : null;

  const resolved = resolveAuthoritativeRoute({
    staticRoute: route,
    schedule,
    liveAdsb,
    context: {
      airportIata: contextAirport,
      phase: contextPhase,
      holdingShort: contextHoldingShort,
    },
  });

  const effectiveSchedule = resolved.scheduleValid === false ? null : schedule;
  const effectiveLiveAdsb = isWithinLiveWindow
    ? liveAdsb || effectiveSchedule?.livePosition || null
    : null;

  const payload = {
    ok: true,
    flight: {
      id: `flt_${parsed.iataCode}_${flightDate}`,
      flightCode: parsed.iataCode,
      icaoCode: parsed.icaoCode,
      airlineName: route?.airlineName || parsed.airlineName,
      isUnited: parsed.isUnited,
      date: flightDate,
      origin: resolved.origin,
      destination: resolved.destination,
      routeStatus: resolved.routeStatus,
      routeNote: resolved.routeNote,
      rejectedRoute: resolved.rejectedRoute,
      departureIso: effectiveSchedule?.departureTime || null,
      arrivalIso: effectiveSchedule?.arrivalTime || null,
      liveAdsb: effectiveLiveAdsb,
      schedule: effectiveSchedule,
    },
    sources: {
      route: resolved.routeSource,
      live: effectiveLiveAdsb?.provider || null,
      schedule: effectiveSchedule?.provider || null,
    },
  };

  if (edgeCache) {
    const ttl = usesAnyScheduleKey ? 60 : 20;
    const cacheable = new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${ttl}`,
      },
    });
    await storeEdgeCache(edgeCache, canonicalCacheReq, cacheable, context);
  }

  return jsonResponse(
    payload,
    200,
    {
      'Cache-Control': hasByokKeys ? 'private, no-store' : SHARED_CACHE_CONTROL,
    },
    cors
  );
}

export function onRequest(context) {
  return methodNotAllowedResponse(context?.request, context?.env, 'GET, OPTIONS');
}
