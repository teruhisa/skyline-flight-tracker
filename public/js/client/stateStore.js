const STORAGE_KEY = 'skyline_flight_tracker_v1';

const DEFAULT_PERSISTED = {
  primaryAirport: null,
  trips: [],
  activeFlightId: null,
  watchedFlightCode: '',
  cachedPacks: {},
  unitedTelemetryByFlight: {},
  settings: {
    googleClientId: '',
    googleIcsUrl: '',
    airlabsKey: '',
    aviationstackKey: '',
    commercialOnly: true,
    keyHintDismissed: false,
    tempUnit: 'F',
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
      settings: isPlainObject(state.settings) ? state.settings : { ...DEFAULT_PERSISTED.settings },
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toPersist));
    return true;
  } catch {
    // Storage quota or private browsing mode
    return false;
  }
}
