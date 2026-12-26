import { greatCirclePath, initialBearingDeg } from './geoMath.js';

/**
 * Single-responsibility parser & Safari Bookmarklet generator for United Airlines
 * free inflight Wi-Fi portals (unitedwifi.com + Panasonic avionics telemetry).
 *
 * Supported payloads:
 * 1) https://www.unitedwifi.com/portal/r/getAllSessionData
 * 2) https://services.inflightpanasonic.aero/inflight/services/flightdata/v1/flightdata
 * 3) Compact bridge payload encoded in URL hash: #inflight=<base64url>
 */

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseMinutes(val) {
  const num = toFiniteNumber(val);
  if (num !== null) return Math.round(num);
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const hm = trimmed.match(/(\d+)\s*h\s*(\d+)?\s*m?/i);
    if (hm) return Number(hm[1]) * 60 + Number(hm[2] || 0);
    const mOnly = trimmed.match(/^(\d+)\s*m(?:in)?$/i);
    if (mOnly) return Number(mOnly[1]);
    const colon = trimmed.match(/^(\d{1,2}):(\d{2})$/);
    if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
  }
  return null;
}

function sanitizeIataCode(raw) {
  const s = String(raw || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : null;
}

function sanitizeUnitedFlightCode(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().toUpperCase();
  const match = s.match(/^(?:UAL|UA)?\s*-?\s*0*([1-9][0-9]{0,3})$/);
  return match ? `UA${match[1]}` : null;
}

/**
 * Parses either raw JSON string or object from United portal / Panasonic avionics / compact bridge.
 */
export function parseUnitedInflightPayload(input, nowMs = Date.now()) {
  let obj = input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;

  // Handle wrapped bridge format { flifo, panasonic, capturedAt }
  const flifo = obj.flifo || obj.flightInfo || obj.data?.flifo || {};
  const pano = obj.panasonic || obj.flightdata || obj;

  const lat =
    toFiniteNumber(obj.lat) ??
    toFiniteNumber(pano.td_id_fltdata_present_position_latitude) ??
    toFiniteNumber(pano.latitude) ??
    toFiniteNumber(flifo.latitude);

  const lon =
    toFiniteNumber(obj.lon) ??
    toFiniteNumber(pano.td_id_fltdata_present_position_longitude) ??
    toFiniteNumber(pano.longitude) ??
    toFiniteNumber(flifo.longitude);

  const altFt =
    toFiniteNumber(obj.altFt) ??
    toFiniteNumber(pano.td_id_fltdata_altitude) ??
    toFiniteNumber(pano.altitude) ??
    toFiniteNumber(flifo.altitude);

  const groundSpeedKt =
    toFiniteNumber(obj.groundSpeedKt) ??
    toFiniteNumber(pano.td_id_fltdata_ground_speed) ??
    toFiniteNumber(pano.groundSpeed) ??
    toFiniteNumber(flifo.groundSpeed);

  const headingDeg =
    toFiniteNumber(obj.headingDeg) ??
    toFiniteNumber(pano.td_id_fltdata_true_heading) ??
    toFiniteNumber(pano.heading);

  const distanceRemainingNm =
    toFiniteNumber(obj.distanceRemainingNm) ??
    toFiniteNumber(pano.td_id_fltdata_distance_to_destination) ??
    toFiniteNumber(flifo.distanceRemaining);

  const distanceTraveledNm =
    toFiniteNumber(obj.distanceTraveledNm) ??
    toFiniteNumber(pano.td_id_fltdata_distance_from_origin);

  const timeRemainingMin =
    parseMinutes(obj.timeRemainingMin) ??
    parseMinutes(pano.td_id_fltdata_time_to_destination) ??
    parseMinutes(flifo.timeRemainingToDestination) ??
    parseMinutes(flifo.flightTimeRemaining);

  const originIata = sanitizeIataCode(
    obj.originIata || flifo.originAirportCode || flifo.departureAirportCode || flifo.origin
  );

  const destIata = sanitizeIataCode(
    obj.destIata || flifo.destinationAirportCode || flifo.arrivalAirportCode || flifo.destination
  );

  const rawFlightNum = obj.flightCode || flifo.flightNumber || flifo.flightNum || null;
  const flightCode = sanitizeUnitedFlightCode(rawFlightNum);

  const etaIso =
    obj.etaIso ||
    flifo.estimatedArrivalTime ||
    flifo.estimatedArrivalTimeUTC ||
    pano.td_id_fltdata_estimated_arrival_time ||
    null;

  const hasTelemetry =
    (lat !== null && lon !== null) ||
    altFt !== null ||
    groundSpeedKt !== null ||
    timeRemainingMin !== null ||
    Boolean(originIata && destIata);

  if (!hasTelemetry) return null;

  return {
    source: 'UNITED_WIFI',
    capturedAt: obj.capturedAt || new Date(nowMs).toISOString(),
    flightCode,
    originIata,
    destIata,
    lat,
    lon,
    altFt: altFt !== null ? Math.round(altFt) : null,
    groundSpeedKt: groundSpeedKt !== null ? Math.round(groundSpeedKt) : null,
    headingDeg: headingDeg !== null ? Math.round(headingDeg) : null,
    distanceRemainingNm: distanceRemainingNm !== null ? Math.round(distanceRemainingNm) : null,
    distanceTraveledNm: distanceTraveledNm !== null ? Math.round(distanceTraveledNm) : null,
    timeRemainingMin,
    etaIso,
    gate: flifo.arrivalGate || flifo.gate || null,
    aircraftType: flifo.aircraftType || flifo.equipment || null,
  };
}

function hasValidAirportCoords(airport) {
  return Boolean(airport && Number.isFinite(airport.lat) && Number.isFinite(airport.lon));
}

/**
 * Builds a coherent demo United inflight fix strictly on the great-circle midpoint
 * of the target flight's own (origin, destination) pair, falling back atomically
 * to (defaultOrigin, defaultDest) so coordinates and endpoints never mismatch.
 */
export function buildUnitedSampleTelemetry({
  flightCode = 'UA1947',
  origin = null,
  destination = null,
  defaultOrigin = null,
  defaultDest = null,
  altFt = 37000,
  groundSpeedKt = 492,
  timeRemainingMin = 142,
  nowMs = Date.now(),
} = {}) {
  const useTargetRoute = hasValidAirportCoords(origin) && hasValidAirportCoords(destination);
  const routeOrigin = useTargetRoute ? origin : defaultOrigin;
  const routeDest = useTargetRoute ? destination : defaultDest;
  if (!hasValidAirportCoords(routeOrigin) || !hasValidAirportCoords(routeDest)) return null;

  const gcPath = greatCirclePath(routeOrigin, routeDest, 100);
  const midpoint = gcPath[Math.floor((gcPath.length - 1) / 2)] || routeOrigin;
  const headingDeg = Math.round(
    initialBearingDeg(midpoint.lat, midpoint.lon, routeDest.lat, routeDest.lon)
  );

  return parseUnitedInflightPayload(
    {
      flifo: {
        flightNumber: flightCode,
        originAirportCode: routeOrigin.iata,
        destinationAirportCode: routeDest.iata,
        timeRemainingToDestination: timeRemainingMin,
      },
      panasonic: {
        td_id_fltdata_present_position_latitude: midpoint.lat,
        td_id_fltdata_present_position_longitude: midpoint.lon,
        td_id_fltdata_altitude: altFt,
        td_id_fltdata_ground_speed: groundSpeedKt,
        td_id_fltdata_true_heading: headingDeg,
      },
    },
    nowMs
  );
}

export function encodeInflightHashPayload(telemetry) {
  const json = JSON.stringify(telemetry);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const base64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `#inflight=${base64}`;
}

export function decodeInflightHashPayload(hashString, nowMs = Date.now()) {
  if (!hashString || typeof hashString !== 'string') return null;
  const match = hashString.match(/inflight=([A-Za-z0-9_-]+)/);
  if (!match) return null;
  try {
    const padded = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
    return parseUnitedInflightPayload(json, nowMs);
  } catch {
    return null;
  }
}

/**
 * Generates a same-origin Safari Bookmarklet to run on unitedwifi.com.
 * Because it runs inside the unitedwifi.com tab, CORS does not block getAllSessionData.
 */
export function buildUnitedBookmarklet(appOrigin) {
  let safeOrigin = '';
  try {
    const u = new URL(String(appOrigin || '').trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      safeOrigin = u.origin;
    }
  } catch {
    safeOrigin = '';
  }
  const encodedOrigin = JSON.stringify(`${safeOrigin}/#inflight=`);
  const script = `(async()=>{try{const out={capturedAt:new Date().toISOString()};try{const r=await fetch('/portal/r/getAllSessionData',{credentials:'include'});if(r.ok){const d=await r.json();const f=d&&typeof d==='object'?(d.flifo||d.flightInfo||{}):{};out.flifo={flightNumber:f.flightNumber,originAirportCode:f.originAirportCode,destinationAirportCode:f.destinationAirportCode,timeRemainingToDestination:f.timeRemainingToDestination,estimatedArrivalTime:f.estimatedArrivalTime,arrivalGate:f.arrivalGate};}}catch{}try{const p=await fetch('https://services.inflightpanasonic.aero/inflight/services/flightdata/v1/flightdata');if(p.ok){const pd=await p.json();out.panasonic={td_id_fltdata_present_position_latitude:pd.td_id_fltdata_present_position_latitude,td_id_fltdata_present_position_longitude:pd.td_id_fltdata_present_position_longitude,td_id_fltdata_altitude:pd.td_id_fltdata_altitude,td_id_fltdata_ground_speed:pd.td_id_fltdata_ground_speed,td_id_fltdata_true_heading:pd.td_id_fltdata_true_heading,td_id_fltdata_distance_to_destination:pd.td_id_fltdata_distance_to_destination};}}catch{}const b=btoa(unescape(encodeURIComponent(JSON.stringify(out)))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');location.href=${encodedOrigin}+b;}catch(e){alert('United sync error: '+e.message);}})();`;
  return `javascript:${script}`;
}
