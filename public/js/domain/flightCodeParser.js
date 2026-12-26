import { AIRLINE_BY_IATA, AIRLINE_BY_ICAO } from '../data/airlines.js';

const ICAO_FLIGHT_CODE_REGEX = /^([A-Z]{3})\s*[- ]?\s*(0*)([1-9][0-9]{0,3})([A-Z]?)$/;
const ICAO_EUROCONTROL_REGEX = /^([A-Z]{3})\s*[- ]?\s*(0*)([1-9][0-9]{0,2})([A-Z]{2})$/;
const IATA_FLIGHT_CODE_REGEX =
  /^((?=[A-Z0-9]{2})(?:[A-Z][A-Z0-9]|[0-9][A-Z]))\s*[- ]?\s*(0*)([1-9][0-9]{0,3})([A-Z]?)$/;
const IATA_EUROCONTROL_REGEX =
  /^((?=[A-Z0-9]{2})(?:[A-Z][A-Z0-9]|[0-9][A-Z]))\s*[- ]?\s*(0*)([1-9][0-9]{0,2})([A-Z]{2})$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function matchFlightCode(cleaned) {
  const icaoMatch = cleaned.match(ICAO_FLIGHT_CODE_REGEX) || cleaned.match(ICAO_EUROCONTROL_REGEX);
  if (icaoMatch) return icaoMatch;

  const iataMatch = cleaned.match(IATA_FLIGHT_CODE_REGEX);
  if (iataMatch) return iataMatch;

  // Allow 2-letter Eurocontrol suffixes on 2-char IATA codes only for known airlines
  // so tail registrations like N172SP / C172SP never parse as flight codes.
  const iataEuroMatch = cleaned.match(IATA_EUROCONTROL_REGEX);
  if (iataEuroMatch && AIRLINE_BY_IATA.has(iataEuroMatch[1])) return iataEuroMatch;

  return null;
}

/**
 * Parses and normalizes manual, calendar, and ATC callsigns (e.g., UA1947, JL01, UAL1947, AFR23QF).
 */
export function parseFlightCode(input) {
  if (!input || typeof input !== 'string') return null;
  const cleaned = input.trim().toUpperCase();
  if (!/^[A-Z0-9 -]+$/.test(cleaned)) return null;
  const match = matchFlightCode(cleaned);
  if (!match) return null;

  const [, rawPrefix, leadingZeros, numberDigits, suffix] = match;
  const flightNumber = `${numberDigits}${suffix || ''}`;

  let airline = null;
  if (rawPrefix.length === 3) {
    airline = AIRLINE_BY_ICAO.get(rawPrefix) ?? null;
  } else {
    airline = AIRLINE_BY_IATA.get(rawPrefix) ?? null;
  }

  const airlineIata = airline?.iata ?? (rawPrefix.length === 2 ? rawPrefix : null);
  const airlineIcao = airline?.icao ?? (rawPrefix.length === 3 ? rawPrefix : null);
  const airlineName = airline?.name ?? rawPrefix;

  const iataCode = airlineIata ? `${airlineIata}${flightNumber}` : `${rawPrefix}${flightNumber}`;
  const icaoCode = airlineIcao ? `${airlineIcao}${flightNumber}` : `${rawPrefix}${flightNumber}`;

  const candidates = new Set();
  if (airlineIcao) {
    candidates.add(`${airlineIcao}${flightNumber}`);
    if (leadingZeros && suffix) {
      candidates.add(`${airlineIcao}${leadingZeros}${flightNumber}`);
    }
    if (numberDigits.length < 4 && !suffix) {
      candidates.add(`${airlineIcao}${numberDigits.padStart(3, '0')}`);
      candidates.add(`${airlineIcao}${numberDigits.padStart(2, '0')}`);
    }
  }
  candidates.add(icaoCode);
  candidates.add(iataCode);

  const isUnited = airlineIata === 'UA' || airlineIcao === 'UAL';

  return {
    raw: input.trim(),
    iataCode,
    icaoCode,
    airlineIata,
    airlineIcao,
    airlineName,
    flightNumber,
    isUnited,
    callsignCandidates: Array.from(candidates),
  };
}

export const LIVE_FLIGHT_WINDOW_MS = 36 * 60 * 60 * 1000;

export function normalizeFlightDate(dateInput, fallbackNow = new Date()) {
  if (typeof dateInput === 'string' && ISO_DATE_REGEX.test(dateInput.trim())) {
    return dateInput.trim();
  }
  const yyyy = fallbackNow.getFullYear();
  const mm = String(fallbackNow.getMonth() + 1).padStart(2, '0');
  const dd = String(fallbackNow.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Returns true when an ISO flight date (YYYY-MM-DD) is within ±windowMs of nowMs
 * (default ±36h around UTC noon, covering ±1 calendar day across timezones).
 * Missing/non-ISO dates return true so callers without a date preserve existing behavior.
 */
export function isFlightDateWithinLiveWindow(
  dateInput,
  nowMs = Date.now(),
  windowMs = LIVE_FLIGHT_WINDOW_MS
) {
  if (typeof dateInput !== 'string') return true;
  const trimmed = dateInput.trim();
  if (!ISO_DATE_REGEX.test(trimmed)) return true;
  const flightDayMs = Date.parse(`${trimmed}T12:00:00Z`);
  if (!Number.isFinite(flightDayMs)) return true;
  return Math.abs(flightDayMs - nowMs) <= windowMs;
}
