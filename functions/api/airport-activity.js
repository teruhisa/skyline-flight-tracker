import { jsonResponse, optionsResponse } from './_shared/cors.js';
import { fetchNearbyAircraft } from './_shared/adsbClient.js';
import { classifyAirportAircraft } from '../../public/js/domain/airportActivityClassifier.js';
import { findAirportByCode, findPrimaryAirport } from '../../public/js/domain/airportLocator.js';

export function onRequestOptions() {
  return optionsResponse();
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const fetchFn = context.env?.FETCH_FN || fetch;

  const iataParam = (url.searchParams.get('iata') || '').trim();
  const rawLat = url.searchParams.get('lat');
  const rawLon = url.searchParams.get('lon');
  const hasCoords = rawLat !== null && rawLat.trim() !== '' && rawLon !== null && rawLon.trim() !== '';
  const latParam = hasCoords ? Number(rawLat) : NaN;
  const lonParam = hasCoords ? Number(rawLon) : NaN;
  const radiusNm = Number(url.searchParams.get('radiusNm') || 25);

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
      400
    );
  }

  const upstream = await fetchNearbyAircraft(airport.lat, airport.lon, radiusNm, fetchFn);
  const classified = classifyAirportAircraft(upstream.aircraft, airport);

  return jsonResponse({
    ok: true,
    provider: upstream.provider,
    cached: upstream.cached,
    fetchedAt: upstream.fetchedAt,
    error: upstream.error || null,
    ...classified,
  });
}
