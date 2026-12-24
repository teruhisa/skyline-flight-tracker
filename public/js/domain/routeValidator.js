import { haversineKm } from './geoMath.js';
import { findAirportByCode, findPrimaryAirport } from './airportLocator.js';

const MAX_TERMINAL_MISMATCH_KM = 120;
const MAX_CORRIDOR_DETOUR_KM = 400;
const MAX_CORRIDOR_DETOUR_RATIO = 0.28;

/**
 * Checks whether a candidate (origin -> destination) route is geographically plausible
 * given an aircraft's live ADS-B position and/or the airport radar context where it was tapped.
 */
export function isRouteConsistentWithPosition(origin, destination, liveAdsb, context = {}) {
  if (!origin || !destination) return false;
  if (
    !Number.isFinite(origin.lat) ||
    !Number.isFinite(origin.lon) ||
    !Number.isFinite(destination.lat) ||
    !Number.isFinite(destination.lon)
  ) {
    return false;
  }

  const routeKm = haversineKm(origin.lat, origin.lon, destination.lat, destination.lon);

  // Check against live ADS-B coordinates if available
  if (liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon)) {
    const distToOrigin = haversineKm(liveAdsb.lat, liveAdsb.lon, origin.lat, origin.lon);
    const distToDest = haversineKm(liveAdsb.lat, liveAdsb.lon, destination.lat, destination.lon);

    const isTakingOff =
      context.phase === 'taking_off' ||
      (!liveAdsb.onGround &&
        liveAdsb.altFt !== null &&
        liveAdsb.altFt <= 16000 &&
        (liveAdsb.verticalRateFpm ?? 0) >= 250);

    const isApproaching =
      context.phase === 'approaching' ||
      (!liveAdsb.onGround &&
        liveAdsb.altFt !== null &&
        liveAdsb.altFt <= 13000 &&
        (liveAdsb.verticalRateFpm ?? 0) <= -250);

    if (isTakingOff) {
      return distToOrigin <= MAX_TERMINAL_MISMATCH_KM;
    }
    if (isApproaching) {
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
      if (context.phase === 'taking_off') return distOrig <= MAX_TERMINAL_MISMATCH_KM;
      if (context.phase === 'approaching') return distDest <= MAX_TERMINAL_MISMATCH_KM;
    }
  }

  return true;
}

/**
 * Resolves the authoritative origin & destination airports for a flight:
 * 1. Live schedule provider (AirLabs / AviationStack) takes priority over static DBs.
 * 2. Static adsbdb.com route is used ONLY if geographically consistent with live ADS-B / radar context.
 * 3. If the static route is stale/mismatched, discard it and anchor the known terminal (e.g. SFO on takeoff).
 */
export function resolveAuthoritativeRoute({
  staticRoute = null,
  schedule = null,
  liveAdsb = null,
  context = {},
}) {
  // 1. Prefer live schedule provider route (AirLabs / AviationStack)
  const schedOrigin = schedule?.originIata ? findAirportByCode(schedule.originIata) : null;
  const schedDest = schedule?.destIata ? findAirportByCode(schedule.destIata) : null;
  if (schedOrigin && schedDest) {
    return {
      origin: schedOrigin,
      destination: schedDest,
      routeStatus: 'live_schedule',
      routeSource: schedule.provider,
      routeNote: null,
      rejectedRoute: null,
    };
  }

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
        routeNote: null,
        rejectedRoute: null,
      };
    }

    // Static route is stale / rotated flight number! Infer known local airport cleanly.
    const rejectedLabel = `${staticRoute.origin.iata || '???'} → ${staticRoute.destination.iata || '???'}`;
    const ctxAirport = context.airportIata ? findAirportByCode(context.airportIata) : null;
    const ctxNearLive =
      ctxAirport &&
      liveAdsb &&
      Number.isFinite(liveAdsb.lat) &&
      Number.isFinite(liveAdsb.lon) &&
      haversineKm(ctxAirport.lat, ctxAirport.lon, liveAdsb.lat, liveAdsb.lon) <= 65;

    const inferredLocal =
      (ctxNearLive ? ctxAirport : null) ||
      (liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon)
        ? findPrimaryAirport(liveAdsb.lat, liveAdsb.lon)
        : null) ||
      ctxAirport;

    const isTakingOff =
      context.phase === 'taking_off' ||
      (liveAdsb && !liveAdsb.onGround && (liveAdsb.verticalRateFpm ?? 0) >= 250 && (liveAdsb.altFt ?? 99999) <= 16000);
    const isApproaching =
      context.phase === 'approaching' ||
      (liveAdsb && !liveAdsb.onGround && (liveAdsb.verticalRateFpm ?? 0) <= -250 && (liveAdsb.altFt ?? 99999) <= 13000);

    const origin = isTakingOff || (!isApproaching && liveAdsb?.onGround) ? inferredLocal : null;
    const destination = isApproaching ? inferredLocal : null;

    return {
      origin,
      destination,
      routeStatus: 'stale_rejected',
      routeSource: null,
      rejectedRoute: rejectedLabel,
      routeNote:
        `Ignored stale free route (${rejectedLabel}) that didn't match this aircraft's live position` +
        (inferredLocal ? ` near ${inferredLocal.iata}` : '') +
        `. Add your free AirLabs key in Settings (⚙) for live destinations.`,
    };
  }

  // 3. No route found at all, but we can still anchor origin/dest from live takeoff/approach context
  const localAirport =
    (liveAdsb && Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon)
      ? findPrimaryAirport(liveAdsb.lat, liveAdsb.lon)
      : null) ||
    (context.airportIata ? findAirportByCode(context.airportIata) : null);

  if (localAirport && context.phase === 'taking_off') {
    return {
      origin: localAirport,
      destination: null,
      routeStatus: 'origin_inferred',
      routeSource: 'live_position',
      routeNote: `Detected live departure near ${localAirport.iata}; destination unavailable in free route DB.`,
      rejectedRoute: null,
    };
  }
  if (localAirport && context.phase === 'approaching') {
    return {
      origin: null,
      destination: localAirport,
      routeStatus: 'dest_inferred',
      routeSource: 'live_position',
      routeNote: `Detected live approach into ${localAirport.iata}; origin unavailable in free route DB.`,
      rejectedRoute: null,
    };
  }

  return {
    origin: schedOrigin || null,
    destination: schedDest || null,
    routeStatus: 'unknown',
    routeSource: null,
    routeNote: null,
    rejectedRoute: null,
  };
}
