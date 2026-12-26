import { haversineKm } from './geoMath.js';
import { findAirportByCode, findPrimaryAirport } from './airportLocator.js';

const MAX_TERMINAL_MISMATCH_KM = 120;
const MAX_CORRIDOR_DETOUR_KM = 400;
const MAX_CORRIDOR_DETOUR_RATIO = 0.28;

function isDepartingContext(liveAdsb, context = {}) {
  return (
    context.phase === 'taking_off' ||
    Boolean(
      liveAdsb &&
        !liveAdsb.onGround &&
        liveAdsb.altFt !== null &&
        liveAdsb.altFt <= 16000 &&
        (liveAdsb.verticalRateFpm ?? 0) >= 250
    )
  );
}

function isTaxiingContext(liveAdsb, context = {}) {
  return context.phase === 'taxiing' || Boolean(liveAdsb?.onGround);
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
  const known = findAirportByCode(clean);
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

  // If one endpoint is an unmapped regional/spoke IATA (no coords), still validate against the known anchor
  if (!origHasCoords || !destHasCoords) {
    const ctxCode = String(context.airportIata || '').trim().toUpperCase();
    if (departing) {
      if (origHasCoords && liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon)) {
        return haversineKm(liveAdsb.lat, liveAdsb.lon, origin.lat, origin.lon) <= MAX_TERMINAL_MISMATCH_KM;
      }
      if (ctxCode) return String(origin.iata || '').toUpperCase() === ctxCode;
    }
    if (approaching) {
      if (destHasCoords && liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon)) {
        return haversineKm(liveAdsb.lat, liveAdsb.lon, destination.lat, destination.lon) <= MAX_TERMINAL_MISMATCH_KM;
      }
      if (ctxCode) return String(destination.iata || '').toUpperCase() === ctxCode;
    }
    if (isTaxiingContext(liveAdsb, context) && ctxCode) {
      return (
        String(origin.iata || '').toUpperCase() === ctxCode ||
        String(destination.iata || '').toUpperCase() === ctxCode
      );
    }
    return Boolean(origin.iata && destination.iata);
  }

  const routeKm = haversineKm(origin.lat, origin.lon, destination.lat, destination.lon);

  // Check against live ADS-B coordinates if available
  if (liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon)) {
    const distToOrigin = haversineKm(liveAdsb.lat, liveAdsb.lon, origin.lat, origin.lon);
    const distToDest = haversineKm(liveAdsb.lat, liveAdsb.lon, destination.lat, destination.lon);

    if (departing) {
      return distToOrigin <= MAX_TERMINAL_MISMATCH_KM;
    }
    if (approaching) {
      return distToDest <= MAX_TERMINAL_MISMATCH_KM;
    }
    if (liveAdsb.onGround) {
      return Math.min(distToOrigin, distToDest) <= MAX_TERMINAL_MISMATCH_KM;
    }

    // Enroute check: aircraft should lie near the great-circle corridor between origin & destination
    const detourKm = distToOrigin + distToDest - routeKm;
    const allowedDetour = Math.max(MAX_CORRIDOR_DETOUR_KM, routeKm * MAX_CORRIDOR_DETOUR_RATIO);
    if (detourKm > allowedDetour) {
      return false;
    }
  }

  // Fallback check if no live ADS-B fix, but user tapped from a specific airport's radar
  if (context.airportIata) {
    const ctxAirport = findAirportByCode(context.airportIata);
    if (ctxAirport) {
      const distOrig = haversineKm(ctxAirport.lat, ctxAirport.lon, origin.lat, origin.lon);
      const distDest = haversineKm(ctxAirport.lat, ctxAirport.lon, destination.lat, destination.lon);
      if (context.phase === 'taking_off') {
        return distOrig <= MAX_TERMINAL_MISMATCH_KM;
      }
      if (context.phase === 'taxiing') {
        // Taxiing on the airfield can be either taxi-out (origin) OR taxi-in after landing (destination)
        return Math.min(distOrig, distDest) <= MAX_TERMINAL_MISMATCH_KM;
      }
      if (context.phase === 'approaching') return distDest <= MAX_TERMINAL_MISMATCH_KM;
    }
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
    const ctxAirport = context.airportIata ? findAirportByCode(context.airportIata) : null;
    const ctxNearLive =
      ctxAirport &&
      liveAdsb &&
      Number.isFinite(liveAdsb.lat) &&
      Number.isFinite(liveAdsb.lon) &&
      haversineKm(ctxAirport.lat, ctxAirport.lon, liveAdsb.lat, liveAdsb.lon) <= 65;

    return (
      (ctxNearLive ? ctxAirport : null) ||
      (liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon)
        ? findPrimaryAirport(liveAdsb.lat, liveAdsb.lon)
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

    const origin = departing || (!approaching && liveAdsb?.onGround) ? inferredLocal : null;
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
