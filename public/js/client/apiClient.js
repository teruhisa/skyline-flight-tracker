/**
 * Thin HTTP client for Cloudflare Pages Functions (/api/*).
 */

async function parseJsonResponse(res, fallbackMessage) {
  let data = null;
  try {
    const text = await res.text();
    if (text) data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(data?.error || `${fallbackMessage} (HTTP ${res.status})`);
  }
  if (!data || typeof data !== 'object') {
    throw new Error(`${fallbackMessage} (invalid JSON response)`);
  }
  return data;
}

export async function fetchRuntimeConfig() {
  try {
    const res = await fetch('/api/config');
    if (!res.ok) return { keylessMode: true, googleClientId: '', hasServerScheduleKeys: false };
    const data = await res.json();
    return data && typeof data === 'object'
      ? data
      : { keylessMode: true, googleClientId: '', hasServerScheduleKeys: false };
  } catch {
    return { keylessMode: true, googleClientId: '', hasServerScheduleKeys: false };
  }
}

export async function fetchAirportActivity(airport, radiusNm = 25, options = {}) {
  const params = new URLSearchParams({ radiusNm: String(radiusNm) });
  if (airport?.iata) params.set('iata', airport.iata);
  else if (airport?.lat !== undefined && airport?.lon !== undefined) {
    params.set('lat', String(airport.lat));
    params.set('lon', String(airport.lon));
  }

  const headers = {};
  if (options?.provider === 'airlabs') {
    params.set('provider', 'airlabs');
    if (options.airlabsKey?.trim()) {
      headers['X-Airlabs-Key'] = options.airlabsKey.trim();
    }
  }

  const res = await fetch(`/api/airport-activity?${params.toString()}`, { headers });
  return parseJsonResponse(res, 'Failed to load airport activity');
}

export async function lookupFlight(code, date, settings = {}, context = {}) {
  const params = new URLSearchParams({ code: code.trim() });
  if (date) params.set('date', date);
  if (context.airportIata) params.set('airport', context.airportIata);
  if (context.phase) params.set('phase', context.phase);
  if (context.holdingShort) params.set('holdingShort', '1');
  if (context.preview) params.set('preview', '1');

  const headers = {};
  if (settings.aviationstackKey) headers['X-Aviationstack-Key'] = settings.aviationstackKey.trim();
  if (settings.airlabsKey) headers['X-Airlabs-Key'] = settings.airlabsKey.trim();

  const res = await fetch(`/api/flight-lookup?${params.toString()}`, { headers });
  return parseJsonResponse(res, 'Flight lookup failed');
}

export async function fetchFlightsFromIcsUrl(icsUrl, includePast = false) {
  const res = await fetch('/api/calendar-ics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: String(icsUrl || '').trim(),
      includePast: Boolean(includePast),
    }),
  });
  const data = await parseJsonResponse(res, 'Calendar feed import failed');
  return Array.isArray(data.flights) ? data.flights : [];
}

export async function fetchDestinationWeather(iata, coords = null) {
  const clean = String(iata || '').trim().toUpperCase();
  if (!clean) return null;
  const params = new URLSearchParams({ iata: clean });
  const hasLat = coords?.lat !== null && coords?.lat !== undefined && coords?.lat !== '';
  const hasLon = coords?.lon !== null && coords?.lon !== undefined && coords?.lon !== '';
  if (hasLat && hasLon) {
    const lat = Number(coords.lat);
    const lon = Number(coords.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      params.set('lat', lat.toFixed(4));
      params.set('lon', lon.toFixed(4));
    }
  }
  const res = await fetch(`/api/destination-weather?${params.toString()}`);
  const data = await parseJsonResponse(res, 'Destination weather lookup failed');
  return data.weather || null;
}

export async function fetchAirportAtis(airport) {
  const icao = String(airport?.icao || '').trim().toUpperCase();
  const iata = String(airport?.iata || '').trim().toUpperCase();
  if (!icao && !iata) return null;
  const params = new URLSearchParams();
  if (icao) params.set('icao', icao);
  else params.set('iata', iata);
  const res = await fetch(`/api/atis?${params.toString()}`);
  return parseJsonResponse(res, 'FAA D-ATIS lookup failed');
}
