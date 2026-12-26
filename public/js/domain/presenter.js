import { isFlightDateWithinLiveWindow, normalizeFlightDate } from './flightCodeParser.js';
import { planFlightTileCache } from './tileCachePlanner.js';
import { resolveFlightPosition } from './flightProgressEstimator.js';
import { clampAltitudeFt, filterAirportActivity } from './airportActivityClassifier.js';
import { buildRunwayQueues, rankDepartureTaxiing } from './runwayQueueManager.js';
import { resolveSurfaceStatus } from './phaseIcon.js';
import {
  filterTowerAirborneAircraft,
  isKnownArrivalAircraft,
  recordArrivingAircraft,
} from './towerHandoffTracker.js';
import { buildDualClockViewModel, resolveAirportTimeZone } from './airportTimezone.js';
import {
  buildRouteBriefingViewModel,
  buildSimplifiedRouteViewModel,
  isRegionalFlight,
} from './routeBriefing.js';

/**
 * Determines whether the Route tab should be enabled:
 * enabled only when a flight is currently selected in Airport (temporary preview)
 * or the user has explicitly saved/tracked at least one flight.
 */
export function isRouteTabEnabled(state) {
  if (!state) return false;
  if (Array.isArray(state.trips) && state.trips.length > 0) return true;
  if (state.previewFlight) return true;
  if (typeof state.selectedStripCallsign === 'string' && state.selectedStripCallsign.trim()) {
    return true;
  }
  return false;
}

/**
 * Resolves which Route view mode ('saved' vs 'preview') switchTab('flights') should display.
 * Respects an explicit 'saved' selection whenever saved trips exist so a stale Airport preview
 * cannot hijack the Route tab.
 */
export function resolveRouteTabViewMode(state) {
  if (!state) return 'saved';
  const hasSaved = Array.isArray(state.trips) && state.trips.length > 0;
  const hasPreview = Boolean(state.selectedStripCallsign && state.previewFlight);
  if (state.routeViewMode === 'saved' && hasSaved) {
    return 'saved';
  }
  if (hasPreview) {
    return 'preview';
  }
  if (hasSaved) {
    return 'saved';
  }
  return state.routeViewMode || 'saved';
}

/**
 * Resolves the saved United trip that should receive United inflight telemetry,
 * preventing United demo/portal fixes from mutating non-United trips or stale previews.
 */
export function resolveUnitedTelemetryTarget(
  state,
  telemetry,
  { today, nowMs = Date.now() } = {}
) {
  if (!telemetry) return null;
  const trips = Array.isArray(state?.trips) ? state.trips : [];
  const activeSaved =
    state?.routeViewMode !== 'preview'
      ? trips.find((t) => t.id === state?.activeFlightId) || trips[0] || null
      : null;
  const telemetryCode = telemetry.flightCode
    ? String(telemetry.flightCode).trim().toUpperCase()
    : null;

  if (
    activeSaved?.isUnited &&
    (!telemetryCode || String(activeSaved.flightCode || '').trim().toUpperCase() === telemetryCode)
  ) {
    return { trip: activeSaved, created: false };
  }

  if (!telemetryCode) return null;

  const resolvedToday = today || normalizeFlightDate(undefined, new Date(nowMs));
  const matchingUnited = trips.filter(
    (t) =>
      t.isUnited &&
      String(t.flightCode || '').trim().toUpperCase() === telemetryCode
  );
  const existingMatch =
    matchingUnited.find((t) => t.date === resolvedToday) ||
    matchingUnited.find((t) => isFlightDateWithinLiveWindow(t.date, nowMs)) ||
    null;

  if (existingMatch) {
    return { trip: existingMatch, created: false };
  }

  return {
    trip: {
      id: `flt_${telemetryCode}_${resolvedToday}`,
      source: 'united_wifi',
      flightCode: telemetryCode,
      airlineName: 'United Airlines',
      isUnited: true,
      date: resolvedToday,
      origin: null,
      destination: null,
    },
    created: true,
  };
}

/**
 * Resolves whether the previously selected Airport flight is still present in the active
 * Airport queue/activity. Returns the matching aircraft if present, or null (unselected) if gone.
 */
export function resolveSelectedAirportAircraft(activity, selectedCode) {
  const clean = String(selectedCode || '').trim().toUpperCase();
  if (!clean || !activity) return null;
  const pool = [
    ...(activity.takingOff || []),
    ...(activity.taxiing || []),
    ...(activity.approaching || []),
    ...(activity.ground || []),
    ...(activity.overflight || []),
  ];
  return (
    pool.find(
      (ac) =>
        (ac.iataCode || '').toUpperCase() === clean ||
        (ac.icaoCode || '').toUpperCase() === clean ||
        (ac.callsign || '').toUpperCase() === clean ||
        (ac.hex || '').toUpperCase() === clean
    ) || null
  );
}

/**
 * Pure declarative SDUI presenter (`uibuilder.v1` schema).
 * Transforms application domain state into serializable UI component trees
 * cleanly decoupled from DOM manipulation.
 */
export function buildAirportViewModel(state, nowMs = Date.now()) {
  const airport = state.primaryAirport;
  const commercialOnly = Boolean(state.settings?.commercialOnly);

  // Remember approaching aircraft (including non-commercial) so that once they touch down
  // and taxi in, they never enter the Departure Queue even if commercialOnly is toggled.
  if (state.knownArrivalMap && state.airportActivity?.approaching?.length) {
    recordArrivingAircraft(state.knownArrivalMap, state.airportActivity.approaching, nowMs);
  }

  const filteredActivity = filterAirportActivity(state.airportActivity, { commercialOnly });
  const selectedRunway = state.selectedRunway || 'ALL';

  // Separate any taxiing aircraft known to be an arrival BEFORE buildRunwayQueues assigns ranks
  const knownArrivingTaxi = [];
  const candidateDepTaxiing = [];
  for (const ac of filteredActivity?.taxiing || []) {
    if (ac.isArrivingTaxi || isKnownArrivalAircraft(ac, state.knownArrivalMap, nowMs)) {
      knownArrivingTaxi.push({
        ...ac,
        phase: 'ground',
        isArrivingTaxi: true,
        queuePosition: null,
        queueLabel: null,
        estWaitMin: 0,
      });
    } else {
      candidateDepTaxiing.push(ac);
    }
  }
  const queueInputActivity = filteredActivity
    ? { ...filteredActivity, taxiing: candidateDepTaxiing }
    : null;
  const rawBuiltQueues = buildRunwayQueues(queueInputActivity, airport);
  const arrivalTaxiToGround = [...(rawBuiltQueues.arrivalRollouts || []), ...knownArrivingTaxi];

  // Apply 10s / Airport Tower ATC handoff window to airborne departures in the DEP Queue bay.
  // Handed-off departures remain in enrichedActivity.overflight so Quick Watch, map pinning,
  // and active strip selection stay intact while the aircraft is still inside the 25 NM feed.
  const towerWindow = state.airborneSeenMap
    ? filterTowerAirborneAircraft(
        rawBuiltQueues.enrichedTakingOff || [],
        state.airborneSeenMap,
        nowMs,
        undefined,
        airport
      )
    : { kept: rawBuiltQueues.enrichedTakingOff || [], handedOff: [], nextExpiryMs: null };

  const dismissedSet =
    state.dismissedDepartureIds instanceof Set
      ? state.dismissedDepartureIds
      : Array.isArray(state.dismissedDepartureIds)
        ? new Set(state.dismissedDepartureIds)
        : null;

  const isDismissedDep = (ac) => {
    if (!dismissedSet || !dismissedSet.size) return false;
    const id = String(ac?.hex || ac?.callsign || '');
    return Boolean(id && dismissedSet.has(id));
  };

  // Filter dismissed departures and re-rank remaining taxiing departures so DEP ranks stay contiguous (#1, #2, #3...)
  const keptTakingOff = towerWindow.kept.filter((ac) => !isDismissedDep(ac));
  const handedOffTakingOff = (towerWindow.handedOff || []).filter((ac) => !isDismissedDep(ac));
  const depTaxiingKept = rankDepartureTaxiing(
    (rawBuiltQueues.enrichedTaxiing || []).filter((ac) => !isDismissedDep(ac))
  );
  const activeDepartureQueue = [...keptTakingOff, ...depTaxiingKept];

  const updatedByRunway = {};
  const ensureRwy = (id) => {
    const key = id || 'UNASSIGNED';
    if (!updatedByRunway[key]) updatedByRunway[key] = { runwayId: key, departures: [], arrivals: [] };
    return updatedByRunway[key];
  };
  for (const ac of activeDepartureQueue) ensureRwy(ac.runwayId).departures.push(ac);
  for (const ac of rawBuiltQueues.arrivalQueue || []) ensureRwy(ac.runwayId).arrivals.push(ac);

  const queues = {
    ...rawBuiltQueues,
    departureQueue: activeDepartureQueue,
    enrichedTakingOff: keptTakingOff,
    enrichedTaxiing: depTaxiingKept,
    byRunway: updatedByRunway,
  };

  const mergedGround = [...arrivalTaxiToGround, ...(filteredActivity?.ground || [])];
  const baseOverflight = filteredActivity?.overflight || [];
  const overflightKeys = new Set(baseOverflight.map((ac) => ac.hex || ac.callsign).filter(Boolean));
  const mergedOverflight = [
    ...baseOverflight,
    ...handedOffTakingOff.filter((ac) => {
      const k = ac.hex || ac.callsign;
      return !k || !overflightKeys.has(k);
    }),
  ];
  const nextApproachingCount = (queues.enrichedApproaching || []).length;
  const nextActiveCount = keptTakingOff.length + depTaxiingKept.length + nextApproachingCount;

  const enrichedActivity = filteredActivity
    ? {
        ...filteredActivity,
        takingOff: keptTakingOff,
        taxiing: depTaxiingKept,
        approaching: queues.enrichedApproaching,
        ground: mergedGround,
        overflight: mergedOverflight,
        counts: {
          ...(filteredActivity.counts || {}),
          takingOff: keptTakingOff.length,
          taxiing: depTaxiingKept.length,
          approaching: nextApproachingCount,
          ground: mergedGround.length,
          overflight: mergedOverflight.length,
          active: nextActiveCount,
          total: nextActiveCount + mergedGround.length + mergedOverflight.length,
        },
      }
    : null;

  const activeFilter = state.activityFilter || 'queue_dep';
  const effectiveRunway = activeFilter === 'ground' ? 'ALL' : selectedRunway;
  const rawItems =
    activeFilter === 'queue_dep'
      ? activeDepartureQueue
      : activeFilter === 'queue_arr'
        ? queues.arrivalQueue
        : enrichedActivity?.[activeFilter] || [];

  const items =
    effectiveRunway === 'ALL'
      ? rawItems
      : rawItems.filter((ac) => ac.runwayId === effectiveRunway);

  const availableRunways = Array.from(
    new Set([
      ...(queues.activeRunways?.departures || []),
      ...(queues.activeRunways?.arrivals || []),
      ...Object.keys(queues.byRunway || {}).filter((k) => k !== 'UNASSIGNED'),
    ])
  );

  const summaryChips = [
    {
      id: 'chip_queue_dep',
      filter: 'queue_dep',
      iconPhase: 'taking_off',
      label: 'DEP',
      ariaLabel: 'Departures queue',
      count: activeDepartureQueue.length,
      tone: 'accent',
      active: activeFilter === 'queue_dep',
    },
    {
      id: 'chip_queue_arr',
      filter: 'queue_arr',
      iconPhase: 'approaching',
      label: 'ARR',
      ariaLabel: 'Arrivals queue',
      count: queues.arrivalQueue?.length ?? 0,
      tone: 'success',
      active: activeFilter === 'queue_arr',
    },
    {
      id: 'chip_ground',
      filter: 'ground',
      iconPhase: 'ground',
      label: 'Parked',
      ariaLabel: 'Parked aircraft',
      count: enrichedActivity?.counts?.ground ?? 0,
      tone: 'neutral',
      active: activeFilter === 'ground',
    },
  ];

  const watchedNormalized = (state.watchedFlightCode || '').trim().toUpperCase();
  const selectedNormalized = (state.selectedStripCallsign || '').trim().toUpperCase();
  const rows = items.slice(0, 40).map((ac) => {
    const code = ac.iataCode || ac.callsign;
    const isWatched = Boolean(
      watchedNormalized &&
        (code === watchedNormalized ||
          ac.icaoCode === watchedNormalized ||
          ac.callsign === watchedNormalized)
    );
    const isSelected = Boolean(
      selectedNormalized &&
        (code === selectedNormalized ||
          ac.icaoCode === selectedNormalized ||
          ac.callsign === selectedNormalized)
    );
    const surface = resolveSurfaceStatus(ac);
    const clampedAltFt = clampAltitudeFt(ac.altFt);
    const phaseLabel =
      ac.phase === 'taking_off'
        ? 'T/O'
        : ac.phase === 'taxiing'
          ? surface.isHoldingShort
            ? 'HOLD SHORT'
            : 'TAXIING'
          : ac.phase === 'approaching'
            ? ac.queuePosition === 1
              ? 'FINAL'
              : 'APPROACH'
            : surface.isArrivingTaxi
              ? 'TAXI IN'
              : 'PARKED';

    return {
      type: 'atc_strip',
      id: ac.hex || ac.callsign,
      callsign: code,
      icaoCode: ac.icaoCode || ac.callsign,
      airlineName: ac.airlineName || 'Flight',
      aircraftType: ac.aircraftType || '',
      routeLabel: ac.routeLabel || null,
      isUnited: Boolean(ac.isUnited),
      isRegional: isRegionalFlight(ac),
      isWatched,
      isSelected,
      phaseLabel,
      runwayId: ac.runwayId || null,
      queueLabel: ac.queueLabel || null,
      etaText:
        ac.estWaitMin > 0
          ? `~${ac.estWaitMin}m wait`
          : ac.estEtaMin > 0
            ? `~${ac.estEtaMin}m ETA`
            : null,
      altText:
        ac.phase === 'taxiing' || surface.isArrivingTaxi
          ? `${ac.groundSpeedKt ?? 0} kt`
          : ac.onGround
            ? 'PARKED'
            : clampedAltFt !== null
              ? `${clampedAltFt.toLocaleString()} ft`
              : '—',
      vrateText:
        surface.isArrivingTaxi
          ? 'Taxiing In'
          : ac.phase === 'taxiing'
            ? ac.estWaitMin > 0
              ? `~${ac.estWaitMin}m wait`
              : 'Moving'
            : ac.phase === 'approaching' && ac.estEtaMin > 0
              ? `~${ac.estEtaMin}m · ${ac.distanceNm} nm`
              : ac.verticalRateFpm > 100
                ? `+${ac.verticalRateFpm} fpm`
                : ac.verticalRateFpm < -100
                  ? `${ac.verticalRateFpm} fpm`
                  : `${ac.groundSpeedKt ?? '—'} kt`,
      speedText: ac.groundSpeedKt !== null ? `${ac.groundSpeedKt} kt` : '—',
      distanceText: `${ac.distanceNm} nm`,
      phase: ac.phase,
      action: { command: 'TRACK_AIRCRAFT', callsign: code },
    };
  });

  const isInitialLoading = Boolean(state.airportLoading && !state.airportActivity);
  const isRefreshing = Boolean(state.radarPollInFlight || state.airportLoading);
  const radarSource = state.radarSource === 'airlabs' ? 'airlabs' : 'free';
  const hasAirlabsKey = Boolean(
    state.settings?.airlabsKey || state.runtimeConfig?.hasServerScheduleKeys
  );
  const isFeedUnavailable = Boolean(
    airport &&
      !isInitialLoading &&
      (state.radarUpstreamUnavailable || state.airportProvider === 'unavailable') &&
      (!state.airportActivity || (state.airportActivity.counts?.total ?? 0) === 0)
  );

  // Compute exact hidden non-commercial count for the active tab (never blame Commercial-only unless GA is actually hidden)
  let hiddenNonCommercialCount = 0;
  if (commercialOnly && state.airportActivity && !isFeedUnavailable) {
    const rawTaxiCandidates = (state.airportActivity.taxiing || []).filter(
      (ac) => !ac.isArrivingTaxi && !isKnownArrivalAircraft(ac, state.knownArrivalMap, nowMs)
    );
    const rawQueues = buildRunwayQueues(
      { ...state.airportActivity, taxiing: rawTaxiCandidates },
      airport
    );
    const rawTowerKept = state.airborneSeenMap
      ? filterTowerAirborneAircraft(
          rawQueues.enrichedTakingOff || [],
          new Map(state.airborneSeenMap),
          nowMs,
          undefined,
          airport
        ).kept
      : rawQueues.enrichedTakingOff || [];
    const rawAllForTab =
      activeFilter === 'queue_dep'
        ? [...rawTowerKept, ...(rawQueues.enrichedTaxiing || [])].filter((ac) => !isDismissedDep(ac))
        : activeFilter === 'queue_arr'
          ? rawQueues.arrivalQueue || []
          : state.airportActivity?.[activeFilter] || [];
    const rawForRunway =
      effectiveRunway === 'ALL'
        ? rawAllForTab
        : rawAllForTab.filter((ac) => ac.runwayId === effectiveRunway);
    hiddenNonCommercialCount = Math.max(0, rawForRunway.length - items.length);
  }

  const depCount = activeDepartureQueue.length;
  const arrCount = queues.arrivalQueue?.length ?? 0;
  const groundCount = enrichedActivity?.counts?.ground ?? 0;

  let emptyState;
  if (!airport) {
    emptyState = {
      kind: 'no_airport',
      title: null,
      message: 'Tap Locate or pick an airport to view live takeoffs.',
      action: null,
    };
  } else if (isFeedUnavailable) {
    if (radarSource === 'airlabs') {
      emptyState = {
        kind: 'unavailable',
        title: 'AirLabs live radar temporarily unavailable',
        message: 'Check your AirLabs key or monthly quota, retry, or switch back to Free ADS-B.',
        action: { type: 'retry', label: 'Retry AirLabs' },
        secondaryAction: { type: 'use_free_adsb', label: 'Back to Free ADS-B' },
      };
    } else {
      emptyState = {
        kind: 'unavailable',
        title: 'Live ADS-B feed temporarily busy',
        message: hasAirlabsKey
          ? 'Public radar providers briefly rate-limited this edge server. Retry free ADS-B or switch this session to your AirLabs key (30s cadence).'
          : 'Public radar providers briefly rate-limited this edge server. Retrying automatically — or tap Retry now.',
        action: { type: 'retry', label: 'Retry now' },
        secondaryAction: hasAirlabsKey
          ? { type: 'use_airlabs', label: 'Use AirLabs (30s)' }
          : null,
      };
    }
  } else if (effectiveRunway !== 'ALL' && rawItems.length > 0) {
    emptyState = {
      kind: 'runway_empty',
      title: null,
      message: `No flights on RWY ${effectiveRunway} right now · ${rawItems.length} active on other runways.`,
      action: { type: 'clear_runway', label: 'Show All RWY' },
    };
  } else if (commercialOnly && hiddenNonCommercialCount > 0) {
    const otherNote =
      activeFilter === 'queue_dep' && arrCount > 0
        ? ` · ${arrCount} commercial arrival${arrCount === 1 ? '' : 's'} active`
        : '';
    emptyState = {
      kind: 'filtered_commercial',
      title: null,
      message: `No commercial flights in this phase right now (${hiddenNonCommercialCount} private/GA hidden)${otherNote}.`,
      action: { type: 'show_all', label: 'Show private/GA' },
    };
  } else if (activeFilter === 'queue_dep' && arrCount > 0) {
    emptyState = {
      kind: 'empty_with_alt',
      title: null,
      message: `No ${commercialOnly ? 'commercial ' : ''}departures in the queue right now · ${arrCount} arrival${arrCount === 1 ? '' : 's'} active.`,
      action: {
        type: 'switch_filter',
        filter: 'queue_arr',
        label: `View ${arrCount} Arrival${arrCount === 1 ? '' : 's'}`,
      },
    };
  } else if (activeFilter === 'queue_arr' && depCount > 0) {
    emptyState = {
      kind: 'empty_with_alt',
      title: null,
      message: `No ${commercialOnly ? 'commercial ' : ''}arrivals on approach right now · ${depCount} departure${depCount === 1 ? '' : 's'} active.`,
      action: {
        type: 'switch_filter',
        filter: 'queue_dep',
        label: `View ${depCount} Departure${depCount === 1 ? '' : 's'}`,
      },
    };
  } else if (activeFilter !== 'ground' && groundCount > 0) {
    emptyState = {
      kind: 'empty_with_alt',
      title: null,
      message: `No active runway movement right now · ${groundCount} aircraft parked at gates.`,
      action: {
        type: 'switch_filter',
        filter: 'ground',
        label: `View Parked (${groundCount})`,
      },
    };
  } else {
    emptyState = {
      kind: 'empty',
      title: null,
      message: 'No aircraft detected in this phase right now.',
      action: { type: 'retry', label: 'Refresh radar' },
    };
  }

  return {
    schema: 'uibuilder.v1',
    screen: 'airport_radar',
    isInitialLoading,
    isRefreshing,
    isFeedUnavailable,
    radarSource,
    usingAirlabsRadar: radarSource === 'airlabs',
    loadingAirportCode: airport ? airport.icao || airport.iata : null,
    loadingMessage: airport
      ? `SCANNING ${airport.icao || airport.iata} · ${radarSource === 'airlabs' ? 'AIRLABS' : '25 NM'}`
      : 'LOCATING NEAREST AIRPORT',
    header: {
      title: airport ? `${airport.iata} · ${airport.city}` : 'Locate Primary Airport',
      subtitle: airport
        ? `${airport.name}${airport.distanceKm !== undefined ? ` (${airport.distanceKm} km away)` : ''}`
        : 'Enable location or choose an airport',
      updatedAt: state.airportUpdatedAt || null,
      provider: state.airportProvider || null,
      liveCadenceLabel: state.liveCadenceLabel || null,
    },
    runwaySummary: {
      departures: queues.activeRunways?.departures || [],
      arrivals: queues.activeRunways?.arrivals || [],
      availableRunways,
      selectedRunway: effectiveRunway,
    },
    enrichedActivity,
    queues,
    nextTowerHandoffMs: towerWindow.nextExpiryMs,
    summaryChips,
    commercialOnly,
    rows,
    emptyState,
    emptyMessage: emptyState.message,
  };
}

/**
 * Chooses the fresher live ADS-B snapshot between the Airport radar feed and the flight's own
 * refreshed liveAdsb fix so a frozen Airport tab snapshot never overrides a newer Route refresh
 * or resurrects a fix that an authoritative Route refresh cleared.
 */
function selectFresherLiveAdsb({
  matchedAirportAc,
  airportUpdatedAt,
  flightAdsb,
  adsbClearedAtMs = 0,
  nowMs,
}) {
  const stampedAirportAc = matchedAirportAc
    ? {
        ...matchedAirportAc,
        updatedAt: matchedAirportAc.updatedAt || airportUpdatedAt || new Date(nowMs).toISOString(),
      }
    : null;
  const airportTs = stampedAirportAc?.updatedAt ? Date.parse(stampedAirportAc.updatedAt) : NaN;
  const flightTs = flightAdsb?.updatedAt ? Date.parse(flightAdsb.updatedAt) : NaN;
  const stampedFlightAdsb = flightAdsb
    ? {
        ...flightAdsb,
        updatedAt: flightAdsb.updatedAt || airportUpdatedAt || null,
      }
    : null;

  if (stampedFlightAdsb && stampedAirportAc) {
    if (Number.isFinite(flightTs) && Number.isFinite(airportTs)) {
      return flightTs >= airportTs ? stampedFlightAdsb : stampedAirportAc;
    }
    return Number.isFinite(flightTs) ? stampedFlightAdsb : stampedAirportAc;
  }
  if (stampedFlightAdsb) return stampedFlightAdsb;
  if (stampedAirportAc) {
    const clearedAfterAirport =
      adsbClearedAtMs > 0 && Number.isFinite(airportTs) && airportTs < adsbClearedAtMs;
    return clearedAfterAirport ? null : stampedAirportAc;
  }
  return null;
}

function resolvePrimaryArrivalRunways(
  effectiveFlight,
  stampedAdsb,
  state,
  { destIataKey, isWithinLiveWindow }
) {
  const primaryIataKey = String(state.primaryAirport?.iata || '').trim().toUpperCase();
  if (!destIataKey || !primaryIataKey || destIataKey !== primaryIataKey) {
    return null;
  }
  if (!isWithinLiveWindow || !state.airportActivity) {
    return [];
  }
  const primaryQueues = buildRunwayQueues(
    filterAirportActivity(state.airportActivity, {
      commercialOnly: Boolean(state.settings?.commercialOnly),
    }),
    state.primaryAirport
  );
  const activeArrIds = primaryQueues.activeRunways?.arrivals || [];
  const flightCodeUpper = String(effectiveFlight.flightCode || '').trim().toUpperCase();
  const icaoCodeUpper = String(effectiveFlight.icaoCode || '').trim().toUpperCase();
  const hexLower = String(stampedAdsb?.hex || '').trim().toLowerCase();
  const matchedArrAc = (primaryQueues.arrivalQueue || []).find((ac) => {
    const acIata = String(ac.iataCode || '').trim().toUpperCase();
    const acIcao = String(ac.icaoCode || '').trim().toUpperCase();
    const acCs = String(ac.callsign || '').trim().toUpperCase();
    const acHex = String(ac.hex || '').trim().toLowerCase();
    return Boolean(
      (flightCodeUpper && (acIata === flightCodeUpper || acCs === flightCodeUpper)) ||
        (icaoCodeUpper && (acIcao === icaoCodeUpper || acCs === icaoCodeUpper)) ||
        (hexLower && acHex === hexLower)
    );
  });
  return matchedArrAc?.runwayId && activeArrIds.includes(matchedArrAc.runwayId)
    ? [matchedArrAc.runwayId]
    : activeArrIds;
}

export function buildFlightDetailViewModel(flight, state, nowMs = Date.now()) {
  if (!flight) {
    return {
      schema: 'uibuilder.v1',
      screen: 'flight_detail_empty',
      message: 'Select a flight in Route or enter a flight code (e.g. UA1947, JL01).',
    };
  }

  const isWithinLiveWindow = isFlightDateWithinLiveWindow(flight.date, nowMs);
  const isStaleAirlabs = !isWithinLiveWindow && flight.schedule?.provider === 'airlabs';
  const effectiveFlight = isStaleAirlabs
    ? {
        ...flight,
        liveAdsb: null,
        schedule: null,
        departureIso:
          flight.departureIso && flight.departureIso === flight.schedule?.departureTime
            ? null
            : flight.departureIso,
        arrivalIso:
          flight.arrivalIso && flight.arrivalIso === flight.schedule?.arrivalTime
            ? null
            : flight.arrivalIso,
      }
    : isWithinLiveWindow
      ? flight
      : { ...flight, liveAdsb: null };

  const globalUnited =
    isWithinLiveWindow &&
    effectiveFlight.isUnited &&
    state.lastUnitedTelemetry &&
    (!state.lastUnitedTelemetry.flightCode ||
      state.lastUnitedTelemetry.flightCode === effectiveFlight.flightCode)
      ? state.lastUnitedTelemetry
      : null;

  // Prefer whichever live ADS-B fix is fresher between airportActivity (which pauses polling on
  // the Route tab) and the flight's own refreshed liveAdsb, ONLY when the flight date is within
  // ±1 day of nowMs so future/past trips never bleed today's traffic.
  const matchedAirportAc =
    isWithinLiveWindow && state.airportActivity && effectiveFlight.flightCode
      ? resolveSelectedAirportAircraft(state.airportActivity, effectiveFlight.flightCode)
      : null;
  const stampedAdsb = isWithinLiveWindow
    ? selectFresherLiveAdsb({
        matchedAirportAc,
        airportUpdatedAt: state.airportUpdatedAt,
        flightAdsb: effectiveFlight.liveAdsb || null,
        adsbClearedAtMs: Number(state.routeAdsbClearedAtByFlightId?.[effectiveFlight.id] || 0),
        nowMs,
      })
    : null;

  const telemetry = {
    united: state.unitedTelemetryByFlight?.[effectiveFlight.id] || globalUnited || null,
    adsb: stampedAdsb,
    gps: isWithinLiveWindow ? state.gpsFix || null : null,
  };
  const position = resolveFlightPosition(effectiveFlight, telemetry, nowMs);
  const hasCoords = (a) => Boolean(a && Number.isFinite(a.lat) && Number.isFinite(a.lon));
  const tilePlan =
    hasCoords(effectiveFlight.origin) && hasCoords(effectiveFlight.destination)
      ? planFlightTileCache(effectiveFlight.origin, effectiveFlight.destination, {
          arrivalIso: effectiveFlight.arrivalIso,
          nowMs,
        })
      : null;

  const cachePack = state.cachedPacks?.[effectiveFlight.id] || null;
  const dualClock = buildDualClockViewModel({
    destAirport:
      effectiveFlight.destination ||
      (effectiveFlight.destIata ? { iata: effectiveFlight.destIata } : null),
    localTimeZone: state.localTimeZone,
    nowMs,
  });

  const isLoadingRoute = Boolean(
    state.routeLookupInFlight &&
      (!state.routeLookupFlightId || state.routeLookupFlightId === effectiveFlight.id)
  );

  const destTimeZone = resolveAirportTimeZone(
    effectiveFlight.destination ||
      (effectiveFlight.destIata ? { iata: effectiveFlight.destIata } : null)
  );
  const destIataKey = (effectiveFlight.destination?.iata || effectiveFlight.destIata || '').toUpperCase();
  const destWeatherEntry = destIataKey ? state.destinationWeatherByIata?.[destIataKey] || null : null;
  const allowWeather = isWithinLiveWindow || Boolean(effectiveFlight.arrivalIso);
  const activeArrivalRunways = resolvePrimaryArrivalRunways(effectiveFlight, stampedAdsb, state, {
    destIataKey,
    isWithinLiveWindow,
  });
  const briefing = buildRouteBriefingViewModel({
    flight: stampedAdsb ? { ...effectiveFlight, liveAdsb: stampedAdsb } : effectiveFlight,
    position,
    weather: allowWeather ? destWeatherEntry?.data || null : null,
    weatherLoading: allowWeather ? Boolean(destWeatherEntry?.loading) : false,
    destTimeZone,
    tempUnit: state.settings?.tempUnit === 'C' ? 'C' : 'F',
    activeArrivalRunways,
    nowMs,
  });

  const rawSchedStatus = effectiveFlight.schedule?.status || null;
  const livePhase = stampedAdsb?.phase || null;
  const isLiveFlying = Boolean(
    position?.source === 'LIVE_ADSB' &&
      (livePhase === 'taking_off' ||
        livePhase === 'taxiing' ||
        livePhase === 'approaching' ||
        (!stampedAdsb?.onGround && (stampedAdsb?.altFt ?? 0) >= 300))
  );
  const displayStatus =
    rawSchedStatus && !(String(rawSchedStatus).toLowerCase() === 'landed' && isLiveFlying)
      ? rawSchedStatus
      : isLiveFlying
        ? livePhase === 'taking_off'
          ? 'Departing'
          : livePhase === 'taxiing'
            ? 'Taxiing'
            : livePhase === 'approaching'
              ? 'Approaching'
              : 'En Route'
        : effectiveFlight.isTemporaryPreview
          ? 'Airport Preview'
          : 'Tracked';

  const destIataResolved = effectiveFlight.destination?.iata || effectiveFlight.destIata || null;
  const hasKnownDestination = Boolean(destIataResolved && destIataResolved !== 'TBD');
  const resolvedAircraftType =
    stampedAdsb?.aircraftType ||
    effectiveFlight.schedule?.aircraftType ||
    effectiveFlight.aircraftType ||
    null;
  const isRegional = isRegionalFlight({
    iataCode: effectiveFlight.flightCode,
    icaoCode: effectiveFlight.icaoCode,
    callsign: stampedAdsb?.callsign,
    aircraftType: resolvedAircraftType,
  });
  const hasScheduleKey = Boolean(
    state.settings?.airlabsKey ||
      state.settings?.aviationstackKey ||
      state.runtimeConfig?.hasServerScheduleKeys
  );
  const simplifiedRoute = hasKnownDestination
    ? null
    : buildSimplifiedRouteViewModel({
        flight: stampedAdsb ? { ...effectiveFlight, liveAdsb: stampedAdsb } : effectiveFlight,
        position,
        briefing,
        isRegional,
        hasScheduleKey,
        nowMs,
      });

  return {
    schema: 'uibuilder.v1',
    screen: 'flight_detail',
    isLoadingRoute,
    flightId: effectiveFlight.id,
    flightCode: effectiveFlight.flightCode,
    icaoCode: effectiveFlight.icaoCode || effectiveFlight.flightCode,
    airlineName: effectiveFlight.airlineName || '',
    displayStatus,
    aircraftType: resolvedAircraftType,
    verticalRateFpm: position?.source === 'LIVE_ADSB' ? stampedAdsb?.verticalRateFpm ?? null : null,
    date: effectiveFlight.date,
    isUnited: Boolean(effectiveFlight.isUnited),
    isRegional,
    hasKnownDestination,
    isTemporaryPreview: Boolean(effectiveFlight.isTemporaryPreview),
    dualClock: hasKnownDestination ? dualClock : null,
    briefing: hasKnownDestination ? briefing : null,
    simplifiedRoute,
    route: {
      originIata: effectiveFlight.origin?.iata || effectiveFlight.originIata || 'TBD',
      originCity: effectiveFlight.origin?.city || '',
      originTimeZone: resolveAirportTimeZone(
        effectiveFlight.origin ||
          (effectiveFlight.originIata ? { iata: effectiveFlight.originIata } : null)
      ),
      destIata: effectiveFlight.destination?.iata || effectiveFlight.destIata || 'TBD',
      destCity: effectiveFlight.destination?.city || '',
      destTimeZone,
      departureIso: effectiveFlight.departureIso || effectiveFlight.schedule?.departureTime || null,
      arrivalIso: effectiveFlight.arrivalIso || effectiveFlight.schedule?.arrivalTime || null,
      distanceKm: tilePlan?.summary?.distanceKm ?? null,
      routeStatus: effectiveFlight.routeStatus || null,
      routeNote: effectiveFlight.routeNote || null,
    },
    schedule: effectiveFlight.schedule || null,
    position,
    offlineMap: {
      isCached: Boolean(cachePack && cachePack.completed),
      cachedTiles: cachePack?.cachedTiles ?? 0,
      expiresAt: cachePack?.expiresAt ?? tilePlan?.expiresAt ?? null,
      planSummary: tilePlan?.summary ?? null,
    },
    inflightTools: {
      gpsActive: isWithinLiveWindow && Boolean(state.gpsWatchActive),
      showUnitedBridge: Boolean(effectiveFlight.isUnited || state.showUnitedAlways),
      unitedLastSync: telemetry.united?.capturedAt || null,
    },
  };
}
