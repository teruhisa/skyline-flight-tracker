/**
 * Optional free-tier flight schedule/gate enrichment adapter.
 * Only called when the user explicitly enters their own free API key in Settings.
 */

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
  if (airlabsKey) {
    const queries = [];
    if (iataCode) queries.push(`flight_iata=${encodeURIComponent(iataCode)}`);
    if (icaoCode && icaoCode !== iataCode) queries.push(`flight_icao=${encodeURIComponent(icaoCode)}`);

    for (const q of queries) {
      try {
        const url = `https://airlabs.co/api/v9/flight?${q}&api_key=${encodeURIComponent(airlabsKey)}`;
        const res = await fetchWithTimeout(url, fetchFn, timeoutMs);
        if (res.ok) {
          const data = await res.json();
          const r = data?.response;
          if (r && !r.error && (r.dep_iata || r.arr_iata || r.status)) {
            return {
              provider: 'airlabs',
              status: r.status || null,
              departureTime: r.dep_time_utc || r.dep_time || null,
              arrivalTime: r.arr_time_utc || r.arr_time || null,
              depTerminal: r.dep_terminal || null,
              depGate: r.dep_gate || null,
              arrTerminal: r.arr_terminal || null,
              arrGate: r.arr_gate || null,
              delayMin: r.delayed ?? r.dep_delayed ?? null,
              originIata: r.dep_iata || null,
              destIata: r.arr_iata || null,
            };
          }
        }
      } catch {
        // Gracefully fall back to keyless $0 stack
      }
    }
  }

  if (aviationstackKey) {
    try {
      const params = new URLSearchParams({
        access_key: aviationstackKey,
        flight_iata: iataCode,
      });
      if (date) params.set('flight_date', date);
      // AviationStack free tier uses HTTP or HTTPS depending on plan; try HTTPS first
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
            delayMin: item.departure?.delay ?? null,
            originIata: item.departure?.iata || null,
            destIata: item.arrival?.iata || null,
          };
        }
      }
    } catch {
      // Gracefully fall back to keyless $0 stack
    }
  }

  return null;
}
