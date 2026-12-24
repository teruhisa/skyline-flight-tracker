import { jsonResponse, optionsResponse } from './_shared/cors.js';
import { fetchLiveAircraftByCallsigns, fetchRouteByCallsigns } from './_shared/adsbClient.js';
import { fetchOptionalSchedule } from './_shared/scheduleClient.js';
import { parseFlightCode, normalizeFlightDate } from '../../public/js/domain/flightCodeParser.js';
import { normalizeAdsbAircraft } from '../../public/js/domain/airportActivityClassifier.js';
import { resolveAuthoritativeRoute } from '../../public/js/domain/routeValidator.js';

export function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const fetchFn = context.env?.FETCH_FN || fetch;

  const codeParam = url.searchParams.get('code') || '';
  const dateParam = url.searchParams.get('date') || '';
  const contextAirport = (url.searchParams.get('airport') || '').trim().toUpperCase() || null;
  const contextPhase = (url.searchParams.get('phase') || '').trim().toLowerCase() || null;

  const parsed = parseFlightCode(codeParam);
  if (!parsed) {
    return jsonResponse(
      { error: 'Invalid flight code. Examples: UA1947, JL01, DL405.' },
      400
    );
  }

  const flightDate = normalizeFlightDate(dateParam);
  const aviationstackKey =
    context.request.headers.get('X-Aviationstack-Key') || context.env?.AVIATIONSTACK_KEY || '';
  const airlabsKey =
    context.request.headers.get('X-Airlabs-Key') || context.env?.AIRLABS_KEY || '';

  const [route, liveRaw, schedule] = await Promise.all([
    fetchRouteByCallsigns(parsed.callsignCandidates, fetchFn),
    fetchLiveAircraftByCallsigns(parsed.callsignCandidates, fetchFn),
    fetchOptionalSchedule(
      {
        iataCode: parsed.iataCode,
        icaoCode: parsed.icaoCode,
        date: flightDate,
        aviationstackKey,
        airlabsKey,
      },
      fetchFn
    ),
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
    },
  });

  return jsonResponse({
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
      departureIso: schedule?.departureTime || null,
      arrivalIso: schedule?.arrivalTime || null,
      liveAdsb,
      schedule,
    },
    sources: {
      route: resolved.routeSource,
      live: liveRaw?.provider || null,
      schedule: schedule?.provider || null,
    },
  });
}
