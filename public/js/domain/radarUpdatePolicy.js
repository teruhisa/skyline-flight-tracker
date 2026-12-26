import { classifyAirportAircraft } from './airportActivityClassifier.js';
import { isFlightDateWithinLiveWindow } from './flightCodeParser.js';
import { haversineNm } from './geoMath.js';

/**
 * Single-responsibility live radar polling policy and dual-cadence activity merger.
 *
 * - Airborne aircraft refresh every 12s when zoomed into active runways (25s zoomed out),
 *   balancing smooth live glide with Cloudflare Pages Free Plan quota & ADS-B fair use.
 * - Steps down to 30s after 5 min of inactivity and auto-pauses after 10 min idle.
 * - Backs off to 45s automatically if upstream ADS-B providers report unavailability/429.
 * - On-ground aircraft refresh every 30s to avoid visual noise and unnecessary churn.
 * - Active Route tab flights (both saved trips and temporary previews) refresh live ADS-B every 90s.
 */

export const POLL_POLICY = Object.freeze({
  zoomedInMinZoom: 10,
  airborneZoomedInMs: 15000,
  airborneZoomedOutMs: 25000,
  airlabsPollMs: 30000,
  groundRefreshMs: 30000,
  routeLiveRefreshMs: 90 * 1000,
  idleStepDownAfterMs: 5 * 60 * 1000,
  idleStepDownMs: 30000,
  idlePauseAfterMs: 10 * 60 * 1000,
  outageBackoffMs: 45000,
});

export const ROUTE_LIVE_REFRESH_MS = POLL_POLICY.routeLiveRefreshMs;

export function getAirbornePollIntervalMs({
  zoom = 10,
  activeTab = 'airport',
  isVisible = true,
  isOnline = true,
  idleMs = 0,
  upstreamUnavailable = false,
  radarSource = 'free',
} = {}) {
  if (!isVisible || !isOnline || activeTab !== 'airport') return null;
  if (idleMs >= POLL_POLICY.idlePauseAfterMs) return null;
  if (upstreamUnavailable) return POLL_POLICY.outageBackoffMs;
  if (radarSource === 'airlabs') return POLL_POLICY.airlabsPollMs;
  if (idleMs >= POLL_POLICY.idleStepDownAfterMs) return POLL_POLICY.idleStepDownMs;
  return Number(zoom) >= POLL_POLICY.zoomedInMinZoom
    ? POLL_POLICY.airborneZoomedInMs
    : POLL_POLICY.airborneZoomedOutMs;
}

export function shouldRefreshGround({ lastGroundSyncMs = 0, nowMs = Date.now(), force = false } = {}) {
  if (force || !lastGroundSyncMs) return true;
  return nowMs - lastGroundSyncMs >= POLL_POLICY.groundRefreshMs;
}

/**
 * Merges a fresh ADS-B airport snapshot with the previous snapshot using dual cadence:
 * always updates airborne (takingOff, approaching, overflight), and only updates ground
 * when ground cadence elapses or force=true.
 */
export function mergeAirportActivity(
  prevActivity,
  freshActivity,
  { nowMs = Date.now(), lastGroundSyncMs = 0, forceGround = false } = {}
) {
  if (!freshActivity) return { activity: prevActivity, groundUpdated: false };
  const sameAirport = prevActivity?.airport?.iata && prevActivity.airport.iata === freshActivity.airport?.iata;
  const updateGround =
    !sameAirport || shouldRefreshGround({ lastGroundSyncMs, nowMs, force: forceGround });

  const takingOff = freshActivity.takingOff || [];
  const taxiing = freshActivity.taxiing || [];
  const approaching = freshActivity.approaching || [];
  const overflight = freshActivity.overflight || [];

  let ground;
  if (updateGround) {
    ground = freshActivity.ground || [];
  } else {
    // Keep previous parked ground list, dropping any aircraft that just began taxiing or took off
    const activeHexes = new Set(
      [...takingOff, ...taxiing, ...approaching, ...overflight]
        .map((a) => a?.hex)
        .filter(Boolean)
    );
    ground = (prevActivity.ground || []).filter((a) => !a?.hex || !activeHexes.has(a.hex));
  }

  const active = takingOff.length + taxiing.length + approaching.length;
  const activity = {
    ...freshActivity,
    takingOff,
    taxiing,
    approaching,
    overflight,
    ground,
    counts: {
      takingOff: takingOff.length,
      taxiing: taxiing.length,
      ground: ground.length,
      approaching: approaching.length,
      overflight: overflight.length,
      active,
      total: active + ground.length + overflight.length,
    },
  };

  return { activity, groundUpdated: updateGround };
}

function hasAirportCoords(ap) {
  return Boolean(ap && Number.isFinite(ap.lat) && Number.isFinite(ap.lon));
}

/**
 * Determines whether a flight shown on the Route tab (saved OR temporary preview)
 * needs a live ADS-B / route refresh right now.
 */
export function shouldRefreshRouteTelemetry(
  flight,
  {
    isOnline = true,
    routeLookupInFlight = false,
    routeLookupFlightId = null,
    routeRefreshAtByFlightId = {},
    nowMs = Date.now(),
  } = {}
) {
  if (!flight || !flight.flightCode || !isOnline) return false;
  if (flight.source === 'united_wifi' && flight.isDemoSample === true) return false;
  if (routeLookupInFlight && routeLookupFlightId === flight.id) return false;

  const lastAttempt = routeRefreshAtByFlightId?.[flight.id] || 0;
  if (nowMs - lastAttempt < ROUTE_LIVE_REFRESH_MS) return false;

  // Only refresh if liveAdsb is missing or stale (>= 90s old) and flight date is within ±1 day
  const adsbTs = flight.liveAdsb?.updatedAt ? Date.parse(flight.liveAdsb.updatedAt) : NaN;
  if (Number.isFinite(adsbTs) && nowMs - adsbTs < ROUTE_LIVE_REFRESH_MS) return false;
  if (!isFlightDateWithinLiveWindow(flight.date, nowMs)) return false;

  return true;
}

/**
 * Infers flight phase for a raw /api/flight-lookup liveAdsb snapshot using the existing
 * airport classifier relative to the closer of origin/destination.
 */
export function resolveLiveAdsbPhase(liveAdsb, origin = null, destination = null) {
  if (!liveAdsb || typeof liveAdsb !== 'object') return null;
  if (liveAdsb.phase) return liveAdsb.phase;

  const hasPos = Number.isFinite(liveAdsb.lat) && Number.isFinite(liveAdsb.lon);
  const originOk = hasAirportCoords(origin);
  const destOk = hasAirportCoords(destination);

  if (hasPos && (originOk || destOk)) {
    let targetAirport = null;
    if (originOk && destOk) {
      const originDist = haversineNm(origin.lat, origin.lon, liveAdsb.lat, liveAdsb.lon);
      const destDist = haversineNm(destination.lat, destination.lon, liveAdsb.lat, liveAdsb.lon);
      targetAirport = destDist < originDist ? destination : origin;
    } else {
      targetAirport = originOk ? origin : destination;
    }

    const candidate = {
      ...liveAdsb,
      hex: liveAdsb.hex || 'route-live',
      onGround: Boolean(liveAdsb.onGround),
      depIata: liveAdsb.depIata || origin?.iata || null,
      arrIata: liveAdsb.arrIata || destination?.iata || null,
    };
    const classified = classifyAirportAircraft([candidate], targetAirport);
    const matched =
      classified.takingOff[0] ||
      classified.taxiing[0] ||
      classified.approaching[0] ||
      classified.ground[0] ||
      classified.overflight[0] ||
      null;
    if (matched?.phase) return matched.phase;
  }

  if (liveAdsb.onGround) {
    return (liveAdsb.groundSpeedKt ?? 0) >= 3 ? 'taxiing' : 'ground';
  }
  return null;
}

/**
 * Builds the originating radar context sent on Route tab refreshes so temporary preview
 * flights keep their terminal/phase anchor (preventing overflight corridors from hijacking
 * final approaches or departures when live ADS-B vertical rate or callsign lookup drops out).
 */
export function buildRouteRefreshContext(flight) {
  if (!flight?.isTemporaryPreview) return {};
  const ctx = flight.previewContext;
  if (!ctx || typeof ctx !== 'object') return {};
  const out = {};
  if (ctx.airportIata) out.airportIata = String(ctx.airportIata).trim().toUpperCase();
  if (ctx.phase) out.phase = ctx.phase;
  if (ctx.phase === 'taxiing' && ctx.holdingShort === true) out.holdingShort = true;
  if (ctx.runwayId) out.runwayId = String(ctx.runwayId).trim().toUpperCase();
  return out;
}

/**
 * Merges a live /api/flight-lookup refresh into an existing saved or temporary preview flight,
 * replacing stale liveAdsb (or clearing it if the aircraft left ADS-B coverage), replacing
 * rejected route endpoints/schedule metadata when routeStatus is 'stale_rejected', and
 * preserving preview identity flags so preview flights never convert into persisted trips implicitly.
 */
export function mergeRefreshedRouteFlight(prevFlight, freshFlight) {
  if (!prevFlight) return null;
  if (!freshFlight) return prevFlight;

  const isStaleRejected = freshFlight.routeStatus === 'stale_rejected';
  const prevOriginIata = prevFlight.origin?.iata ? String(prevFlight.origin.iata).toUpperCase() : null;
  const prevDestIata = prevFlight.destination?.iata
    ? String(prevFlight.destination.iata).toUpperCase()
    : null;
  const freshOriginIata = freshFlight.origin?.iata
    ? String(freshFlight.origin.iata).toUpperCase()
    : null;
  const freshDestIata = freshFlight.destination?.iata
    ? String(freshFlight.destination.iata).toUpperCase()
    : null;
  const hasConflictingUnitedRoute = Boolean(
    !isStaleRejected &&
      prevFlight.source === 'united_wifi' &&
      hasAirportCoords(prevFlight.origin) &&
      hasAirportCoords(prevFlight.destination) &&
      prevOriginIata &&
      prevDestIata &&
      freshOriginIata &&
      freshDestIata &&
      (freshOriginIata !== prevOriginIata || freshDestIata !== prevDestIata)
  );
  if (hasConflictingUnitedRoute) {
    return prevFlight;
  }

  const origin = isStaleRejected
    ? freshFlight.origin ?? null
    : freshFlight.origin || prevFlight.origin || null;
  const destination = isStaleRejected
    ? freshFlight.destination ?? null
    : freshFlight.destination || prevFlight.destination || null;
  const nextLiveAdsb = freshFlight.liveAdsb
    ? {
        ...freshFlight.liveAdsb,
        phase: resolveLiveAdsbPhase(freshFlight.liveAdsb, origin, destination),
      }
    : null;

  return {
    ...prevFlight,
    origin,
    destination,
    departureIso: isStaleRejected
      ? freshFlight.departureIso ?? null
      : freshFlight.departureIso || prevFlight.departureIso || null,
    arrivalIso: isStaleRejected
      ? freshFlight.arrivalIso ?? null
      : freshFlight.arrivalIso || prevFlight.arrivalIso || null,
    schedule: isStaleRejected
      ? freshFlight.schedule ?? null
      : freshFlight.schedule || prevFlight.schedule || null,
    routeStatus:
      freshFlight.routeStatus !== undefined
        ? freshFlight.routeStatus
        : prevFlight.routeStatus ?? null,
    routeNote:
      freshFlight.routeNote !== undefined
        ? freshFlight.routeNote
        : prevFlight.routeNote ?? null,
    rejectedRoute:
      freshFlight.rejectedRoute !== undefined
        ? freshFlight.rejectedRoute
        : prevFlight.rejectedRoute ?? null,
    liveAdsb: nextLiveAdsb,
  };
}
