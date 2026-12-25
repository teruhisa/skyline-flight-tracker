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

export async function fetchOptionalSchedule(
  { iataCode, icaoCode, date, aviationstackKey, airlabsKey, timeoutMs = 6500 },
  fetchFn = fetch
) {
  const safeAirlabsKey = sanitizeApiKey(airlabsKey);
  if (safeAirlabsKey) {
    const queries = [];
    if (iataCode) queries.push(`flight_iata=${encodeURIComponent(iataCode)}`);
    if (icaoCode && icaoCode !== iataCode) queries.push(`flight_icao=${encodeURIComponent(icaoCode)}`);

    for (const q of queries) {
      try {
        const url = `https://airlabs.co/api/v9/flight?${q}&api_key=${encodeURIComponent(safeAirlabsKey)}`;
        const res = await fetchWithTimeout(url, fetchFn, timeoutMs);
        if (res.ok) {
          const data = await res.json();
          const r = data?.response;
          if (r && !r.error && (r.dep_iata || r.arr_iata || r.status)) {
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
              destIata: r.arr_iata || null,
            };
          }
        } else {
          await res.body?.cancel?.().catch(() => {});
        }
      } catch {
        // Gracefully fall back to keyless stack
      }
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
            destIata: item.arrival?.iata || null,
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
