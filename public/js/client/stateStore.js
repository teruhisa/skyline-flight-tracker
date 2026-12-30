const STORAGE_KEY = 'skyline_flight_tracker_v1';

const DEFAULT_PERSISTED = {
  primaryAirport: null,
  trips: [],
  activeFlightId: null,
  watchedFlightCode: '',
  cachedPacks: {},
  unitedTelemetryByFlight: {},
  knownArrivalsByAirport: {},
  settings: {
    googleClientId: '',
    googleIcsUrl: '',
    airlabsKey: '',
    aviationstackKey: '',
    commercialOnly: true,
    keyHintDismissed: false,
    tempUnit: 'F',
    atcByoStreams: {},
  },
};

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function sanitizeTrip(trip) {
  if (!isPlainObject(trip)) return null;
  const { confirmationCode: _dropPnr, ...safe } = trip;
  return safe;
}

function sanitizeKnownArrivalsByAirport(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [rawIata, rawMap] of Object.entries(raw)) {
    const iata = String(rawIata || '').trim().toUpperCase();
    if (!/^[A-Z]{3,4}$/.test(iata) || !isPlainObject(rawMap)) continue;
    const cleanMap = {};
    for (const [rawKey, rawTs] of Object.entries(rawMap)) {
      const key = String(rawKey || '').trim().toUpperCase();
      const ts = Number(rawTs);
      if (!key || !Number.isFinite(ts) || ts <= 0) continue;
      cleanMap[key] = ts;
    }
    if (Object.keys(cleanMap).length > 0) out[iata] = cleanMap;
  }
  return out;
}

function sanitizeAtcByoStreams(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [rawIata, entry] of Object.entries(raw)) {
    const iata = String(rawIata || '').trim().toUpperCase();
    if (!/^[A-Z]{3,4}$/.test(iata)) continue;
    const rawUrl = typeof entry === 'string' ? entry.trim() : typeof entry?.url === 'string' ? entry.url.trim() : '';
    if (!rawUrl || !rawUrl.startsWith('https://') || rawUrl.length > 512) continue;
    const label =
      typeof entry === 'object' && typeof entry?.label === 'string' && entry.label.trim()
        ? entry.label.trim().slice(0, 60)
        : '';
    out[iata] = label ? { url: rawUrl, label } : { url: rawUrl };
  }
  return out;
}

export function loadPersistedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_PERSISTED);
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return structuredClone(DEFAULT_PERSISTED);

    const rawSettings = isPlainObject(parsed.settings) ? parsed.settings : {};
    return {
      primaryAirport: isPlainObject(parsed.primaryAirport) ? parsed.primaryAirport : null,
      trips: Array.isArray(parsed.trips) ? parsed.trips.map(sanitizeTrip).filter(Boolean) : [],
      activeFlightId: typeof parsed.activeFlightId === 'string' ? parsed.activeFlightId : null,
      watchedFlightCode: typeof parsed.watchedFlightCode === 'string' ? parsed.watchedFlightCode : '',
      cachedPacks: isPlainObject(parsed.cachedPacks) ? parsed.cachedPacks : {},
      unitedTelemetryByFlight: isPlainObject(parsed.unitedTelemetryByFlight)
        ? parsed.unitedTelemetryByFlight
        : {},
      knownArrivalsByAirport: sanitizeKnownArrivalsByAirport(parsed.knownArrivalsByAirport),
      settings: {
        googleClientId: typeof rawSettings.googleClientId === 'string' ? rawSettings.googleClientId : '',
        googleIcsUrl: typeof rawSettings.googleIcsUrl === 'string' ? rawSettings.googleIcsUrl : '',
        airlabsKey: typeof rawSettings.airlabsKey === 'string' ? rawSettings.airlabsKey : '',
        aviationstackKey:
          typeof rawSettings.aviationstackKey === 'string' ? rawSettings.aviationstackKey : '',
        commercialOnly:
          typeof rawSettings.commercialOnly === 'boolean' ? rawSettings.commercialOnly : true,
        keyHintDismissed: Boolean(rawSettings.keyHintDismissed),
        tempUnit: rawSettings.tempUnit === 'C' ? 'C' : 'F',
        atcByoStreams: sanitizeAtcByoStreams(rawSettings.atcByoStreams),
      },
    };
  } catch {
    return structuredClone(DEFAULT_PERSISTED);
  }
}

export function savePersistedState(state) {
  try {
    const toPersist = {
      primaryAirport: state.primaryAirport ?? null,
      trips: Array.isArray(state.trips) ? state.trips.map(sanitizeTrip).filter(Boolean) : [],
      activeFlightId: state.activeFlightId ?? null,
      watchedFlightCode: state.watchedFlightCode || '',
      cachedPacks: isPlainObject(state.cachedPacks) ? state.cachedPacks : {},
      unitedTelemetryByFlight: isPlainObject(state.unitedTelemetryByFlight)
        ? state.unitedTelemetryByFlight
        : {},
      knownArrivalsByAirport: sanitizeKnownArrivalsByAirport(state.knownArrivalsByAirport),
      settings: isPlainObject(state.settings)
        ? {
            ...state.settings,
            atcByoStreams: sanitizeAtcByoStreams(state.settings.atcByoStreams),
          }
        : { ...DEFAULT_PERSISTED.settings },
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toPersist));
    return true;
  } catch {
    // Storage quota or private browsing mode
    return false;
  }
}
