import { AIRLINE_BY_IATA, AIRLINE_BY_ICAO } from '../data/airlines.js';
import { AIRPORTS } from '../data/airports.js';
import { parseFlightCode } from './flightCodeParser.js';

const KNOWN_AIRPORT_CODES = new Set(AIRPORTS.map((a) => a.iata));

const FLIGHT_HINT_REGEX =
  /\b(flight|airline|airways|departure|boarding|terminal|gate|confirmation|pnr|united|japan airlines|delta|american|ana|alaska|southwest|jetblue|lufthansa|british airways|air france)\b/i;

const CODE_SCAN_REGEX = /\b([A-Z]{3}|(?:[A-Z][A-Z0-9]|[0-9][A-Z]))\s*[-]?\s*0*([1-9][0-9]{0,3})\b/g;
const ROUTE_PAIR_REGEX = /\b([A-Z]{3})\s*(?:->|→|–|-|\bto\b)\s*([A-Z]{3})\b/gi;
const PNR_REGEX = /\b(?:confirmation|record locator|booking ref|pnr)[:#\s]+([A-Z0-9]{5,7})\b/i;

function extractFlightCandidates(text) {
  const results = [];
  if (!text) return results;
  let match;
  CODE_SCAN_REGEX.lastIndex = 0;
  while ((match = CODE_SCAN_REGEX.exec(text.toUpperCase())) !== null) {
    const [, prefix, num] = match;
    const isKnownAirline =
      (prefix.length === 2 && AIRLINE_BY_IATA.has(prefix)) ||
      (prefix.length === 3 && AIRLINE_BY_ICAO.has(prefix));
    if (!isKnownAirline) continue;
    const parsed = parseFlightCode(`${prefix}${num}`);
    if (parsed) results.push(parsed);
  }
  return results;
}

function extractRoutePair(text) {
  if (!text) return { originIata: null, destIata: null };
  ROUTE_PAIR_REGEX.lastIndex = 0;
  let match;
  while ((match = ROUTE_PAIR_REGEX.exec(text)) !== null) {
    const a = match[1].toUpperCase();
    const b = match[2].toUpperCase();
    if (a !== b && KNOWN_AIRPORT_CODES.has(a) && KNOWN_AIRPORT_CODES.has(b)) {
      return { originIata: a, destIata: b };
    }
  }
  return { originIata: null, destIata: null };
}

function extractEventDate(event) {
  const startRaw = event?.start?.dateTime || event?.start?.date || '';
  if (!startRaw) return null;
  return startRaw.slice(0, 10);
}

/**
 * Extracts structured flight itineraries from Google Calendar API v3 event items.
 */
export function extractFlightsFromCalendarEvents(events) {
  if (!Array.isArray(events)) return [];
  const seen = new Set();
  const flights = [];

  for (const ev of events) {
    if (!ev || ev.status === 'cancelled') continue;
    const summary = ev.summary || '';
    const description = ev.description || '';
    const location = ev.location || '';
    const combined = `${summary}\n${location}\n${description}`;

    const candidates = extractFlightCandidates(summary);
    const bodyCandidates = candidates.length ? candidates : extractFlightCandidates(combined);
    const hasFlightHint = FLIGHT_HINT_REGEX.test(combined);

    if (!bodyCandidates.length) continue;
    // Require flight hint if flight code wasn't in summary (avoids false positives in calendar notes)
    if (!candidates.length && !hasFlightHint) continue;

    const flightDate = extractEventDate(ev);
    if (!flightDate) continue;

    const route = extractRoutePair(combined);
    const pnrMatch = combined.match(PNR_REGEX);

    const parsed = bodyCandidates[0];
    const dedupeKey = `${parsed.iataCode}_${flightDate}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    flights.push({
      id: `gcal_${parsed.iataCode}_${flightDate}`,
      source: 'google_calendar',
      calendarEventId: ev.id || null,
      title: summary.trim() || `${parsed.iataCode} Flight`,
      flightCode: parsed.iataCode,
      icaoCode: parsed.icaoCode,
      airlineName: parsed.airlineName,
      isUnited: parsed.isUnited,
      date: flightDate,
      departureIso: ev.start?.dateTime || null,
      arrivalIso: ev.end?.dateTime || null,
      originIata: route.originIata,
      destIata: route.destIata,
      confirmationCode: pnrMatch ? pnrMatch[1].toUpperCase() : null,
    });
  }

  flights.sort((a, b) => (a.departureIso || a.date).localeCompare(b.departureIso || b.date));
  return flights;
}
