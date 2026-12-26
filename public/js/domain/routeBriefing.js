import { AIRPORT_RUNWAYS } from '../data/runways.js';
import { formatClockInTimeZone } from './airportTimezone.js';
import { isFlightDateWithinLiveWindow } from './flightCodeParser.js';
import { haversineNm } from './geoMath.js';

/**
 * Single-responsibility travel-savvy Route Briefing domain service (D2-C Time-Indexed Arrival Rail).
 * Combines airframe specs, arrival airport ops/transit intelligence, and landing-window weather
 * into a deterministic, offline-safe view model.
 */

const A220_300_SPEC = Object.freeze({ model: 'A220-300', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.2k ft cabin', cruise: 'M0.80', comfort: '2-3 cabin · Huge windows & bins' });
const A220_100_SPEC = Object.freeze({ model: 'A220-100', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.2k ft cabin', cruise: 'M0.80', comfort: '2-3 cabin · Huge windows & bins' });

export const AIRCRAFT_SPECS = Object.freeze({
  B789: { model: 'B787-9 Dreamliner', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '6k ft cabin', cruise: 'M0.85', comfort: '2-aisle · Low jet-lag cabin' },
  B788: { model: 'B787-8 Dreamliner', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '6k ft cabin', cruise: 'M0.85', comfort: '2-aisle · Low jet-lag cabin' },
  B78X: { model: 'B787-10 Dreamliner', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '6k ft cabin', cruise: 'M0.85', comfort: '2-aisle · Low jet-lag cabin' },
  B77W: { model: 'B777-300ER', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7.5k ft cabin', cruise: 'M0.84', comfort: 'Long-haul twin · High capacity' },
  B772: { model: 'B777-200ER', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7.5k ft cabin', cruise: 'M0.84', comfort: '2-aisle · Long-haul widebody' },
  B77L: { model: 'B777-200LR', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7.5k ft cabin', cruise: 'M0.84', comfort: 'Ultra-long-range widebody' },
  B763: { model: 'B767-300ER', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7.8k ft cabin', cruise: 'M0.80', comfort: '2-3-2 cabin · Fewer middle seats' },
  B764: { model: 'B767-400ER', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7.8k ft cabin', cruise: 'M0.80', comfort: '2-3-2 cabin · Fewer middle seats' },
  B744: { model: 'B747-400', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7.5k ft cabin', cruise: 'M0.85', comfort: 'Double-deck quadjet' },
  B748: { model: 'B747-8i', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7k ft cabin', cruise: 'M0.86', comfort: 'Double-deck flagship' },
  B752: { model: 'B757-200', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.80', comfort: 'High-climb transcon narrowbody' },
  B753: { model: 'B757-300', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.80', comfort: 'High-capacity single-aisle' },
  B737: { model: 'B737-700', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.78', comfort: '3-3 cabin · Fast boarding' },
  B738: { model: 'B737-800', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.79', comfort: '3-3 cabin · Short/mid-haul' },
  B739: { model: 'B737-900ER', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.79', comfort: '3-3 cabin · Full overhead bins' },
  B38M: { model: 'B737 MAX 8', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.4k ft cabin', cruise: 'M0.79', comfort: 'Quieter engines · Large Space Bins' },
  B39M: { model: 'B737 MAX 9', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.4k ft cabin', cruise: 'M0.79', comfort: 'Quieter engines · Large Space Bins' },
  A359: { model: 'A350-900', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '6k ft cabin', cruise: 'M0.85', comfort: 'Ultra-quiet · Low jet-lag cabin' },
  A35K: { model: 'A350-1000', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '6k ft cabin', cruise: 'M0.85', comfort: 'Ultra-quiet · Flagship widebody' },
  A388: { model: 'A380-800', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '6.5k ft cabin', cruise: 'M0.85', comfort: 'Double-deck · Whisper-quiet ride' },
  A339: { model: 'A330-900neo', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7k ft cabin', cruise: 'M0.82', comfort: '2-4-2 cabin · Modern Airspace bins' },
  A333: { model: 'A330-300', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7.5k ft cabin', cruise: 'M0.82', comfort: '2-4-2 cabin · Great pair seats' },
  A332: { model: 'A330-200', bodyClass: 'WIDEBODY', isWidebody: true, cabinAlt: '7.5k ft cabin', cruise: 'M0.82', comfort: '2-4-2 cabin · Long-haul twin' },
  A321: { model: 'A321', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.6k ft cabin', cruise: 'M0.78', comfort: '18" wider cabin · Single-aisle' },
  A21N: { model: 'A321neo', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.3k ft cabin', cruise: 'M0.79', comfort: 'Quiet neo · XL overhead bins' },
  A320: { model: 'A320', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.6k ft cabin', cruise: 'M0.78', comfort: '18" wider cabin · 3-3 layout' },
  A20N: { model: 'A320neo', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.3k ft cabin', cruise: 'M0.79', comfort: 'Quiet neo · 18" seats' },
  A319: { model: 'A319', bodyClass: 'NARROWBODY', isWidebody: false, cabinAlt: '7.6k ft cabin', cruise: 'M0.78', comfort: 'Compact · Quick deplaning' },
  BCS3: A220_300_SPEC,
  BCS1: A220_100_SPEC,
  A223: A220_300_SPEC,
  A221: A220_100_SPEC,
  E75L: { model: 'Embraer E175', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.78', comfort: '2-2 layout · No middle seats' },
  E75S: { model: 'Embraer E175', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.78', comfort: '2-2 layout · No middle seats' },
  E170: { model: 'Embraer E170', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.78', comfort: '2-2 layout · No middle seats' },
  E175: { model: 'Embraer E175', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.78', comfort: '2-2 layout · No middle seats' },
  E190: { model: 'Embraer E190', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.78', comfort: '2-2 layout · No middle seats' },
  E195: { model: 'Embraer E195', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '7.8k ft cabin', cruise: 'M0.78', comfort: '2-2 layout · No middle seats' },
  E145: { model: 'Embraer ERJ-145', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: 'M0.78', comfort: '1-2 layout · Compact regional jet' },
  E135: { model: 'Embraer ERJ-135', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: 'M0.78', comfort: '1-2 layout · Compact regional jet' },
  CRJ9: { model: 'CRJ-900', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: 'M0.78', comfort: '2-2 regional · Gate-check rollaboards' },
  CRJ7: { model: 'CRJ-700', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: 'M0.78', comfort: '2-2 regional · Gate-check rollaboards' },
  CRJ2: { model: 'CRJ-200', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: 'M0.74', comfort: 'Compact regional · Tight overhead bins' },
  CRJX: { model: 'CRJ-1000', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: 'M0.78', comfort: '2-2 regional jet' },
  DH8D: { model: 'Dash 8 Q400', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: '360 kt', comfort: 'Turboprop · Fast short-hop turnaround' },
  AT76: { model: 'ATR 72-600', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: '275 kt', comfort: 'Regional turboprop · Short-haul' },
  AT72: { model: 'ATR 72', bodyClass: 'REGIONAL', isWidebody: false, cabinAlt: '8k ft cabin', cruise: '275 kt', comfort: 'Regional turboprop · Short-haul' },
});

const REGIONAL_CARRIER_PREFIXES = new Set([
  'OO', 'SKW', // SkyWest
  'QX', 'QXE', // Horizon Air
  'YX', 'RPA', // Republic Airways
  'MQ', 'ENY', // Envoy Air
  '9E', 'EDV', // Endeavor Air
  'OH', 'JIA', // PSA Airlines
  'YV', 'ASH', // Mesa Airlines
  'ZW', 'AWI', // Air Wisconsin
  'G7', 'GJS', // GoJet
  'PT', 'PDT', // Piedmont
  'C5', 'UCA', // CommuteAir
  'QK', 'JZA', // Jazz Aviation
  'WA', 'KLC', // KLM Cityhopper
  'CL', 'CLH', // Lufthansa CityLine
  'EN', 'DLA', // Air Dolomiti
  'A5', 'HOP', // Air France HOP
  'JLJ', 'AKX', 'IBX', // Japan regional feeders
]);

const REGIONAL_AIRCRAFT_RE = /^(E75[LS]?|E1[3479][05]|CRJ[279X]|DH8[A-D]|AT[47][2356]|SF34|E120)$/;

/**
 * Classifies whether a flight is operated as a regional jet / regional feeder
 * versus a major mainline commercial airline.
 */
export function isRegionalFlight({ iataCode = '', icaoCode = '', callsign = '', aircraftType = '' } = {}) {
  const typeClean = String(aircraftType || '').trim().toUpperCase();
  if (typeClean && (AIRCRAFT_SPECS[typeClean]?.bodyClass === 'REGIONAL' || REGIONAL_AIRCRAFT_RE.test(typeClean))) {
    return true;
  }
  const codes = [iataCode, icaoCode, callsign]
    .map((c) => String(c || '').trim().toUpperCase())
    .filter(Boolean);
  for (const c of codes) {
    const m3 = c.match(/^([A-Z]{3})\d/);
    if (m3 && REGIONAL_CARRIER_PREFIXES.has(m3[1])) return true;
    const m2 = c.match(/^([A-Z0-9]{2})\d/);
    if (m2 && REGIONAL_CARRIER_PREFIXES.has(m2[1])) return true;
  }
  return false;
}

export const AIRPORT_ARRIVAL_GUIDES = Object.freeze({
  SFO: { taxiEstMin: 10, transitShort: 'BART · 30m downtown SF', cityMin: 30 },
  SJC: { taxiEstMin: 6, transitShort: 'VTA / Rideshare · 12m downtown', cityMin: 15 },
  OAK: { taxiEstMin: 7, transitShort: 'BART Connector · 25m SF', cityMin: 25 },
  LAX: { taxiEstMin: 13, transitShort: 'LAX-it / FlyAway · 35m city', cityMin: 35 },
  SAN: { taxiEstMin: 6, transitShort: 'Rideshare / Flyer · 12m downtown', cityMin: 12 },
  SEA: { taxiEstMin: 10, transitShort: 'Link Light Rail · 38m Westlake', cityMin: 38 },
  PDX: { taxiEstMin: 7, transitShort: 'MAX Red Line · 36m downtown', cityMin: 36 },
  LAS: { taxiEstMin: 9, transitShort: 'Rideshare · 12m to Strip', cityMin: 12 },
  PHX: { taxiEstMin: 9, transitShort: 'PHX Sky Train → Rail · 20m', cityMin: 20 },
  DEN: { taxiEstMin: 12, transitShort: 'A-Line Train · 37m Union Stn', cityMin: 37 },
  SLC: { taxiEstMin: 9, transitShort: 'TRAX Green Line · 22m downtown', cityMin: 22 },
  HNL: { taxiEstMin: 8, transitShort: 'Rideshare · 22m Waikiki', cityMin: 22 },
  ORD: { taxiEstMin: 15, transitShort: 'CTA Blue Line · 42m Loop', cityMin: 42 },
  DFW: { taxiEstMin: 13, transitShort: 'DART / TEXRail · 45m downtown', cityMin: 45 },
  IAH: { taxiEstMin: 11, transitShort: 'Rideshare · 30m downtown', cityMin: 30 },
  ATL: { taxiEstMin: 12, transitShort: 'MARTA Rail · 18m Midtown', cityMin: 18 },
  MIA: { taxiEstMin: 10, transitShort: 'MIA Mover → Metrorail · 25m', cityMin: 25 },
  EWR: { taxiEstMin: 14, transitShort: 'AirTrain → NJ Transit · 28m Penn', cityMin: 28 },
  JFK: { taxiEstMin: 15, transitShort: 'AirTrain → LIRR · 35m Midtown', cityMin: 35 },
  LGA: { taxiEstMin: 12, transitShort: 'Q70 Link / Taxi · 25m Midtown', cityMin: 25 },
  BOS: { taxiEstMin: 10, transitShort: 'Silver Line / Ferry · 20m downtown', cityMin: 20 },
  PHL: { taxiEstMin: 10, transitShort: 'SEPTA Airport Line · 25m Center City', cityMin: 25 },
  IAD: { taxiEstMin: 11, transitShort: 'Metro Silver Line · 48m DC', cityMin: 48 },
  DCA: { taxiEstMin: 7, transitShort: 'Metro Blue/Yellow · 15m DC', cityMin: 15 },
  YVR: { taxiEstMin: 8, transitShort: 'Canada Line · 26m Waterfront', cityMin: 26 },
  YYZ: { taxiEstMin: 11, transitShort: 'UP Express · 25m Union Stn', cityMin: 25 },
  MEX: { taxiEstMin: 12, transitShort: 'Authorized Taxi · 30m Reforma', cityMin: 30 },
  HND: { taxiEstMin: 9, transitShort: 'Keikyu / Monorail · 22m Tokyo Stn', cityMin: 22 },
  NRT: { taxiEstMin: 12, transitShort: 'Skyliner / N’EX · 42m Tokyo', cityMin: 42 },
  KIX: { taxiEstMin: 9, transitShort: 'Haruka / Rapi:t · 38m Osaka', cityMin: 38 },
  ICN: { taxiEstMin: 11, transitShort: 'AREX Express · 43m Seoul Stn', cityMin: 43 },
  TPE: { taxiEstMin: 10, transitShort: 'Taoyuan Metro · 35m Taipei Main', cityMin: 35 },
  HKG: { taxiEstMin: 10, transitShort: 'Airport Express · 24m Central', cityMin: 24 },
  SIN: { taxiEstMin: 9, transitShort: 'MRT / Taxi · 22m Marina Bay', cityMin: 22 },
  BKK: { taxiEstMin: 11, transitShort: 'Airport Rail Link · 26m Phaya Thai', cityMin: 26 },
  LHR: { taxiEstMin: 13, transitShort: 'Heathrow Exp / Elizabeth · 22m', cityMin: 22 },
  CDG: { taxiEstMin: 13, transitShort: 'RER B / Taxi · 35m Central Paris', cityMin: 35 },
  FRA: { taxiEstMin: 12, transitShort: 'S-Bahn S8/S9 · 12m Hauptbahnhof', cityMin: 12 },
  AMS: { taxiEstMin: 14, transitShort: 'NS Direct Train · 17m Centraal', cityMin: 17 },
  MUC: { taxiEstMin: 9, transitShort: 'S-Bahn S1/S8 · 38m Marienplatz', cityMin: 38 },
  ZRH: { taxiEstMin: 8, transitShort: 'SBB Rail · 10m Zurich HB', cityMin: 10 },
  MAD: { taxiEstMin: 11, transitShort: 'Metro Line 8 / Rail · 25m center', cityMin: 25 },
  FCO: { taxiEstMin: 10, transitShort: 'Leonardo Express · 32m Termini', cityMin: 32 },
  DXB: { taxiEstMin: 11, transitShort: 'Red Line Metro · 20m Downtown', cityMin: 20 },
  SYD: { taxiEstMin: 9, transitShort: 'T8 Airport Train · 13m Central', cityMin: 13 },
  MEL: { taxiEstMin: 8, transitShort: 'SkyBus · 25m Southern Cross', cityMin: 25 },
  JNB: { taxiEstMin: 11, transitShort: 'Gautrain · 15m Sandton', cityMin: 15 },
  HLA: { taxiEstMin: 7, transitShort: 'Rideshare / Shuttle · 35m Sandton', cityMin: 35 },
  CPT: { taxiEstMin: 8, transitShort: 'MyCiTi A01 / Rideshare · 22m CBD', cityMin: 22 },
  DUR: { taxiEstMin: 8, transitShort: 'Rideshare / Shuttle · 30m Durban', cityMin: 30 },
  CAI: { taxiEstMin: 12, transitShort: 'Rideshare / Bus · 35m Downtown', cityMin: 35 },
  ADD: { taxiEstMin: 10, transitShort: 'Hotel Shuttle / Taxi · 20m Bole', cityMin: 20 },
  NBO: { taxiEstMin: 10, transitShort: 'Expressway Taxi · 25m CBD', cityMin: 25 },
  CMN: { taxiEstMin: 10, transitShort: 'ONCF Airport Train · 45m Casa', cityMin: 45 },
  LOS: { taxiEstMin: 12, transitShort: 'Authorized Taxi · 35m Victoria Isl', cityMin: 35 },
  ALG: { taxiEstMin: 9, transitShort: 'SNTF Train / Taxi · 25m Algiers', cityMin: 25 },
  TUN: { taxiEstMin: 8, transitShort: 'Taxi / Bus · 20m Tunis center', cityMin: 20 },
  ACC: { taxiEstMin: 9, transitShort: 'Rideshare / Taxi · 20m Airport City', cityMin: 20 },
  DSS: { taxiEstMin: 9, transitShort: 'TER Train / Taxi · 45m Dakar', cityMin: 45 },
  DAR: { taxiEstMin: 9, transitShort: 'Authorized Taxi · 30m CBD', cityMin: 30 },
  MRU: { taxiEstMin: 8, transitShort: 'Taxi / Transfer · 45m Port Louis', cityMin: 45 },
});

export function lookupAircraftSpecs(icaoType, fallbackModel = null) {
  const code = String(icaoType || '').trim().toUpperCase();
  if (code && AIRCRAFT_SPECS[code]) {
    return { code, ...AIRCRAFT_SPECS[code] };
  }
  const cleanFallback = fallbackModel ? String(fallbackModel).trim() : '';
  return {
    code: code || null,
    model: cleanFallback || (code ? `Aircraft ${code}` : 'Commercial Airliner'),
    bodyClass: 'COMMERCIAL',
    isWidebody: false,
    cabinAlt: null,
    cruise: null,
    comfort: 'Live ADS-B / schedule equipment',
  };
}

function formatRunwayLabel(runwayIds) {
  const unique = Array.from(
    new Set(
      runwayIds
        .map((id) => String(id || '').trim().toUpperCase().replace(/^RWY\s+/, ''))
        .filter(Boolean)
    )
  );
  if (!unique.length) return null;
  return `RWY ${unique.slice(0, 2).join('/')}`;
}

export function lookupAirportArrivalGuide(iata, options = {}) {
  const code = String(iata || '').trim().toUpperCase();
  const guide = code ? AIRPORT_ARRIVAL_GUIDES[code] || null : null;
  let defaultRunway = null;
  if (Array.isArray(options?.activeArrivalRunways)) {
    defaultRunway = formatRunwayLabel(options.activeArrivalRunways);
  } else {
    const runways = code ? AIRPORT_RUNWAYS[code] || [] : [];
    defaultRunway = runways.length ? `RWY ${runways[0].id}` : null;
  }
  return {
    taxiEstMin: guide?.taxiEstMin ?? 10,
    transitShort: guide?.transitShort ?? 'Ground transit & rideshare at arrivals',
    cityMin: guide?.cityMin ?? 25,
    defaultRunway,
  };
}

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export function degreesToCompass(deg) {
  if (!Number.isFinite(Number(deg))) return '';
  const idx = Math.round((((Number(deg) % 360) + 360) % 360) / 45) % 8;
  return COMPASS_8[idx];
}

export function decodeWmoWeather(code, isNight = false) {
  const n = Number(code);
  if (!Number.isFinite(n)) return { label: 'Conditions', icon: isNight ? 'clear-night' : 'clear-day', severe: false, precip: false };
  if (n === 0) return { label: isNight ? 'Clear Night' : 'Clear Sky', icon: isNight ? 'clear-night' : 'clear-day', severe: false, precip: false };
  if (n <= 2) return { label: 'Partly Cloudy', icon: isNight ? 'clear-night' : 'partly', severe: false, precip: false };
  if (n === 3) return { label: 'Overcast', icon: 'cloud', severe: false, precip: false };
  if (n === 45 || n === 48) return { label: 'Fog / Low Vis', icon: 'fog', severe: true, precip: false };
  if (n >= 51 && n <= 57) return { label: 'Drizzle', icon: 'rain', severe: false, precip: true };
  if ((n >= 61 && n <= 67) || (n >= 80 && n <= 82)) {
    return { label: n >= 65 || n === 82 ? 'Heavy Rain' : 'Rain', icon: 'rain', severe: n >= 65 || n === 82, precip: true };
  }
  if ((n >= 71 && n <= 77) || n === 85 || n === 86) {
    return { label: 'Snow', icon: 'snow', severe: true, precip: true };
  }
  if (n >= 95) return { label: 'Thunderstorm', icon: 'storm', severe: true, precip: true };
  return { label: 'Cloudy', icon: 'cloud', severe: false, precip: false };
}

function parseClockMinutes(hhmm) {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function extractLocalIsoHourKey(isoStr, timeZone) {
  if (!isoStr) return null;
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ms));
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    const hr = map.hour === '24' ? '00' : map.hour;
    return `${map.year}-${map.month}-${map.day}T${hr}:00`;
  } catch {
    return null;
  }
}

export function formatTemperature(tempC, unit = 'F') {
  if (!Number.isFinite(Number(tempC))) return '—';
  const c = Math.round(Number(tempC));
  if (unit === 'C') return `${c}°C`;
  const f = Math.round((c * 9) / 5 + 32);
  return `${f}°F`;
}

export function interpretArrivalWeather(
  weather,
  arrivalIso,
  destTimeZone,
  tempUnit = 'F',
  { allowCurrentFallback = true } = {}
) {
  if (!weather) return null;
  const targetHourKey = extractLocalIsoHourKey(arrivalIso, destTimeZone);
  const hourly = Array.isArray(weather.hourly) ? weather.hourly : [];
  const matchedSlot = targetHourKey
    ? hourly.find((h) => h && h.time === targetHourKey) || null
    : null;
  const slot = matchedSlot || (allowCurrentFallback ? weather.current || null : null);
  if (!slot) return null;

  // Sunset for target date (or first available daily sunset)
  const targetDatePrefix = (matchedSlot?.time || weather.current?.time || '').slice(0, 10);
  const sunsetRaw =
    (Array.isArray(weather.sunsets) &&
      (weather.sunsets.find((s) => String(s).startsWith(targetDatePrefix)) || weather.sunsets[0])) ||
    null;
  const sunsetClock = sunsetRaw && String(sunsetRaw).length >= 16 ? String(sunsetRaw).slice(11, 16) : null;
  const slotClock = slot.time && String(slot.time).length >= 16 ? String(slot.time).slice(11, 16) : null;
  const slotMin = parseClockMinutes(slotClock);
  const sunsetMin = parseClockMinutes(sunsetClock);
  const isDarkOnArrival =
    slotMin !== null && sunsetMin !== null ? slotMin >= sunsetMin || slotMin < 360 : false;

  const decoded = decodeWmoWeather(slot.weatherCode, isDarkOnArrival);
  const visM = Number.isFinite(Number(slot.visibilityM)) ? Number(slot.visibilityM) : null;
  const windKt = Number.isFinite(Number(slot.windKt)) ? Number(slot.windKt) : null;
  const gustKt = Number.isFinite(Number(slot.gustKt)) ? Number(slot.gustKt) : null;
  const precipProb = Number.isFinite(Number(slot.precipProb)) ? Number(slot.precipProb) : null;

  let flightRules = 'VFR';
  let rulesTone = 'sage';
  if ((visM !== null && visM < 5000) || decoded.severe || (gustKt !== null && gustKt >= 30)) {
    flightRules = 'IFR';
    rulesTone = 'amber';
  } else if ((visM !== null && visM < 8000) || (gustKt !== null && gustKt >= 22) || (precipProb !== null && precipProb >= 60)) {
    flightRules = 'MVFR';
    rulesTone = 'amber';
  }

  const dir = degreesToCompass(slot.windDirDeg);
  const windText =
    windKt !== null
      ? gustKt !== null && gustKt >= windKt + 7
        ? `${dir ? `${dir} ` : ''}${windKt}G${gustKt}kt`
        : `${dir ? `${dir} ` : ''}${windKt}kt`
      : null;

  // Travel-savvy packing / arrival wear & approach cue
  const tempC = Number.isFinite(Number(slot.tempC)) ? Number(slot.tempC) : null;
  let wearPart = 'Comfortable layers';
  if (decoded.icon === 'storm') wearPart = 'Storm gear · Holding risk';
  else if (decoded.icon === 'snow') wearPart = 'Heavy winter coat · De-icing risk';
  else if (decoded.precip || (precipProb !== null && precipProb >= 55)) {
    wearPart = gustKt !== null && gustKt >= 25 ? 'Rain shell · Gusty approach' : 'Rain shell / umbrella';
  } else if (tempC !== null && tempC <= 4) wearPart = 'Heavy coat';
  else if (tempC !== null && tempC <= 14) wearPart = 'Light jacket';
  else if (tempC !== null && tempC >= 27) wearPart = 'Warm · Light breathable wear';

  const arrivalCue =
    isDarkOnArrival && !wearPart.includes('risk') && !wearPart.includes('approach')
      ? `${wearPart} · Dark on arrival`
      : wearPart;

  const metaParts = [
    windText,
    precipProb !== null ? `${precipProb}% rain` : null,
    sunsetClock ? `Sunset ${sunsetClock}` : null,
  ].filter(Boolean);

  return {
    tempC,
    tempDisplay: formatTemperature(tempC, tempUnit),
    cond: decoded.label,
    icon: decoded.icon,
    flightRules,
    rulesTone,
    metaLine: metaParts.join(' · ') || 'Live station forecast',
    wearCue: arrivalCue,
    isForecastForArrival: Boolean(matchedSlot),
  };
}

function addMinutesToClock(isoStr, addMin, timeZone) {
  if (!isoStr) return null;
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return null;
  return formatClockInTimeZone(new Date(ms + addMin * 60000).toISOString(), timeZone);
}

/**
 * Pure builder for the D2-C Time-Indexed Arrival Milestone Rail on the Route tab.
 */
export function buildRouteBriefingViewModel({
  flight,
  position,
  weather = null,
  weatherLoading = false,
  destTimeZone = null,
  tempUnit = 'F',
  activeArrivalRunways = null,
  nowMs = Date.now(),
}) {
  if (!flight) return null;
  const dest = flight.destination || null;
  const destIata = dest?.iata || flight.destIata || null;
  const originCountry = flight.origin?.country
    ? String(flight.origin.country).trim().toUpperCase()
    : null;
  const destCountry = dest?.country
    ? String(dest.country).trim().toUpperCase()
    : null;
  const hasKnownRouteCountries = Boolean(originCountry && destCountry);
  const isInternational = hasKnownRouteCountries && originCountry !== destCountry;

  const isWithinLiveWindow = isFlightDateWithinLiveWindow(flight.date, nowMs);
  const flightDayMs =
    typeof flight.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(flight.date.trim())
      ? Date.parse(`${flight.date.trim()}T12:00:00Z`)
      : NaN;
  const isFutureFlight = !isWithinLiveWindow && Number.isFinite(flightDayMs) && flightDayMs > nowMs;
  const liveAdsb = isWithinLiveWindow ? flight.liveAdsb || null : null;

  const rawType =
    liveAdsb?.aircraftType || flight.schedule?.aircraftType || flight.aircraftType || null;
  const specs = lookupAircraftSpecs(rawType, flight.schedule?.aircraftModel || liveAdsb?.aircraftDesc);
  const registration =
    liveAdsb?.registration || flight.schedule?.registration || null;
  const builtYear = flight.schedule?.aircraftBuiltYear || null;
  const currentYear = new Date(nowMs).getUTCFullYear();
  const ageLabel =
    builtYear && builtYear >= 1980 && builtYear <= currentYear
      ? `${Math.max(1, currentYear - builtYear)}y`
      : null;

  const airframeSubParts = [
    specs.bodyClass,
    specs.cabinAlt,
    ageLabel,
    specs.cruise,
  ].filter(Boolean);

  const arrivalIso = flight.arrivalIso || flight.schedule?.arrivalTime || null;
  const guide = lookupAirportArrivalGuide(destIata, { activeArrivalRunways });
  const touchdownClock = formatClockInTimeZone(arrivalIso, destTimeZone);
  const gateClock = addMinutesToClock(arrivalIso, guide.taxiEstMin, destTimeZone);
  const curbClock = addMinutesToClock(
    arrivalIso,
    guide.taxiEstMin + (isInternational ? 25 : 10),
    destTimeZone
  );

  // Status clock token for Row 1 (Airframe): only use liveAdsb.phase when live ADS-B fix is actually fresh!
  const isFreshLiveAdsb = position?.source === 'LIVE_ADSB';
  const phase = isFreshLiveAdsb ? flight.liveAdsb?.phase || null : null;
  const airframeClock =
    phase === 'taking_off'
      ? 'DEP'
      : phase === 'taxiing'
        ? 'TAXI'
        : phase === 'approaching'
          ? 'APPR'
          : position?.progressPct > 0 && position?.progressPct < 100
            ? 'ENRT'
            : position?.progressPct === 100
              ? 'ARR'
              : 'ACFT';

  // Delay & ops badge
  const delayMin = Number.isFinite(Number(flight.schedule?.delayMin))
    ? Number(flight.schedule.delayMin)
    : 0;
  const opsStatus = delayMin >= 15 ? `DELAY +${delayMin}m` : 'NORMAL OPS';
  const opsTone = delayMin >= 15 ? 'amber' : 'sage';

  // Arrival gate / terminal / belt
  const arrTerm = flight.schedule?.arrTerminal ? `T${String(flight.schedule.arrTerminal).replace(/^T/i, '')}` : null;
  const arrGate = flight.schedule?.arrGate ? `G${String(flight.schedule.arrGate).replace(/^G(ATE)?\s*/i, '')}` : null;
  const gateShort =
    arrTerm && arrGate
      ? `${arrTerm} · ${arrGate}`
      : arrTerm || arrGate || (destIata ? `${destIata} ARR` : 'TBD');
  const beltText = flight.schedule?.arrBaggage ? `Belt ${flight.schedule.arrBaggage}` : null;
  const entryLabel = hasKnownRouteCountries
    ? isInternational
      ? 'Intl Entry'
      : 'Domestic'
    : null;
  const arrivalMetaParts = [
    beltText,
    `~${guide.taxiEstMin}m taxi`,
    entryLabel,
  ].filter(Boolean);

  const interpretedWx = interpretArrivalWeather(weather, arrivalIso, destTimeZone, tempUnit, {
    allowCurrentFallback: isWithinLiveWindow,
  });

  const airframeRegFallback = isWithinLiveWindow ? 'LIVE' : isFutureFlight ? 'SCHED' : 'PAST';
  const weatherClockFallback = isWithinLiveWindow ? 'NOW' : isFutureFlight ? 'SCHED' : 'PAST';
  const weatherPendingCond = weatherLoading
    ? 'Loading weather…'
    : !isWithinLiveWindow && isFutureFlight
      ? 'Forecast pending'
      : destIata
        ? 'Weather standby'
        : 'Route pending';
  const weatherPendingMeta = weatherLoading
    ? `Fetching ${destIata || 'destination'} forecast`
    : !isWithinLiveWindow && isFutureFlight
      ? 'Available closer to departure'
      : 'Refresh online for live airport forecast';

  return {
    destIata: destIata || 'TBD',
    headerMeta: [guide.defaultRunway, opsStatus].filter(Boolean).join(' · '),
    opsTone,
    tempUnit: tempUnit === 'C' ? 'C' : 'F',
    airframe: {
      clockLabel: airframeClock,
      model: specs.model,
      subLine: airframeSubParts.join(' · '),
      comfortLine: specs.comfort,
      regLabel: registration || specs.code || airframeRegFallback,
      isWidebody: specs.isWidebody,
    },
    weather: {
      clockLabel: touchdownClock || weatherClockFallback,
      isLoading: Boolean(weatherLoading && !interpretedWx),
      available: Boolean(interpretedWx),
      cond: interpretedWx?.cond || weatherPendingCond,
      flightRules: interpretedWx?.flightRules || null,
      rulesTone: interpretedWx?.rulesTone || 'sage',
      metaLine: interpretedWx?.metaLine || weatherPendingMeta,
      wearCue: interpretedWx?.wearCue || null,
      tempDisplay: interpretedWx?.tempDisplay || '—',
      icon: interpretedWx?.icon || 'clear-day',
    },
    arrival: {
      clockLabel: gateClock ? `~${gateClock}` : 'GATE',
      airportName: dest?.name || (destIata ? `${destIata} Airport` : 'Destination Airport'),
      metaLine: arrivalMetaParts.join(' · '),
      transitLine: guide.transitShort,
      gateShort,
      curbEtaLabel: curbClock ? `~${curbClock} curb` : `${guide.cityMin}m to city`,
    },
  };
}

/**
 * Pure builder for the R1 Simplified Route View when destination is not yet detected.
 * Replaces empty "SFO -> TBD" placeholders with live origin anchor, heading/distance, and airframe specs.
 */
export function buildSimplifiedRouteViewModel({
  flight,
  position,
  briefing,
  isRegional = false,
  hasScheduleKey = false,
  nowMs = Date.now(),
}) {
  if (!flight) return null;
  const isWithinLiveWindow = isFlightDateWithinLiveWindow(flight.date, nowMs);
  const origin = flight.origin || null;
  const originIata = origin?.iata || flight.originIata || null;
  const phase =
    isWithinLiveWindow && position?.source === 'LIVE_ADSB' ? flight.liveAdsb?.phase || null : null;
  const isOnGround =
    isWithinLiveWindow &&
    position?.source === 'LIVE_ADSB' &&
    (phase === 'taxiing' || phase === 'ground' || Boolean(flight.liveAdsb?.onGround));

  const anchorLabel =
    phase === 'taxiing'
      ? 'DEPARTING'
      : phase === 'taking_off'
        ? 'DEPARTED'
        : originIata
          ? 'ORIGIN'
          : isOnGround
            ? 'ON GROUND'
            : isWithinLiveWindow
              ? 'LIVE TRACK'
              : 'SCHEDULED';

  const headingDeg = Number.isFinite(Number(position?.headingDeg)) ? Math.round(Number(position.headingDeg)) : null;
  const compass = headingDeg !== null ? degreesToCompass(headingDeg) : '';
  const headingText = headingDeg !== null ? `HDG ${headingDeg}°${compass ? ` ${compass}` : ''}` : null;

  let distanceOutText = null;
  if (
    origin &&
    Number.isFinite(origin.lat) &&
    Number.isFinite(origin.lon) &&
    position &&
    Number.isFinite(position.lat) &&
    Number.isFinite(position.lon)
  ) {
    const nm = haversineNm(origin.lat, origin.lon, position.lat, position.lon);
    if (Number.isFinite(nm)) {
      distanceOutText = nm < 0.5 ? 'At airfield' : `${nm.toFixed(1)} nm out`;
    }
  }

  const telemetryLine =
    [headingText, distanceOutText].filter(Boolean).join(' · ') ||
    (isWithinLiveWindow ? 'Tracking live transponder' : 'Scheduled · Standby');

  let reasonNote = flight.routeNote || null;
  if (!reasonNote) {
    reasonNote = isRegional
      ? 'Free route DB did not list this regional callsign.'
      : 'Destination not detected in free route database.';
  } else if (flight.rejectedRoute) {
    reasonNote = `Ignored stale inbound route (${flight.rejectedRoute}).`;
  }

  return {
    originIata: originIata || (isWithinLiveWindow ? 'LIVE' : 'SCHED'),
    originCity:
      origin?.city ||
      (originIata
        ? origin?.name || ''
        : isWithinLiveWindow
          ? isOnGround
            ? phase === 'taxiing'
              ? 'Ground taxi track'
              : 'On-ground radar track'
            : 'Airborne radar track'
          : 'Upcoming flight'),
    anchorLabel,
    statusPillLabel: isWithinLiveWindow ? 'LIVE RADAR' : 'STANDBY',
    isScheduled: !isWithinLiveWindow,
    telemetryLine,
    airframeModel: briefing?.airframe?.model || 'Commercial Airliner',
    airframeReg: briefing?.airframe?.regLabel || (isWithinLiveWindow ? 'LIVE' : 'SCHED'),
    airframeComfort: briefing?.airframe?.comfortLine || '',
    isRegional: Boolean(isRegional),
    reasonNote,
    showKeyCta: !hasScheduleKey,
  };
}

/**
 * Formats the compact route header label shared by the Route strip card and map overlay badge.
 */
export function formatRouteHeaderLabel(vm) {
  if (!vm) return '';
  const sr = !vm.hasKnownDestination ? vm.simplifiedRoute : null;
  if (sr) {
    if (sr.originIata && sr.originIata !== 'LIVE' && sr.originIata !== 'SCHED') {
      return `from ${sr.originIata}`;
    }
    return sr.isScheduled ? 'Scheduled' : 'Live Radar';
  }
  return `${vm.route?.originIata || 'TBD'} → ${vm.route?.destIata || 'TBD'}`;
}

export function renderAircraftSilhouetteSvg(isWidebody = false) {
  return isWidebody
    ? `<svg class="d2c-plane-svg" width="40" height="13" viewBox="0 0 64 22" fill="none" aria-hidden="true">
         <path d="M4 13 L11 4 L15 4 L13 11 L47 11 C53 11 59 12.6 61 14.5 C59 16 54 16.5 47 16.5 L12 16.5 L4 15 Z" fill="#181715"/>
         <path d="M27 14 L38 14 L34 19 L28 19 Z" fill="#D9531E"/>
         <rect x="20" y="12.5" width="25" height="1.2" rx="0.6" fill="#EFECE6" opacity="0.7"/>
       </svg>`
    : `<svg class="d2c-plane-svg" width="36" height="13" viewBox="0 0 58 22" fill="none" aria-hidden="true">
         <path d="M4 13.5 L10 5 L13.5 5 L12 11.5 L43 11.5 C48 11.5 53 13 55 14.5 C53 15.8 49 16.2 43 16.2 L11 16.2 L4 15 Z" fill="#181715"/>
         <path d="M25 14 L34 14 L31 18.5 L26 18.5 Z" fill="#D9531E"/>
         <rect x="18" y="13" width="21" height="1.1" rx="0.55" fill="#EFECE6" opacity="0.7"/>
       </svg>`;
}

export function renderWeatherIconSvg(kind, size = 16) {
  if (kind === 'rain') {
    return `<svg class="d2c-wx-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6.5 14.5h11a3.5 3.5 0 0 0 .4-6.98A5 5 0 0 0 8.2 6.4 4 4 0 0 0 6.5 14.5Z" fill="#69665F"/>
      <path d="M8.5 17.5l-1 3M12.5 17.5l-1 3M16.5 17.5l-1 3" stroke="#D9531E" stroke-width="1.8" stroke-linecap="round"/>
    </svg>`;
  }
  if (kind === 'storm') {
    return `<svg class="d2c-wx-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6.5 14h11a3.5 3.5 0 0 0 .4-6.98A5 5 0 0 0 8.2 5.9 4 4 0 0 0 6.5 14Z" fill="#181715"/>
      <path d="M13 14.5l-2.5 4h2.2l-1.2 3.5 4-5h-2.3l1.3-2.5Z" fill="#D9531E"/>
    </svg>`;
  }
  if (kind === 'snow') {
    return `<svg class="d2c-wx-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6.5 14.5h11a3.5 3.5 0 0 0 .4-6.98A5 5 0 0 0 8.2 6.4 4 4 0 0 0 6.5 14.5Z" fill="#69665F"/>
      <circle cx="9" cy="18.5" r="1.2" fill="#181715"/>
      <circle cx="13" cy="19.5" r="1.2" fill="#181715"/>
      <circle cx="16.5" cy="18" r="1.2" fill="#181715"/>
    </svg>`;
  }
  if (kind === 'fog') {
    return `<svg class="d2c-wx-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 9h16M6 13h14M4 17h12" stroke="#69665F" stroke-width="2" stroke-linecap="round"/>
    </svg>`;
  }
  if (kind === 'cloud' || kind === 'partly') {
    return `<svg class="d2c-wx-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      ${kind === 'partly' ? '<circle cx="16.5" cy="8" r="3" fill="#D9531E"/>' : ''}
      <path d="M6.5 17h11a3.5 3.5 0 0 0 .4-6.98A5 5 0 0 0 8.2 8.9 4 4 0 0 0 6.5 17Z" fill="#69665F"/>
    </svg>`;
  }
  if (kind === 'clear-night') {
    return `<svg class="d2c-wx-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M16.5 15.2A6.5 6.5 0 0 1 9.2 5.9a6.5 6.5 0 1 0 9.3 9.3Z" fill="#181715"/>
      <circle cx="17.5" cy="6.8" r="1.5" fill="#D9531E"/>
    </svg>`;
  }
  return `<svg class="d2c-wx-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="4.5" fill="#D9531E"/>
    <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" stroke="#181715" stroke-width="1.6" stroke-linecap="round"/>
  </svg>`;
}
