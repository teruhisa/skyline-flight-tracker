import { AIRPORTS, PEER_ONLY_AIRPORTS } from '../data/airports.js';
import { haversineKm } from './geoMath.js';
import { findAirportByCode, findPrimaryAirport } from './airportLocator.js';
import { isDepartureLineupOrRoll } from './runwayQueueManager.js';

const ALL_KNOWN_AIRPORTS = Object.freeze([...AIRPORTS, ...PEER_ONLY_AIRPORTS]);

const MAX_TERMINAL_MISMATCH_KM = 120;
const MAX_GROUND_MISMATCH_KM = 12;
const MAX_CONTEXT_ANCHOR_KM = 65;
const MAX_LOW_ALT_TERMINAL_KM = 12;
const MAX_LOW_ALT_TERMINAL_FT = 3500;
const PEER_ENDPOINT_BYPASS_RATIO = 0.7;
const MAX_CORRIDOR_DETOUR_KM = 400;
const MAX_CORRIDOR_DETOUR_RATIO = 0.28;

function isDepartingContext(liveAdsb, context = {}) {
  if (context.phase === 'taking_off') return true;
  if (context.phase === 'approaching') return false;
  if (
    liveAdsb &&
    !liveAdsb.onGround &&
    liveAdsb.altFt !== null &&
    liveAdsb.altFt <= 16000 &&
    (liveAdsb.verticalRateFpm ?? 0) >= 250
  ) {
    return true;
  }
  if (context.phase === 'taxiing' && context.holdingShort === true) {
    return true;
  }
  if (
    liveAdsb &&
    context.phase !== 'ground' &&
    !isApproachingContext(liveAdsb, context)
  ) {
    const terminalIata =
      context.airportIata ||
      (hasLiveCoords(liveAdsb)
        ? findPrimaryAirport(liveAdsb.lat, liveAdsb.lon, ALL_KNOWN_AIRPORTS)?.iata
        : null);
    if (terminalIata && isDepartureLineupOrRoll(liveAdsb, terminalIata)) {
      return true;
    }
  }
  return false;
}

function isSurfacePhaseContext(context = {}) {
  return context.phase === 'taxiing' || context.phase === 'ground';
}

function isSurfaceLiveAdsb(liveAdsb) {
  return Boolean(
    liveAdsb &&
      (liveAdsb.onGround ||
        (Number.isFinite(liveAdsb.altFt) &&
          liveAdsb.altFt <= 150 &&
          (liveAdsb.groundSpeedKt ?? 0) < 75))
  );
}

function hasLiveCoords(liveAdsb) {
  return Boolean(liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon));
}

function isSurfaceContext(liveAdsb, context = {}) {
  return isSurfaceLiveAdsb(liveAdsb) || (!hasLiveCoords(liveAdsb) && isSurfacePhaseContext(context));
}

function getAirportCode(airport) {
  return String(airport?.iata || '').trim().toUpperCase();
}

/**
 * Checks whether a candidate terminal endpoint (origin or destination) matches the aircraft's
 * physical terminal when on the ground or in a low-altitude/contextual terminal phase,
 * preventing neighboring metro airports (e.g. OAK/SJC at SFO, LGA/EWR at JFK, NRT at HND)
 * from passing the wide 120 km terminal radius.
 */
function isEndpointConsistentWithTerminal(endpoint, liveAdsb, context = {}, mode = 'ground') {
  const endpointCode = getAirportCode(endpoint);
  if (!endpointCode) return false;

  const ctxCode = String(context.airportIata || '').trim().toUpperCase();
  const ctxAirport = ctxCode ? findAirportByCode(ctxCode, ALL_KNOWN_AIRPORTS) : null;
  const endpointHasCoords = hasCoords(endpoint);

  if (hasLiveCoords(liveAdsb)) {
    const nearest = findPrimaryAirport(liveAdsb.lat, liveAdsb.lon, ALL_KNOWN_AIRPORTS);
    const distToNearest = nearest
      ? haversineKm(liveAdsb.lat, liveAdsb.lon, nearest.lat, nearest.lon)
      : Infinity;
    const distToCtx = ctxAirport
      ? haversineKm(liveAdsb.lat, liveAdsb.lon, ctxAirport.lat, ctxAirport.lon)
      : Infinity;

    if (!endpointHasCoords) {
      if (ctxCode) return endpointCode === ctxCode;
      if (mode === 'ground' && nearest && distToNearest <= MAX_GROUND_MISMATCH_KM) {
        return endpointCode === getAirportCode(nearest);
      }
      if (
        (mode === 'departing' || mode === 'approaching') &&
        nearest &&
        distToNearest <= MAX_LOW_ALT_TERMINAL_KM &&
        Number.isFinite(liveAdsb.altFt) &&
        liveAdsb.altFt <= MAX_LOW_ALT_TERMINAL_FT
      ) {
        return endpointCode === getAirportCode(nearest);
      }
      return true;
    }

    const distToEndpoint = haversineKm(liveAdsb.lat, liveAdsb.lon, endpoint.lat, endpoint.lon);
    const maxDistKm = mode === 'ground' ? MAX_GROUND_MISMATCH_KM : MAX_TERMINAL_MISMATCH_KM;
    if (distToEndpoint > maxDistKm) return false;

    // On the airfield surface, reject any peer metro airport when anchored at a different field
    if (mode === 'ground') {
      if (nearest && distToNearest <= MAX_GROUND_MISMATCH_KM && endpointCode !== getAirportCode(nearest)) {
        return false;
      }
      if (ctxAirport && distToCtx <= MAX_GROUND_MISMATCH_KM && endpointCode !== ctxCode) {
        return false;
      }
      return true;
    }

    // In explicit takeoff/approach radar context, anchor the terminal endpoint strictly to the hub
    // so leaked peer metro flights (e.g. LGA->ATL at JFK, LAS->OAK at SFO) never validate as hub flights.
    const explicitMatchingPhase =
      (mode === 'departing' && context.phase === 'taking_off') ||
      (mode === 'approaching' && context.phase === 'approaching');
    if (
      explicitMatchingPhase &&
      ctxAirport &&
      distToCtx <= MAX_CONTEXT_ANCHOR_KM &&
      endpointCode !== ctxCode
    ) {
      return false;
    }

    // Even without radar context (e.g. direct flight lookup), reject peer metro endpoints at low terminal altitude
    // unless already explicitly matched to the active radar hub (e.g. CDG 08R passing near LBG, EWR 22R near TEB).
    if (
      !(explicitMatchingPhase && endpointCode === ctxCode) &&
      nearest &&
      distToNearest <= MAX_LOW_ALT_TERMINAL_KM &&
      Number.isFinite(liveAdsb.altFt) &&
      liveAdsb.altFt <= MAX_LOW_ALT_TERMINAL_FT &&
      endpointCode !== getAirportCode(nearest) &&
      distToNearest < distToEndpoint * PEER_ENDPOINT_BYPASS_RATIO
    ) {
      return false;
    }

    return true;
  }

  // No live ADS-B coords: anchor strictly to the radar context airport when known
  if (ctxCode) return endpointCode === ctxCode;
  return Boolean(endpointHasCoords);
}

function isApproachingContext(liveAdsb, context = {}) {
  return (
    context.phase === 'approaching' ||
    Boolean(
      liveAdsb &&
        !liveAdsb.onGround &&
        liveAdsb.altFt !== null &&
        liveAdsb.altFt <= 13000 &&
        (liveAdsb.verticalRateFpm ?? 0) <= -250
    )
  );
}

function hasCoords(airport) {
  return Boolean(airport && Number.isFinite(airport.lat) && Number.isFinite(airport.lon));
}

function resolveScheduleAirport(iata, meta = {}) {
  const clean = String(iata || '').trim().toUpperCase();
  if (!/^[A-Z]{3,4}$/.test(clean)) return null;
  const known = findAirportByCode(clean, ALL_KNOWN_AIRPORTS);
  if (known) return known;
  return {
    iata: clean,
    icao: null,
    name: meta.name || `${clean} Airport`,
    city: meta.city || clean,
    country: meta.country || '',
    lat: null,
    lon: null,
  };
}

/**
 * Checks whether a candidate (origin -> destination) route is geographically plausible
 * given an aircraft's live ADS-B position and/or the airport radar context where it was tapped.
 */
export function isRouteConsistentWithPosition(origin, destination, liveAdsb, context = {}) {
  if (!origin || !destination) return false;

  const origHasCoords = hasCoords(origin);
  const destHasCoords = hasCoords(destination);
  const departing = isDepartingContext(liveAdsb, context);
  const approaching = isApproachingContext(liveAdsb, context);
  const liveHasCoords = hasLiveCoords(liveAdsb);
  const surface = isSurfaceContext(liveAdsb, context);

  if (departing) {
    return isEndpointConsistentWithTerminal(origin, liveAdsb, context, 'departing');
  }
  if (approaching) {
    return isEndpointConsistentWithTerminal(destination, liveAdsb, context, 'approaching');
  }
  if (surface) {
    return (
      isEndpointConsistentWithTerminal(origin, liveAdsb, context, 'ground') ||
      isEndpointConsistentWithTerminal(destination, liveAdsb, context, 'ground')
    );
  }

  // Enroute check when both endpoints and live position have coordinates
  if (origHasCoords && destHasCoords && liveHasCoords) {
    const routeKm = haversineKm(origin.lat, origin.lon, destination.lat, destination.lon);
    const distToOrigin = haversineKm(liveAdsb.lat, liveAdsb.lon, origin.lat, origin.lon);
    const distToDest = haversineKm(liveAdsb.lat, liveAdsb.lon, destination.lat, destination.lon);
    const detourKm = distToOrigin + distToDest - routeKm;
    const allowedDetour = Math.max(MAX_CORRIDOR_DETOUR_KM, routeKm * MAX_CORRIDOR_DETOUR_RATIO);
    if (detourKm > allowedDetour) {
      return false;
    }
  }

  if (!origHasCoords || !destHasCoords) {
    return Boolean(origin.iata && destination.iata);
  }

  return true;
}

/**
 * Verifies a schedule provider leg (AirLabs / AviationStack) does not represent a stale
 * prior landed leg (e.g. inbound XXX -> SFO "landed" when DL2006 is actively departing SFO).
 */
export function isScheduleConsistentWithContext(
  schedOrigin,
  schedDest,
  schedule,
  liveAdsb,
  context = {}
) {
  if (!schedOrigin || !schedDest) return false;
  if (!isRouteConsistentWithPosition(schedOrigin, schedDest, liveAdsb, context)) {
    return false;
  }

  // Note: on-ground 'taxiing' aircraft may have just landed (status: 'landed', dest === airport)
  // so only reject 'landed' when the aircraft is confirmed airborne (taking_off / approaching / climbing)
  const statusLower = String(schedule?.status || '').trim().toLowerCase();
  const isActivelyAirborne =
    context.phase === 'taking_off' ||
    context.phase === 'approaching' ||
    Boolean(liveAdsb && !liveAdsb.onGround && (liveAdsb.altFt ?? 0) >= 300);

  if (statusLower === 'landed' && isActivelyAirborne) {
    return false;
  }

  return true;
}

/**
 * Resolves the authoritative origin & destination airports for a flight:
 * 1. Live schedule provider (AirLabs / AviationStack) takes priority ONLY if consistent with live context.
 * 2. Static adsbdb.com route is used ONLY if geographically consistent with live ADS-B / radar context.
 * 3. If routes are stale/mismatched (e.g. prior landed leg), discard them and anchor the known terminal.
 */
export function resolveAuthoritativeRoute({
  staticRoute = null,
  schedule = null,
  liveAdsb = null,
  context = {},
}) {
  let rejectedScheduleLabel = null;
  let scheduleValid = Boolean(schedule);

  // 1. Prefer live schedule provider route (AirLabs / AviationStack) when consistent with live position/phase
  const schedOrigin = schedule?.originIata
    ? resolveScheduleAirport(schedule.originIata, {
        name: schedule.originName,
        city: schedule.originCity,
        country: schedule.originCountry,
      })
    : null;
  const schedDest = schedule?.destIata
    ? resolveScheduleAirport(schedule.destIata, {
        name: schedule.destName,
        city: schedule.destCity,
        country: schedule.destCountry,
      })
    : null;
  if (schedOrigin && schedDest) {
    if (isScheduleConsistentWithContext(schedOrigin, schedDest, schedule, liveAdsb, context)) {
      return {
        origin: schedOrigin,
        destination: schedDest,
        routeStatus: 'live_schedule',
        routeSource: schedule.provider,
        scheduleValid: true,
        routeNote: null,
        rejectedRoute: null,
      };
    }
    scheduleValid = false;
    rejectedScheduleLabel = `${schedOrigin.iata || '???'} → ${schedDest.iata || '???'}`;
  } else if (schedule) {
    const statusLower = String(schedule.status || '').trim().toLowerCase();
    const isActivelyMoving =
      context.phase === 'taking_off' ||
      context.phase === 'taxiing' ||
      context.phase === 'approaching' ||
      Boolean(liveAdsb && !liveAdsb.onGround && (liveAdsb.altFt ?? 0) >= 300);
    if (statusLower === 'landed' && isActivelyMoving) {
      scheduleValid = false;
    }
  }

  const inferLocalAirport = () => {
    const ctxAirport = context.airportIata
      ? findAirportByCode(context.airportIata, ALL_KNOWN_AIRPORTS)
      : null;
    const ctxNearLive =
      ctxAirport &&
      liveAdsb &&
      Number.isFinite(liveAdsb.lat) &&
      Number.isFinite(liveAdsb.lon) &&
      haversineKm(ctxAirport.lat, ctxAirport.lon, liveAdsb.lat, liveAdsb.lon) <= MAX_CONTEXT_ANCHOR_KM;

    return (
      (ctxNearLive ? ctxAirport : null) ||
      (liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon)
        ? findPrimaryAirport(liveAdsb.lat, liveAdsb.lon, ALL_KNOWN_AIRPORTS)
        : null) ||
      ctxAirport
    );
  };

  // 2. Validate static adsbdb.com route against live aircraft position & radar context
  if (staticRoute?.origin && staticRoute?.destination) {
    const consistent = isRouteConsistentWithPosition(
      staticRoute.origin,
      staticRoute.destination,
      liveAdsb,
      context
    );
    if (consistent) {
      return {
        origin: staticRoute.origin,
        destination: staticRoute.destination,
        routeStatus: 'verified_static',
        routeSource: staticRoute.provider || 'adsbdb.com',
        scheduleValid,
        routeNote: rejectedScheduleLabel
          ? `Ignored prior landed schedule leg (${rejectedScheduleLabel}); using verified departure route.`
          : null,
        rejectedRoute: rejectedScheduleLabel,
      };
    }

    // Static route is stale / rotated flight number! Infer known local airport cleanly.
    const rejectedLabel = rejectedScheduleLabel || `${staticRoute.origin.iata || '???'} → ${staticRoute.destination.iata || '???'}`;
    const inferredLocal = inferLocalAirport();
    const departing = isDepartingContext(liveAdsb, context);
    const approaching = isApproachingContext(liveAdsb, context);
    const surface = isSurfaceContext(liveAdsb, context);

    const origin = departing || (!approaching && surface) ? inferredLocal : null;
    const destination = approaching ? inferredLocal : null;

    return {
      origin,
      destination,
      routeStatus: 'stale_rejected',
      routeSource: null,
      scheduleValid,
      rejectedRoute: rejectedLabel,
      routeNote: rejectedScheduleLabel
        ? `Ignored prior landed leg (${rejectedScheduleLabel}) that didn't match this live departure${inferredLocal ? ` from ${inferredLocal.iata}` : ''}.`
        : `Ignored stale free route (${rejectedLabel}) that didn't match this aircraft's live position` +
          (inferredLocal ? ` near ${inferredLocal.iata}` : '') +
          `. Add your free AirLabs key in Settings (⚙) for live destinations.`,
    };
  }

  // 3. No valid static route found, anchor origin/dest from live takeoff/taxi/approach context
  const localAirport = inferLocalAirport();
  const departing = isDepartingContext(liveAdsb, context);
  const approaching = isApproachingContext(liveAdsb, context);

  if (localAirport && (departing || context.phase === 'taxiing')) {
    return {
      origin: localAirport,
      destination: null,
      routeStatus: rejectedScheduleLabel ? 'stale_rejected' : 'origin_inferred',
      routeSource: rejectedScheduleLabel ? null : 'live_position',
      scheduleValid,
      routeNote: rejectedScheduleLabel
        ? `Ignored prior landed leg (${rejectedScheduleLabel}) that didn't match this live departure from ${localAirport.iata}.`
        : `Detected live departure near ${localAirport.iata}; destination unavailable in free route DB.`,
      rejectedRoute: rejectedScheduleLabel,
    };
  }
  if (localAirport && approaching) {
    return {
      origin: null,
      destination: localAirport,
      routeStatus: rejectedScheduleLabel ? 'stale_rejected' : 'dest_inferred',
      routeSource: rejectedScheduleLabel ? null : 'live_position',
      scheduleValid,
      routeNote: rejectedScheduleLabel
        ? `Ignored prior leg (${rejectedScheduleLabel}) that didn't match this live approach into ${localAirport.iata}.`
        : `Detected live approach into ${localAirport.iata}; origin unavailable in free route DB.`,
      rejectedRoute: rejectedScheduleLabel,
    };
  }

  return {
    origin: scheduleValid ? schedOrigin || null : null,
    destination: scheduleValid ? schedDest || null : null,
    routeStatus: 'unknown',
    routeSource: null,
    scheduleValid,
    routeNote: null,
    rejectedRoute: rejectedScheduleLabel,
  };
}
