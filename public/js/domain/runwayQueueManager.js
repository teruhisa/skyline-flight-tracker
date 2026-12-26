import { getAirportRunways } from '../data/runways.js';
import { angularDiffDeg, haversineNm, initialBearingDeg, toRadians } from './geoMath.js';

/**
 * Pure ATC runway assignment & takeoff/landing queue management engine.
 * Assigns live aircraft to specific runways using heading + extended centerline proximity,
 * detects active airport runway configuration, and computes ordered departure/arrival queues.
 */

function headingToVirtualRunwayId(headingDeg) {
  if (!Number.isFinite(headingDeg)) return 'RWY';
  const rounded = Math.round((((headingDeg % 360) + 360) % 360) / 10);
  const num = rounded === 0 ? 36 : rounded;
  return String(num).padStart(2, '0');
}

/**
 * Computes signed along-track and perpendicular cross-track distance (NM) from a runway threshold.
 */
function runwayRelativeNm(lat, lon, runway) {
  const distNm = haversineNm(runway.threshLat, runway.threshLon, lat, lon);
  const bearingFromThresh = initialBearingDeg(runway.threshLat, runway.threshLon, lat, lon);
  const relAngle = toRadians(bearingFromThresh - runway.headingDeg);
  const alongNm = distNm * Math.cos(relAngle);
  const crossNm = Math.abs(distNm * Math.sin(relAngle));
  return { distNm, alongNm, crossNm };
}

function scoreRunwayForAirborne(ac, runway, isApproach) {
  const rel = runwayRelativeNm(ac.lat, ac.lon, runway);
  const hdgDiff =
    ac.headingDeg !== null ? angularDiffDeg(ac.headingDeg, runway.headingDeg) : 45;

  // Reject opposing direction runways cleanly
  if (hdgDiff > 65) return Number.POSITIVE_INFINITY;

  // For approaches, aircraft should be behind threshold (alongNm < 1.5); for departures, ahead of threshold (alongNm > -1.5)
  const sidePenalty = isApproach
    ? rel.alongNm > 1.5
      ? 12
      : 0
    : rel.alongNm < -1.5
      ? 12
      : 0;

  const roleBonus =
    (isApproach && runway.role === 'arrival') || (!isApproach && runway.role === 'departure')
      ? -0.35
      : 0;

  return rel.crossNm * 2.2 + (hdgDiff / 15) + sidePenalty + roleBonus;
}

export function assignRunwayForAircraft(
  ac,
  airport,
  runways = [],
  activeDepIds = [],
  activeArrIds = []
) {
  if (!ac || !airport) return { runwayId: null, distToThreshNm: null };

  if (!runways.length) {
    return {
      runwayId: headingToVirtualRunwayId(ac.headingDeg),
      distToThreshNm: ac.distanceNm ?? null,
    };
  }

  if (ac.phase === 'taking_off' || ac.phase === 'approaching') {
    const isApproach = ac.phase === 'approaching';
    let best = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const rwy of runways) {
      const score = scoreRunwayForAirborne(ac, rwy, isApproach);
      if (score < bestScore) {
        bestScore = score;
        best = rwy;
      }
    }
    if (best && Number.isFinite(bestScore)) {
      return {
        runwayId: best.id,
        distToThreshNm: Math.round(haversineNm(ac.lat, ac.lon, best.threshLat, best.threshLon) * 10) / 10,
      };
    }
  }

  // For taxiing aircraft: consider all departure/both runways NOT opposing the active airfield flow
  // (e.g., at SFO under West Plan with 01R/01L & 28R/28L active, allow 28R/28L departures alongside 01R/01L
  // while excluding opposing 10L/10R/19L/19R).
  const activeFlowHeadings = runways
    .filter((r) => activeDepIds.includes(r.id) || activeArrIds.includes(r.id))
    .map((r) => r.headingDeg);
  const isOpposingActiveFlow = (rwy) =>
    activeFlowHeadings.length > 0 &&
    activeFlowHeadings.some((hdg) => angularDiffDeg(rwy.headingDeg, hdg) >= 135);

  const depCapable = runways.filter((r) => r.role === 'departure' || r.role === 'both');
  const flowFiltered = depCapable.filter((r) => !isOpposingActiveFlow(r));
  const pool = flowFiltered.length ? flowFiltered : depCapable.length ? depCapable : runways;

  // Priority 1: Physical on-runway lineup lock (aircraft is directly on a runway threshold aligned for takeoff)
  let linedUp = null;
  let linedUpCrossM = Number.POSITIVE_INFINITY;
  for (const rwy of pool) {
    const trueHdg = initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
    const distNm = haversineNm(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const brg = initialBearingDeg(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const relRad = toRadians(brg - trueHdg);
    const alongNm = distNm * Math.cos(relRad);
    const crossM = Math.abs(distNm * Math.sin(relRad)) * 1852;
    const hdgOk = ac.headingDeg !== null && angularDiffDeg(ac.headingDeg, trueHdg) <= 35;
    if (hdgOk && crossM <= 75 && alongNm >= -0.08 && alongNm <= 0.45 && crossM < linedUpCrossM) {
      linedUpCrossM = crossM;
      linedUp = rwy;
    }
  }
  if (linedUp) {
    return {
      runwayId: linedUp.id,
      distToThreshNm:
        Math.round(haversineNm(ac.lat, ac.lon, linedUp.threshLat, linedUp.threshLon) * 100) / 100,
    };
  }

  // Priority 2: Closest threshold + taxi heading alignment, with a mild tie-breaker bonus for activeDepIds
  const activeDepSet = new Set(activeDepIds);
  let best = pool[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const rwy of pool) {
    const distToThresh = haversineNm(ac.lat, ac.lon, rwy.threshLat, rwy.threshLon);
    const bearingToThresh = initialBearingDeg(ac.lat, ac.lon, rwy.threshLat, rwy.threshLon);
    const alignBonus =
      ac.headingDeg !== null ? angularDiffDeg(ac.headingDeg, bearingToThresh) / 90 : 0.5;
    const activeBonus = activeDepSet.has(rwy.id) ? -0.18 : 0;
    const score = distToThresh * 2.5 + alignBonus * 0.4 + activeBonus;
    if (score < bestScore) {
      bestScore = score;
      best = rwy;
    }
  }

  return {
    runwayId: best?.id || null,
    distToThreshNm: best
      ? Math.round(haversineNm(ac.lat, ac.lon, best.threshLat, best.threshLon) * 100) / 100
      : null,
  };
}

/**
 * Enriches classified airport activity with runway assignments, active runway configuration,
 * and ordered ATC takeoff & landing queues.
 */
export function buildRunwayQueues(classifiedActivity, airport) {
  if (!classifiedActivity || !airport) {
    return {
      activeRunways: { departures: [], arrivals: [] },
      departureQueue: [],
      arrivalQueue: [],
      byRunway: {},
      runways: [],
    };
  }

  const runways = getAirportRunways(airport.iata);

  // 1. Assign runways to airborne departures & arrivals first so we detect the active airfield flow
  const depCounts = new Map();
  const arrCounts = new Map();

  const takingOff = (classifiedActivity.takingOff || []).map((ac) => {
    const { runwayId, distToThreshNm } = assignRunwayForAircraft(ac, airport, runways);
    if (runwayId) depCounts.set(runwayId, (depCounts.get(runwayId) || 0) + 1);
    return { ...ac, runwayId, distToThreshNm };
  });

  const approaching = (classifiedActivity.approaching || []).map((ac) => {
    const { runwayId, distToThreshNm } = assignRunwayForAircraft(ac, airport, runways);
    if (runwayId) arrCounts.set(runwayId, (arrCounts.get(runwayId) || 0) + 1);
    return { ...ac, runwayId, distToThreshNm };
  });

  const activeDepIds = Array.from(depCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id]) => id);

  const activeArrIds = Array.from(arrCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id]) => id);

  const activeDepSet = new Set(activeDepIds);
  const activeArrHeadings = runways
    .filter((r) => activeArrIds.includes(r.id))
    .map((r) => r.headingDeg);
  const arrOnlyRunways = runways.filter(
    (r) =>
      !activeDepSet.has(r.id) &&
      (activeArrIds.includes(r.id) ||
        r.role === 'arrival' ||
        activeArrHeadings.some((hdg) => angularDiffDeg(r.headingDeg, hdg) <= 10))
  );

  // Detect high-speed landing rollouts on active arrival-only runways so arrivals never enter DEP queue
  const isOnArrivalRollout = (ac) => {
    if (!arrOnlyRunways.length || (ac.groundSpeedKt ?? 0) < 28) return false;
    for (const rwy of arrOnlyRunways) {
      const rwyLenNm = haversineNm(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
      const trueHdg = initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
      const distNm = haversineNm(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
      const brg = initialBearingDeg(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
      const relRad = toRadians(brg - trueHdg);
      const alongNm = distNm * Math.cos(relRad);
      const crossM = Math.abs(distNm * Math.sin(relRad)) * 1852;
      const hdgOk = ac.headingDeg === null || angularDiffDeg(ac.headingDeg, trueHdg) <= 35;
      if (crossM <= 75 && alongNm >= 0.2 && alongNm <= rwyLenNm + 0.15 && hdgOk) {
        return true;
      }
    }
    return false;
  };

  // 2. Assign taxiing aircraft to active departure runways & separate landing rollouts
  const departureTaxiing = [];
  const arrivalRollouts = [];
  for (const ac of classifiedActivity.taxiing || []) {
    if (ac.isArrivingTaxi || isOnArrivalRollout(ac)) {
      arrivalRollouts.push({ ...ac, phase: 'ground', isArrivingTaxi: true, isArrivalRollout: true });
      continue;
    }
    const { runwayId, distToThreshNm } = assignRunwayForAircraft(
      ac,
      airport,
      runways,
      activeDepIds,
      activeArrIds
    );
    const holdingShort = distToThreshNm !== null && distToThreshNm <= 0.45;
    departureTaxiing.push({ ...ac, runwayId, distToThreshNm, holdingShort });
  }
  const taxiing = departureTaxiing;

  // 3. Build ordered Takeoff Queue per runway (airborne roll/initial climb -> holding short -> taxiing by threshold distance)
  const runwayDepRank = new Map();
  const orderedTaxi = [...taxiing].sort(
    (a, b) => (a.distToThreshNm ?? 99) - (b.distToThreshNm ?? 99) || (b.groundSpeedKt ?? 0) - (a.groundSpeedKt ?? 0)
  );

  const rankedTaxiing = orderedTaxi.map((ac) => {
    const key = ac.runwayId || 'ALL';
    const nextRank = (runwayDepRank.get(key) || 0) + 1;
    runwayDepRank.set(key, nextRank);
    return {
      ...ac,
      queuePosition: nextRank,
      queueLabel: ac.holdingShort && nextRank === 1 ? 'NEXT #1' : `#${nextRank} QUEUE`,
      estWaitMin: Math.max(1, nextRank * 2),
    };
  });

  const rankedTakingOff = takingOff.map((ac) => ({
    ...ac,
    queuePosition: 0,
    queueLabel: 'AIRBORNE',
    estWaitMin: 0,
  }));

  const departureQueue = [...rankedTakingOff, ...rankedTaxiing];

  // 4. Build ordered Landing Queue per runway (closest on final = #1)
  const runwayArrRank = new Map();
  const orderedApproaching = [...approaching].sort(
    (a, b) => (a.distToThreshNm ?? a.distanceNm ?? 99) - (b.distToThreshNm ?? b.distanceNm ?? 99)
  );

  const arrivalQueue = orderedApproaching.map((ac) => {
    const key = ac.runwayId || 'ALL';
    const nextRank = (runwayArrRank.get(key) || 0) + 1;
    runwayArrRank.set(key, nextRank);
    const dist = ac.distToThreshNm ?? ac.distanceNm ?? 0;
    const spd = Math.max(115, ac.groundSpeedKt || 150);
    const etaMin = Math.max(1, Math.round((dist / spd) * 60));
    return {
      ...ac,
      queuePosition: nextRank,
      queueLabel: nextRank === 1 && dist <= 5 ? 'FINAL #1' : `#${nextRank} ARR`,
      estEtaMin: etaMin,
    };
  });

  // 5. Group by runway for runway-filter pills & ATC strip bays
  const byRunway = {};
  const ensureRwy = (id) => {
    const key = id || 'UNASSIGNED';
    if (!byRunway[key]) byRunway[key] = { runwayId: key, departures: [], arrivals: [] };
    return byRunway[key];
  };
  for (const ac of departureQueue) ensureRwy(ac.runwayId).departures.push(ac);
  for (const ac of arrivalQueue) ensureRwy(ac.runwayId).arrivals.push(ac);

  return {
    activeRunways: {
      departures: activeDepIds.length ? activeDepIds : runways.filter((r) => r.role === 'departure').map((r) => r.id).slice(0, 2),
      arrivals: activeArrIds.length ? activeArrIds : runways.filter((r) => r.role === 'arrival').map((r) => r.id).slice(0, 2),
    },
    departureQueue,
    arrivalQueue,
    byRunway,
    runways,
    enrichedTakingOff: rankedTakingOff,
    enrichedTaxiing: rankedTaxiing,
    enrichedApproaching: arrivalQueue,
    arrivalRollouts,
  };
}

const ON_RUNWAY_CROSS_TRACK_M = 70;
const ON_RUNWAY_ALONG_PAD_NM = 0.08;

/**
 * Pure W1+W2 departure runway highlight resolver.
 * When a departure-queue aircraft (taxiing or taking_off) is selected, resolves its assigned runway,
 * detects whether the aircraft is physically on the runway (to dim the signal ribbon for clarity),
 * and computes lead-in tether / threshold halo / climb-out flags.
 */
export function resolveDepartureRunwayHighlight(
  selectedAircraft,
  runways = [],
  selectedRunwayFilter = 'ALL'
) {
  const list = Array.isArray(runways) ? runways : [];
  if (!list.length) return null;

  const isDepartureAc =
    selectedAircraft &&
    (selectedAircraft.phase === 'taxiing' || selectedAircraft.phase === 'taking_off') &&
    selectedAircraft.runwayId;

  if (isDepartureAc) {
    const rwy = list.find((r) => r.id === selectedAircraft.runwayId);
    if (rwy) {
      const rwyLenNm = haversineNm(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
      const trueHeadingDeg = initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
      const hasCoords =
        Number.isFinite(Number(selectedAircraft.lat)) &&
        Number.isFinite(Number(selectedAircraft.lon));
      let isOnRunway = false;
      if (hasCoords) {
        const distNm = haversineNm(rwy.threshLat, rwy.threshLon, selectedAircraft.lat, selectedAircraft.lon);
        const bearingFromThresh = initialBearingDeg(
          rwy.threshLat,
          rwy.threshLon,
          selectedAircraft.lat,
          selectedAircraft.lon
        );
        const relAngle = toRadians(bearingFromThresh - trueHeadingDeg);
        const alongNm = distNm * Math.cos(relAngle);
        const crossTrackM = Math.abs(distNm * Math.sin(relAngle)) * 1852;
        const withinLength =
          alongNm >= -ON_RUNWAY_ALONG_PAD_NM &&
          alongNm <= rwyLenNm + ON_RUNWAY_ALONG_PAD_NM;
        const lowAlt =
          selectedAircraft.onGround ||
          selectedAircraft.altFt === null ||
          selectedAircraft.altFt === undefined ||
          Number(selectedAircraft.altFt) <= 600;
        isOnRunway = withinLength && crossTrackM <= ON_RUNWAY_CROSS_TRACK_M && lowAlt;
      }

      return {
        runwayId: rwy.id,
        runway: rwy,
        trueHeadingDeg,
        mode: 'aircraft_departure',
        phase: selectedAircraft.phase,
        isOnRunway,
        showTether: selectedAircraft.phase === 'taxiing' && !isOnRunway && hasCoords,
        showClimbVector: selectedAircraft.phase === 'taking_off',
        showThresholdHalo: !isOnRunway,
        ribbonStyle: isOnRunway
          ? {
              haloWeight: 10,
              haloOpacity: 0.1,
              coreWeight: 4,
              coreOpacity: 0.42,
              centerlineOpacity: 0.45,
            }
          : {
              haloWeight: 13,
              haloOpacity: 0.2,
              coreWeight: 4.5,
              coreOpacity: 0.86,
              centerlineOpacity: 0.9,
            },
      };
    }
  }

  if (selectedRunwayFilter && selectedRunwayFilter !== 'ALL') {
    const rwy = list.find((r) => r.id === selectedRunwayFilter);
    if (rwy) {
      return {
        runwayId: rwy.id,
        runway: rwy,
        trueHeadingDeg: initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon),
        mode: 'filter_only',
        phase: null,
        isOnRunway: false,
        showTether: false,
        showClimbVector: false,
        showThresholdHalo: true,
        ribbonStyle: {
          haloWeight: 12,
          haloOpacity: 0.18,
          coreWeight: 4,
          coreOpacity: 0.8,
          centerlineOpacity: 0.85,
        },
      };
    }
  }

  return null;
}
