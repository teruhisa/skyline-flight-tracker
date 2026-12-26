import { isFlightDateWithinLiveWindow } from '../../../public/js/domain/flightCodeParser.js';

/**
 * Optional free-tier flight schedule/gate enrichment adapter.
 * Only called when the user explicitly enters their own free API key in Settings
 * (or configures a private server-side key).
 */

const VALID_API_KEY_RE = /^[A-Za-z0-9._-]{6,128}$/;

function sanitizeApiKey(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return VALID_API_KEY_RE.test(trimmed) ? trimmed : '';
}

/**
 * Normalizes AirLabs UTC datetime strings ("YYYY-MM-DD HH:mm" or "YYYY-MM-DD HH:mm:ss")
 * into strict ISO-8601 UTC ("YYYY-MM-DDTHH:mm:ssZ") so Date.parse never treats UTC as local time.
 */
export function normalizeUtcTimestamp(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = trimmed.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (m) {
    return `${m[1]}T${m[2]}:${m[3] || '00'}Z`;
  }
  return trimmed;
}

async function fetchWithTimeout(url, fetchFn, timeoutMs = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const METERS_TO_FEET = 3.28084;
const KMH_TO_KNOTS = 0.539957;
const MPS_TO_FPM = 196.8504;

function toFinite(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function mapAirlabsRecord(r) {
  const lat = toFinite(r.lat);
  const lon = toFinite(r.lng ?? r.lon);
  const altM = toFinite(r.alt);
  const speedKmh = toFinite(r.speed);
  const dir = toFinite(r.dir);
  const vSpeedMps = toFinite(r.v_speed);
  const statusLower = String(r.status || '').trim().toLowerCase();
  const altFt = altM !== null ? Math.round(altM * METERS_TO_FEET) : null;
  const onGround =
    statusLower === 'landed' ||
    statusLower === 'scheduled' ||
    (altFt !== null && altFt <= 50 && (speedKmh === null || speedKmh < 80));

  const livePosition =
    lat !== null && lon !== null && (lat !== 0 || lon !== 0)
      ? {
          hex: r.hex ? String(r.hex).trim().toLowerCase() : null,
          callsign: r.flight_icao || r.flight_iata || null,
          iataCode: r.flight_iata || null,
          icaoCode: r.flight_icao || null,
          registration: r.reg_number || null,
          aircraftType: r.aircraft_icao || null,
          lat,
          lon,
          altFt: onGround ? 0 : altFt,
          groundSpeedKt: speedKmh !== null ? Math.round(speedKmh * KMH_TO_KNOTS) : null,
          headingDeg: dir !== null ? Math.round(dir) : null,
          verticalRateFpm: vSpeedMps !== null ? Math.round(vSpeedMps * MPS_TO_FPM) : 0,
          onGround,
          provider: 'airlabs',
          updatedAt: new Date().toISOString(),
        }
      : null;

  return {
    provider: 'airlabs',
    status: r.status || null,
    departureTime: normalizeUtcTimestamp(r.dep_time_utc) || r.dep_time || null,
    arrivalTime: normalizeUtcTimestamp(r.arr_time_utc) || r.arr_time || null,
    depTerminal: r.dep_terminal || null,
    depGate: r.dep_gate || null,
    arrTerminal: r.arr_terminal || null,
    arrGate: r.arr_gate || null,
    arrBaggage: r.arr_baggage || null,
    registration: r.reg_number || null,
    aircraftType: r.aircraft_icao || null,
    aircraftModel: r.model || null,
    aircraftBuiltYear: Number.isFinite(Number(r.built)) ? Number(r.built) : null,
    delayMin: r.delayed ?? r.arr_delayed ?? r.dep_delayed ?? null,
    originIata: r.dep_iata || null,
    originName: r.dep_name || null,
    originCity: r.dep_city || null,
    originCountry: r.dep_country || null,
    destIata: r.arr_iata || null,
    destName: r.arr_name || null,
    destCity: r.arr_city || null,
    destCountry: r.arr_country || null,
    livePosition,
  };
}

function matchesLiveContext(record, airportIata, phase, holdingShort = false) {
  if (!record || !airportIata) return true;
  const ctx = String(airportIata).trim().toUpperCase();
  const status = String(record.status || '').trim().toLowerCase();
  if (phase === 'taking_off' || (phase === 'taxiing' && holdingShort)) {
    if (status === 'landed') return false;
    return !record.originIata || record.originIata.toUpperCase() === ctx;
  }
  if (phase === 'taxiing') {
    // Taxiing aircraft may be either taxiing out (origin === ctx) OR taxiing in after landing
    // (dest === ctx, status === 'landed' allowed so AirLabs detects just-landed arrivals).
    const originMatches = Boolean(record.originIata && record.originIata.toUpperCase() === ctx);
    const destMatches = Boolean(record.destIata && record.destIata.toUpperCase() === ctx);
    if (status === 'landed') {
      return destMatches && !originMatches;
    }
    if (!record.originIata && !record.destIata) return true;
    return originMatches || destMatches;
  }
  if (phase === 'approaching') {
    if (status === 'landed') return false;
    return !record.destIata || record.destIata.toUpperCase() === ctx;
  }
  return true;
}

export async function fetchOptionalSchedule(
  {
    iataCode,
    icaoCode,
    date,
    aviationstackKey,
    airlabsKey,
    airportIata = null,
    phase = null,
    holdingShort = false,
    timeoutMs = 6500,
    nowMs = Date.now(),
  },
  fetchFn = fetch
) {
  const safeAirlabsKey = sanitizeApiKey(airlabsKey);
  // AirLabs /v9/flight has no date parameter and only returns today's leg;
  // skip it for flights outside ±1 day so today's live/landed data never bleeds into future/past trips.
  if (safeAirlabsKey && isFlightDateWithinLiveWindow(date, nowMs)) {
    const queries = [];
    if (iataCode) queries.push(`flight_iata=${encodeURIComponent(iataCode)}`);
    if (icaoCode && icaoCode !== iataCode) queries.push(`flight_icao=${encodeURIComponent(icaoCode)}`);

    let mismatchedFallback = null;
    for (const q of queries) {
      try {
        const url = `https://airlabs.co/api/v9/flight?${q}&api_key=${encodeURIComponent(safeAirlabsKey)}`;
        const res = await fetchWithTimeout(url, fetchFn, timeoutMs);
        if (res.ok) {
          const data = await res.json();
          const r = data?.response;
          if (r && !r.error && (r.dep_iata || r.arr_iata || r.status)) {
            const mapped = mapAirlabsRecord(r);
            if (matchesLiveContext(mapped, airportIata, phase, holdingShort)) {
              return mapped;
            }
            mismatchedFallback = mapped;
            break;
          }
        } else {
          await res.body?.cancel?.().catch(() => {});
        }
      } catch {
        // Gracefully fall back to keyless stack
      }
    }

    // If /v9/flight returned a stale prior leg (e.g. inbound landed at SFO when departing SFO),
    // query /v9/schedules filtered by dep_iata/arr_iata to recover the active outbound/inbound leg.
    if (mismatchedFallback && airportIata && (phase === 'taking_off' || phase === 'taxiing' || phase === 'approaching')) {
      const dirParam =
        phase === 'approaching'
          ? `arr_iata=${encodeURIComponent(airportIata)}`
          : `dep_iata=${encodeURIComponent(airportIata)}`;
      const fltParam = iataCode
        ? `flight_iata=${encodeURIComponent(iataCode)}`
        : `flight_icao=${encodeURIComponent(icaoCode)}`;
      try {
        const schedUrl = `https://airlabs.co/api/v9/schedules?${dirParam}&${fltParam}&api_key=${encodeURIComponent(safeAirlabsKey)}`;
        const schedRes = await fetchWithTimeout(schedUrl, fetchFn, timeoutMs);
        if (schedRes.ok) {
          const schedData = await schedRes.json();
          const list = Array.isArray(schedData?.response) ? schedData.response : [];
          const activeMatch =
            list.find((item) => item && matchesLiveContext(mapAirlabsRecord(item), airportIata, phase, holdingShort)) || null;
          if (activeMatch) {
            return mapAirlabsRecord(activeMatch);
          }
        } else {
          await schedRes.body?.cancel?.().catch(() => {});
        }
      } catch {
        // Ignore schedule fallback error
      }
      return mismatchedFallback;
    }
  }

  const safeAvKey = sanitizeApiKey(aviationstackKey);
  if (safeAvKey) {
    try {
      const params = new URLSearchParams({
        access_key: safeAvKey,
        flight_iata: iataCode,
      });
      if (date) params.set('flight_date', date);
      const url = `https://api.aviationstack.com/v1/flights?${params.toString()}`;
      const res = await fetchWithTimeout(url, fetchFn, timeoutMs);
      if (res.ok) {
        const data = await res.json();
        const item = Array.isArray(data?.data) ? data.data[0] : null;
        if (item) {
          return {
            provider: 'aviationstack',
            status: item.flight_status || null,
            departureTime: item.departure?.estimated || item.departure?.scheduled || null,
            arrivalTime: item.arrival?.estimated || item.arrival?.scheduled || null,
            depTerminal: item.departure?.terminal || null,
            depGate: item.departure?.gate || null,
            arrTerminal: item.arrival?.terminal || null,
            arrGate: item.arrival?.gate || null,
            arrBaggage: item.arrival?.baggage || null,
            registration: item.aircraft?.registration || null,
            aircraftType: item.aircraft?.icao || null,
            aircraftModel: null,
            aircraftBuiltYear: null,
            delayMin: item.arrival?.delay ?? item.departure?.delay ?? null,
            originIata: item.departure?.iata || null,
            originName: item.departure?.airport || null,
            originCity: null,
            originCountry: null,
            destIata: item.arrival?.iata || null,
            destName: item.arrival?.airport || null,
            destCity: null,
            destCountry: null,
          };
        }
      } else {
        await res.body?.cancel?.().catch(() => {});
      }
    } catch {
      // Gracefully fall back to keyless stack
    }
  }

  return null;
}
