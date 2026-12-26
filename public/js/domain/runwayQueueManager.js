import { getAirportRunways } from '../data/runways.js';
import { getAltitudeAglFt } from './airportActivityClassifier.js';
import { findAirportByCode } from './airportLocator.js';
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

function virtualRunwayIdToHeadingDeg(id) {
  const match = String(id || '').match(/^(\d{2})$/);
  if (!match) return null;
  const num = Number(match[1]);
  if (num < 1 || num > 36) return null;
  return (num % 36) * 10;
}

function selectCoherentVirtualFlow(depWeights, arrWeights) {
  const virtualIds = new Set([...depWeights.keys(), ...arrWeights.keys()]);
  const virtualRunways = [];
  for (const id of virtualIds) {
    const headingDeg = virtualRunwayIdToHeadingDeg(id);
    if (headingDeg !== null) virtualRunways.push({ id, headingDeg });
  }
  if (!virtualRunways.length) {
    return {
      activeDepIds: depWeights.has('RWY') ? ['RWY'] : [],
      activeArrIds: arrWeights.has('RWY') ? ['RWY'] : [],
    };
  }
  return selectCoherentActiveFlow(virtualRunways, depWeights, arrWeights);
}

const OPPOSING_HEADING_DEG = 135;
const PARALLEL_HEADING_DEG = 20;
const FAST_ROLL_MIN_SPEED_KT = 30;
const LINEUP_LOCK_MAX_ALONG_NM = 0.45;
const ON_RUNWAY_ALONG_PAD_NM = 0.08;
const MAX_AIRBORNE_ASSIGN_HDG_DIFF_DEG = 65;
const MAX_APPROACH_ASSIGN_ALT_FT = 5000;
const MAX_FINAL_LABEL_ALT_FT = 3000;
const MAX_APPROACH_ASSIGN_CROSS_NM = 3.5;
const MAX_APPROACH_VOTE_ALONG_NM = 16;
const MAX_APPROACH_VOTE_CROSS_NM = 2.2;
const MAX_APPROACH_VOTE_HDG_DIFF_DEG = 45;
const MAX_DEP_VOTE_ALT_FT = 4000;
const MAX_DEP_VOTE_ALONG_NM = 6.5;
const MAX_DEP_VOTE_CROSS_NM = 1.5;
const MAX_DEP_VOTE_HDG_DIFF_DEG = 35;

/**
 * Returns a runway's true geographic heading (thresh -> end), matching ADS-B track/true_heading
 * and eliminating magnetic declination skew (e.g. ~14° at SFO). Falls back to declared headingDeg.
 */
function getRunwayTrueHeading(runway) {
  if (
    Number.isFinite(runway?.threshLat) &&
    Number.isFinite(runway?.threshLon) &&
    Number.isFinite(runway?.endLat) &&
    Number.isFinite(runway?.endLon) &&
    haversineNm(runway.threshLat, runway.threshLon, runway.endLat, runway.endLon) > 0.01
  ) {
    return initialBearingDeg(runway.threshLat, runway.threshLon, runway.endLat, runway.endLon);
  }
  return runway?.headingDeg ?? 0;
}

/**
 * Computes signed along-track and perpendicular cross-track distance (NM) from a runway threshold.
 */
function runwayRelativeNm(lat, lon, runway) {
  const trueHeadingDeg = getRunwayTrueHeading(runway);
  const distNm = haversineNm(runway.threshLat, runway.threshLon, lat, lon);
  const bearingFromThresh = initialBearingDeg(runway.threshLat, runway.threshLon, lat, lon);
  const relAngle = toRadians(bearingFromThresh - trueHeadingDeg);
  const alongNm = distNm * Math.cos(relAngle);
  const crossNm = Math.abs(distNm * Math.sin(relAngle));
  return { distNm, alongNm, crossNm, trueHeadingDeg };
}

function getEligibleAirborneRunways(runways, isApproach) {
  const eligible = runways.filter((r) => {
    const role = r.role || 'both';
    return isApproach ? role === 'arrival' || role === 'both' : role === 'departure' || role === 'both';
  });
  return eligible.length ? eligible : runways;
}

function maxApproachAltFt(alongNm, { strict = false } = {}) {
  const backNm = Math.max(0, -alongNm);
  const base = strict ? 2000 : 2500;
  const slopeFtPerNm = strict ? 500 : 550;
  const padFt = strict ? 1500 : 1800;
  return Math.min(MAX_APPROACH_ASSIGN_ALT_FT, Math.max(base, backNm * slopeFtPerNm + padFt));
}

function isApproachAltitudePlausible(ac, rel, { strict = false, airport = null } = {}) {
  const altAglFt = getAltitudeAglFt(ac.altFt, airport);
  if (altAglFt === null) return true;
  return altAglFt <= maxApproachAltFt(rel.alongNm, { strict });
}

function isOpposingHeadings(headingDeg, flowHeadings) {
  return (
    flowHeadings.length > 0 &&
    flowHeadings.some((hdg) => angularDiffDeg(headingDeg, hdg) >= OPPOSING_HEADING_DEG)
  );
}

function getRunwayHeadings(runways, ids = []) {
  if (!ids.length) return [];
  const idSet = new Set(ids);
  return runways.filter((r) => idSet.has(r.id)).map((r) => getRunwayTrueHeading(r));
}

function getFlowHeadings(runways, activeDepIds = [], activeArrIds = []) {
  return getRunwayHeadings(runways, [...activeDepIds, ...activeArrIds]);
}

function collectAssignedRunwayHeadings(aircraftList, runwayById) {
  const headings = [];
  for (const ac of aircraftList) {
    if (!ac?.runwayId) continue;
    const rwy = runwayById.get(ac.runwayId);
    if (rwy) headings.push(getRunwayTrueHeading(rwy));
  }
  return headings;
}

function hasOpposingRunwayAssignments(aircraftList, runwayById) {
  const headings = collectAssignedRunwayHeadings(aircraftList, runwayById);
  for (let i = 0; i < headings.length; i += 1) {
    for (let j = i + 1; j < headings.length; j += 1) {
      if (angularDiffDeg(headings[i], headings[j]) >= OPPOSING_HEADING_DEG) {
        return true;
      }
    }
  }
  return false;
}

function rankAssignedRunwayIds(aircraftList, runways, maxCount = 3) {
  const counts = new Map();
  for (const ac of aircraftList) {
    if (ac?.runwayId) counts.set(ac.runwayId, (counts.get(ac.runwayId) || 0) + 1);
  }
  if (!counts.size) return [];
  const indexById = new Map(runways.map((r, i) => [r.id, i]));
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (indexById.get(a[0]) ?? 999) - (indexById.get(b[0]) ?? 999))
    .slice(0, maxCount)
    .map(([id]) => id);
}

/**
 * Ranks assigned runway IDs while rejecting any runway that opposes anchorHeadings
 * or an already-accepted higher-ranked runway.
 */
function rankNonOpposingAssignedRunwayIds(
  aircraftList,
  runways,
  runwayById,
  anchorHeadings = [],
  maxCount = 3
) {
  const acceptedIds = [];
  const acceptedHeadings = [...anchorHeadings];
  for (const id of rankAssignedRunwayIds(aircraftList, runways, runways.length)) {
    const rwy = runwayById.get(id);
    if (!rwy) continue;
    const hdg = getRunwayTrueHeading(rwy);
    if (isOpposingHeadings(hdg, acceptedHeadings)) continue;
    acceptedIds.push(id);
    acceptedHeadings.push(hdg);
    if (acceptedIds.length >= maxCount) break;
  }
  return acceptedIds;
}

/**
 * Greedily elects non-opposing runway headings around anchorHeadings using parallel-heading
 * cluster weight and caller-supplied tie-break ranks so a snapshot never assigns opposing ends.
 */
function electCoherentRunwayHeadings(aircraftList, runways, runwayById, anchorHeadings, scoreFn) {
  const indexById = new Map(runways.map((r, i) => [r.id, i]));
  const statsById = new Map();
  for (const ac of aircraftList) {
    if (!ac?.runwayId) continue;
    const rwy = runwayById.get(ac.runwayId);
    if (!rwy) continue;
    const trueHeadingDeg = getRunwayTrueHeading(rwy);
    if (isOpposingHeadings(trueHeadingDeg, anchorHeadings)) continue;
    const { weight, primaryRank, secondaryRank } = scoreFn(ac);
    const existing = statsById.get(rwy.id);
    if (existing) {
      existing.totalWeight += weight;
      existing.primaryRank = Math.min(existing.primaryRank, primaryRank);
      existing.secondaryRank = Math.min(existing.secondaryRank, secondaryRank);
    } else {
      statsById.set(rwy.id, {
        id: rwy.id,
        index: indexById.get(rwy.id) ?? 999,
        trueHeadingDeg,
        totalWeight: weight,
        primaryRank,
        secondaryRank,
      });
    }
  }

  const candidates = [...statsById.values()];
  for (const c of candidates) {
    c.clusterWeight = candidates.reduce(
      (sum, other) =>
        angularDiffDeg(c.trueHeadingDeg, other.trueHeadingDeg) <= PARALLEL_HEADING_DEG
          ? sum + other.totalWeight
          : sum,
      0
    );
  }
  candidates.sort(
    (a, b) =>
      b.clusterWeight - a.clusterWeight ||
      b.totalWeight - a.totalWeight ||
      a.primaryRank - b.primaryRank ||
      a.secondaryRank - b.secondaryRank ||
      a.index - b.index
  );

  const acceptedHeadings = [...anchorHeadings];
  for (const c of candidates) {
    if (!isOpposingHeadings(c.trueHeadingDeg, acceptedHeadings)) {
      acceptedHeadings.push(c.trueHeadingDeg);
    }
  }
  return acceptedHeadings;
}

/**
 * Selects up to two fallback runways for a given role while rejecting any runway
 * that opposes active or already-selected fallback headings.
 */
function selectFallbackRunways(runways, role, anchorHeadings = []) {
  const acceptedIds = [];
  const acceptedHeadings = [...anchorHeadings];
  for (const rwy of runways) {
    if (rwy.role !== role) continue;
    const hdg = getRunwayTrueHeading(rwy);
    if (isOpposingHeadings(hdg, acceptedHeadings)) continue;
    acceptedIds.push(rwy.id);
    acceptedHeadings.push(hdg);
    if (acceptedIds.length >= 2) break;
  }
  return acceptedIds;
}

function scoreRunwayForAirborne(ac, runway, isApproach, airport = null) {
  const rel = runwayRelativeNm(ac.lat, ac.lon, runway);
  const hdgDiff =
    ac.headingDeg !== null && ac.headingDeg !== undefined
      ? angularDiffDeg(ac.headingDeg, rel.trueHeadingDeg)
      : 45;

  // Reject opposing / heavily off-course headings cleanly
  if (hdgDiff > MAX_AIRBORNE_ASSIGN_HDG_DIFF_DEG) return Number.POSITIVE_INFINITY;

  // Reject high-altitude downwind/transition aircraft or gross cross-track mismatches for approaches
  if (isApproach) {
    if (rel.alongNm > 1.5) return Number.POSITIVE_INFINITY;
    if (!isApproachAltitudePlausible(ac, rel, { strict: false, airport })) return Number.POSITIVE_INFINITY;
    const maxCross = Math.min(
      MAX_APPROACH_ASSIGN_CROSS_NM,
      Math.max(2.2, Math.abs(rel.alongNm) * 0.3)
    );
    if (rel.crossNm > maxCross) return Number.POSITIVE_INFINITY;
  }

  const sidePenalty = !isApproach && rel.alongNm < -1.5 ? 12 : 0;
  const roleBonus =
    (isApproach && runway.role === 'arrival') || (!isApproach && runway.role === 'departure')
      ? -0.35
      : 0;

  return rel.crossNm * 2.2 + hdgDiff / 15 + sidePenalty + roleBonus;
}

function computeCorridorVoteWeight(ac, runway, isApproach, airport = null) {
  const rel = runwayRelativeNm(ac.lat, ac.lon, runway);
  const hasHeading = ac.headingDeg !== null && ac.headingDeg !== undefined;
  const hdgDiff = hasHeading ? angularDiffDeg(ac.headingDeg, rel.trueHeadingDeg) : 99;
  const altAglFt = getAltitudeAglFt(ac.altFt, airport);
  const hasAlt = altAglFt !== null;

  if (isApproach) {
    if (rel.alongNm > 0.8 || rel.alongNm < -MAX_APPROACH_VOTE_ALONG_NM) return 0;
    if (rel.crossNm > MAX_APPROACH_VOTE_CROSS_NM || hdgDiff > MAX_APPROACH_VOTE_HDG_DIFF_DEG) return 0;
    if (!isApproachAltitudePlausible(ac, rel, { strict: true, airport })) return 0;
    if (!hasAlt) return rel.crossNm <= 1.5 && hdgDiff <= 30 ? 1 : 0;
    if (rel.distNm <= 6 && altAglFt <= 2500) return 3;
    if (rel.distNm <= 12 && altAglFt <= 4000) return 2;
    return 1;
  }

  if (rel.alongNm < -0.3 || rel.alongNm > MAX_DEP_VOTE_ALONG_NM) return 0;
  if (rel.crossNm > MAX_DEP_VOTE_CROSS_NM || hdgDiff > MAX_DEP_VOTE_HDG_DIFF_DEG) return 0;
  if (hasAlt && altAglFt > MAX_DEP_VOTE_ALT_FT) return 0;
  if (!hasAlt) return rel.crossNm <= 1.0 && hdgDiff <= 25 ? 1 : 0;
  if (altAglFt <= 1800 && rel.alongNm <= 3.5) return 3;
  if (altAglFt <= 3500) return 2;
  return 1;
}

function computeVirtualVoteWeight(ac, isApproach, airport = null) {
  const altAglFt = getAltitudeAglFt(ac.altFt, airport);
  const hasAlt = altAglFt !== null;
  const distNm = Number.isFinite(ac.distanceNm) ? ac.distanceNm : 99;
  if (isApproach) {
    if (hasAlt && altAglFt > MAX_APPROACH_ASSIGN_ALT_FT) return 0;
    if (!hasAlt) return 1;
    if (distNm <= 6 && altAglFt <= 2500) return 3;
    if (distNm <= 12 && altAglFt <= 4000) return 2;
    return 1;
  }
  if (hasAlt && altAglFt > MAX_DEP_VOTE_ALT_FT) return 0;
  if (!hasAlt) return 1;
  if (altAglFt <= 1800 && distNm <= 3.5) return 3;
  if (altAglFt <= 3500) return 2;
  return 1;
}

/**
 * Elects a single physically coherent airfield flow (no mutually opposing runways >= 135° apart)
 * using parallel-heading cluster weight so noise votes cannot poison taxi/departure assignment.
 */
function selectCoherentActiveFlow(runways, depWeights, arrWeights) {
  const candidates = runways
    .map((rwy, index) => {
      const depWeight = depWeights.get(rwy.id) || 0;
      const arrWeight = arrWeights.get(rwy.id) || 0;
      return {
        rwy,
        index,
        trueHeadingDeg: getRunwayTrueHeading(rwy),
        depWeight,
        arrWeight,
        totalWeight: depWeight + arrWeight,
      };
    })
    .filter((c) => c.totalWeight > 0);

  if (!candidates.length) {
    return { activeDepIds: [], activeArrIds: [] };
  }

  for (const c of candidates) {
    c.clusterWeight = candidates.reduce(
      (sum, other) =>
        angularDiffDeg(c.trueHeadingDeg, other.trueHeadingDeg) <= PARALLEL_HEADING_DEG
          ? sum + other.totalWeight
          : sum,
      0
    );
  }

  candidates.sort(
    (a, b) =>
      b.clusterWeight - a.clusterWeight ||
      b.totalWeight - a.totalWeight ||
      a.index - b.index
  );

  const coherent = [];
  const acceptedHeadings = [];
  for (const c of candidates) {
    if (!isOpposingHeadings(c.trueHeadingDeg, acceptedHeadings)) {
      coherent.push(c);
      acceptedHeadings.push(c.trueHeadingDeg);
    }
  }

  const activeDepIds = coherent
    .filter((c) => c.depWeight > 0)
    .sort((a, b) => b.depWeight - a.depWeight || a.index - b.index)
    .slice(0, 3)
    .map((c) => c.rwy.id);

  const activeArrIds = coherent
    .filter((c) => c.arrWeight > 0)
    .sort((a, b) => b.arrWeight - a.arrWeight || a.index - b.index)
    .slice(0, 3)
    .map((c) => c.rwy.id);

  return { activeDepIds, activeArrIds };
}

export function assignRunwayForAircraft(
  ac,
  airport,
  runways = [],
  activeDepIds = [],
  activeArrIds = [],
  extraFlowHeadings = []
) {
  if (!ac || !airport) return { runwayId: null, distToThreshNm: null };

  if (!runways.length) {
    const runwayId = headingToVirtualRunwayId(ac.headingDeg);
    if (ac.phase === 'taking_off' || ac.phase === 'approaching') {
      const activeHeadings = [...activeDepIds, ...activeArrIds]
        .map(virtualRunwayIdToHeadingDeg)
        .filter((h) => h !== null);
      const virtualHdg = virtualRunwayIdToHeadingDeg(runwayId);
      if (virtualHdg !== null && isOpposingHeadings(virtualHdg, activeHeadings)) {
        return { runwayId: null, distToThreshNm: ac.distanceNm ?? null };
      }
    }
    return {
      runwayId,
      distToThreshNm: ac.distanceNm ?? null,
    };
  }

  const activeFlowHeadings = [
    ...getFlowHeadings(runways, activeDepIds, activeArrIds),
    ...extraFlowHeadings,
  ];

  if (ac.phase === 'taking_off' || ac.phase === 'approaching') {
    const isApproach = ac.phase === 'approaching';
    const roleEligible = getEligibleAirborneRunways(runways, isApproach);
    const airbornePool = activeFlowHeadings.length
      ? roleEligible.filter((r) => !isOpposingHeadings(getRunwayTrueHeading(r), activeFlowHeadings))
      : roleEligible;
    let best = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const rwy of airbornePool) {
      const score = scoreRunwayForAirborne(ac, rwy, isApproach, airport);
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
    return {
      runwayId: null,
      distToThreshNm: ac.distanceNm ?? null,
    };
  }

  // For taxiing aircraft: consider all departure/both runways NOT opposing the active airfield flow
  // (e.g., at SFO under West Plan with 01R/01L & 28R/28L active, allow 28R/28L departures alongside 01R/01L
  // while excluding opposing 10L/10R/19L/19R and arrival-only runways such as SFO 19L/19R).
  const depCapable = runways.filter((r) => r.role === 'departure' || r.role === 'both');
  const flowFiltered = depCapable.filter((r) => !isOpposingHeadings(getRunwayTrueHeading(r), activeFlowHeadings));
  const pool = flowFiltered.length ? flowFiltered : depCapable.length ? depCapable : runways;

  // Priority 1: Physical on-runway lineup lock (aircraft is directly on a runway threshold aligned
  // for takeoff, or accelerating on a fast takeoff roll anywhere down the runway).
  const isFastRoll =
    Number.isFinite(ac.groundSpeedKt) && ac.groundSpeedKt >= FAST_ROLL_MIN_SPEED_KT;
  let linedUp = null;
  let linedUpCrossM = Number.POSITIVE_INFINITY;
  for (const rwy of pool) {
    const trueHdg = getRunwayTrueHeading(rwy);
    const hasEnd = Number.isFinite(rwy.endLat) && Number.isFinite(rwy.endLon);
    const maxAlongNm =
      isFastRoll && hasEnd
        ? Math.max(
            LINEUP_LOCK_MAX_ALONG_NM,
            haversineNm(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon) +
              ON_RUNWAY_ALONG_PAD_NM
          )
        : LINEUP_LOCK_MAX_ALONG_NM;
    const distNm = haversineNm(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const brg = initialBearingDeg(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const relRad = toRadians(brg - trueHdg);
    const alongNm = distNm * Math.cos(relRad);
    const crossM = Math.abs(distNm * Math.sin(relRad)) * 1852;
    const hdgOk = Number.isFinite(ac.headingDeg) && angularDiffDeg(ac.headingDeg, trueHdg) <= 35;
    if (hdgOk && crossM <= 75 && alongNm >= -0.08 && alongNm <= maxAlongNm && crossM < linedUpCrossM) {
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
 * Assigns contiguous per-runway departure queue positions (#1, #2, #3...) to taxiing aircraft
 * sorted by threshold distance (tie-broken by ground speed). Safe to re-run after filtering
 * out known arrivals or dismissed strips so queue ranks never skip numbers.
 */
export function rankDepartureTaxiing(taxiingList = []) {
  const runwayDepRank = new Map();
  const orderedTaxi = [...taxiingList].sort(
    (a, b) =>
      (a.distToThreshNm ?? 99) - (b.distToThreshNm ?? 99) ||
      (b.groundSpeedKt ?? 0) - (a.groundSpeedKt ?? 0)
  );

  return orderedTaxi.map((ac) => {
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

  // 1. Collect corridor-qualified weighted votes from airborne departures & arrivals
  //    so high-altitude downwind/transition traffic never poisons the active airfield flow.
  const depWeights = new Map();
  const arrWeights = new Map();
  const runwayById = new Map(runways.map((r) => [r.id, r]));

  const initialTakingOff = (classifiedActivity.takingOff || []).map((ac) => {
    const initial = assignRunwayForAircraft(ac, airport, runways);
    if (initial.runwayId) {
      const rwy = runwayById.get(initial.runwayId);
      const weight = rwy
        ? computeCorridorVoteWeight(ac, rwy, false, airport)
        : computeVirtualVoteWeight(ac, false, airport);
      if (weight > 0) depWeights.set(initial.runwayId, (depWeights.get(initial.runwayId) || 0) + weight);
    }
    return { ac, initial };
  });

  const initialApproaching = (classifiedActivity.approaching || []).map((ac) => {
    const initial = assignRunwayForAircraft(ac, airport, runways);
    if (initial.runwayId) {
      const rwy = runwayById.get(initial.runwayId);
      const weight = rwy
        ? computeCorridorVoteWeight(ac, rwy, true, airport)
        : computeVirtualVoteWeight(ac, true, airport);
      if (weight > 0) arrWeights.set(initial.runwayId, (arrWeights.get(initial.runwayId) || 0) + weight);
    }
    return { ac, initial };
  });

  const { activeDepIds, activeArrIds } = runways.length
    ? selectCoherentActiveFlow(runways, depWeights, arrWeights)
    : selectCoherentVirtualFlow(depWeights, arrWeights);

  // Re-assign airborne aircraft strictly against the elected coherent airfield flow, then
  // resolve any mutual opposition introduced on unvoted perpendicular axes or empty-vote hubs.
  let takingOff = initialTakingOff.map(({ ac }) => {
    const { runwayId, distToThreshNm } = assignRunwayForAircraft(
      ac,
      airport,
      runways,
      activeDepIds,
      activeArrIds
    );
    return { ...ac, runwayId, distToThreshNm };
  });

  let approaching = initialApproaching.map(({ ac }) => {
    const { runwayId, distToThreshNm } = assignRunwayForAircraft(
      ac,
      airport,
      runways,
      activeDepIds,
      activeArrIds
    );
    return { ...ac, runwayId, distToThreshNm };
  });

  const baseFlowHeadings = getFlowHeadings(runways, activeDepIds, activeArrIds);
  let airborneAnchorHeadings = baseFlowHeadings;
  if (runways.length) {
    const allAirborne = [...takingOff, ...approaching];
    if (hasOpposingRunwayAssignments(allAirborne, runwayById)) {
      const coherentAirborneHeadings = electCoherentRunwayHeadings(
        allAirborne,
        runways,
        runwayById,
        baseFlowHeadings,
        (ac) => {
          const altAglFt = getAltitudeAglFt(ac.altFt, airport);
          const alt = altAglFt !== null ? altAglFt : 6000;
          const dist = Number.isFinite(ac.distToThreshNm) ? ac.distToThreshNm : 10;
          return {
            weight: (alt <= 3000 ? 3 : alt <= 5000 ? 2 : 1) + (dist <= 6 ? 1 : 0),
            primaryRank: alt,
            secondaryRank: dist,
          };
        }
      );
      const reassignIfOpposing = (ac) => {
        if (!ac.runwayId) return ac;
        const rwy = runwayById.get(ac.runwayId);
        if (!rwy || !isOpposingHeadings(getRunwayTrueHeading(rwy), coherentAirborneHeadings)) {
          return ac;
        }
        const { runwayId, distToThreshNm } = assignRunwayForAircraft(
          ac,
          airport,
          runways,
          activeDepIds,
          activeArrIds,
          coherentAirborneHeadings
        );
        return { ...ac, runwayId, distToThreshNm };
      };
      takingOff = takingOff.map(reassignIfOpposing);
      approaching = approaching.map(reassignIfOpposing);
      airborneAnchorHeadings = coherentAirborneHeadings;
    } else {
      airborneAnchorHeadings = [
        ...baseFlowHeadings,
        ...collectAssignedRunwayHeadings(allAirborne, runwayById),
      ];
    }
  }

  const activeDepSet = new Set(activeDepIds);
  const activeArrSet = new Set(activeArrIds);
  const activeArrHeadings = getRunwayHeadings(runways, activeArrIds);
  const activeDepHeadings = getRunwayHeadings(runways, activeDepIds);
  const isArrivalCorridorRunway = (r) =>
    activeArrSet.has(r.id) ||
    r.role === 'arrival' ||
    (r.role !== 'departure' &&
      activeArrHeadings.some((hdg) => angularDiffDeg(getRunwayTrueHeading(r), hdg) <= 10));
  const arrOnlyRunways = runways.filter((r) => !activeDepSet.has(r.id) && isArrivalCorridorRunway(r));
  const sharedArrRunways = runways.filter((r) => activeDepSet.has(r.id) && isArrivalCorridorRunway(r));

  const matchesRunwayRollout = (ac, rwy, { minAlongNm, minSpeedKt, maxSpeedKt = Number.POSITIVE_INFINITY }) => {
    const gs = ac.groundSpeedKt ?? 0;
    if (gs < minSpeedKt || gs > maxSpeedKt) return false;
    const rwyLenNm = haversineNm(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
    const trueHdg = initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
    const distNm = haversineNm(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const brg = initialBearingDeg(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const relRad = toRadians(brg - trueHdg);
    const alongNm = distNm * Math.cos(relRad);
    const crossM = Math.abs(distNm * Math.sin(relRad)) * 1852;
    const hdgOk = ac.headingDeg === null || angularDiffDeg(ac.headingDeg, trueHdg) <= 45;
    return crossM <= 80 && alongNm >= minAlongNm && alongNm <= rwyLenNm + 0.15 && hdgOk;
  };

  // Detect landing rollouts & high-speed exits on arrival-only runways (>=15 kt)
  // AND decelerating midfield rollouts (15–80 kt, >=0.55 NM past threshold) on shared
  // arrival/departure runways (e.g. SFO 28L/28R when a heavy also departs 28L/28R).
  const isOnArrivalRollout = (ac) => {
    for (const rwy of arrOnlyRunways) {
      if (matchesRunwayRollout(ac, rwy, { minAlongNm: 0.2, minSpeedKt: 15 })) {
        return true;
      }
    }
    for (const rwy of sharedArrRunways) {
      if (matchesRunwayRollout(ac, rwy, { minAlongNm: 0.55, minSpeedKt: 15, maxSpeedKt: 80 })) {
        return true;
      }
    }
    return false;
  };

  // 2. Assign taxiing aircraft against coherent airborne anchors & separate landing rollouts
  let departureTaxiing = [];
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
      activeArrIds,
      airborneAnchorHeadings
    );
    const holdingShort =
      runways.length > 0 && distToThreshNm !== null && distToThreshNm <= LINEUP_LOCK_MAX_ALONG_NM;
    departureTaxiing.push({ ...ac, runwayId, distToThreshNm, holdingShort });
  }

  // Enforce mutual coherence across perpendicular taxiing assignments (e.g. JFK 13R vs 31L
  // while 22R/22L are active) so a single snapshot never assigns opposing ends of one runway.
  if (runways.length && hasOpposingRunwayAssignments(departureTaxiing, runwayById)) {
    const coherentTaxiHeadings = electCoherentRunwayHeadings(
      departureTaxiing,
      runways,
      runwayById,
      airborneAnchorHeadings,
      (ac) => {
        const gs = Number.isFinite(ac.groundSpeedKt) ? ac.groundSpeedKt : 0;
        const dist = Number.isFinite(ac.distToThreshNm) ? ac.distToThreshNm : 99;
        return {
          weight: gs >= FAST_ROLL_MIN_SPEED_KT ? 3 : dist <= LINEUP_LOCK_MAX_ALONG_NM ? 2 : 1,
          primaryRank: dist,
          secondaryRank: -gs,
        };
      }
    );
    departureTaxiing = departureTaxiing.map((ac) => {
      if (!ac.runwayId) return ac;
      const rwy = runwayById.get(ac.runwayId);
      if (!rwy || !isOpposingHeadings(getRunwayTrueHeading(rwy), coherentTaxiHeadings)) {
        return ac;
      }
      const { runwayId, distToThreshNm } = assignRunwayForAircraft(
        ac,
        airport,
        runways,
        activeDepIds,
        activeArrIds,
        coherentTaxiHeadings
      );
      const holdingShort =
        runways.length > 0 && distToThreshNm !== null && distToThreshNm <= LINEUP_LOCK_MAX_ALONG_NM;
      return { ...ac, runwayId, distToThreshNm, holdingShort };
    });
  }
  const taxiing = departureTaxiing;

  // 3. Build ordered Takeoff Queue per runway (airborne roll/initial climb -> holding short -> taxiing by threshold distance)
  const rankedTaxiing = rankDepartureTaxiing(taxiing);

  const rankedTakingOff = takingOff.map((ac) => ({
    ...ac,
    queuePosition: 0,
    queueLabel: 'AIRBORNE',
    estWaitMin: 0,
  }));

  const departureQueue = [...rankedTakingOff, ...rankedTaxiing];

  // 4. Build ordered Landing Queue per runway (established final-approach aircraft first;
  //    high-altitude downwind/transition aircraft never claim FINAL #1 or #1 ARR).
  const runwayArrRank = new Map();
  const orderedApproaching = [...approaching].sort((a, b) => {
    const tierA = a.runwayId ? 0 : 1;
    const tierB = b.runwayId ? 0 : 1;
    if (tierA !== tierB) return tierA - tierB;
    return (
      (a.distToThreshNm ?? a.distanceNm ?? 99) - (b.distToThreshNm ?? b.distanceNm ?? 99) ||
      (a.altFt ?? 99999) - (b.altFt ?? 99999)
    );
  });

  const arrivalQueue = orderedApproaching.map((ac) => {
    const dist = ac.distToThreshNm ?? ac.distanceNm ?? 0;
    const spd = Math.max(115, ac.groundSpeedKt || 150);
    const etaMin = Math.max(1, Math.round((dist / spd) * 60));
    if (!ac.runwayId) {
      return {
        ...ac,
        queuePosition: null,
        queueLabel: 'INBOUND',
        estEtaMin: etaMin,
      };
    }
    const nextRank = (runwayArrRank.get(ac.runwayId) || 0) + 1;
    runwayArrRank.set(ac.runwayId, nextRank);
    const altAglFt = getAltitudeAglFt(ac.altFt, airport);
    const eligibleForFinal =
      nextRank === 1 &&
      dist <= 5 &&
      (altAglFt === null || altAglFt <= MAX_FINAL_LABEL_ALT_FT);
    return {
      ...ac,
      queuePosition: nextRank,
      queueLabel: eligibleForFinal ? 'FINAL #1' : `#${nextRank} ARR`,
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

  const effectiveDepSeed = activeDepIds.length
    ? activeDepIds
    : runways.length
      ? rankAssignedRunwayIds(takingOff, runways)
      : [];
  const effectiveArrSeed = activeArrIds.length
    ? activeArrIds
    : runways.length
      ? rankAssignedRunwayIds(approaching, runways)
      : [];
  const effectiveArrHeadings = getRunwayHeadings(runways, effectiveArrSeed);
  const taxiDepSeed =
    !effectiveDepSeed.length && runways.length
      ? rankNonOpposingAssignedRunwayIds(
          departureTaxiing,
          runways,
          runwayById,
          effectiveArrHeadings
        )
      : [];
  const taxiAnchorHeadings = collectAssignedRunwayHeadings(departureTaxiing, runwayById);
  const fallbackDepIds = effectiveDepSeed.length
    ? effectiveDepSeed
    : taxiDepSeed.length
      ? taxiDepSeed
      : selectFallbackRunways(runways, 'departure', [
          ...effectiveArrHeadings,
          ...taxiAnchorHeadings,
        ]);
  const fallbackArrIds = effectiveArrSeed.length
    ? effectiveArrSeed
    : selectFallbackRunways(runways, 'arrival', [
        ...getRunwayHeadings(runways, fallbackDepIds),
        ...taxiAnchorHeadings,
      ]);

  return {
    activeRunways: {
      departures: fallbackDepIds,
      arrivals: fallbackArrIds,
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
const LINEUP_MAX_ALONG_NM = 0.45;
const LINEUP_MAX_CROSS_M = 85;
const LINEUP_MAX_SPEED_KT = 80;
const LINEUP_MAX_HDG_DIFF_DEG = 35;
const HOLD_SHORT_PAD_MIN_ALONG_NM = -0.16;
const HOLD_SHORT_PAD_MAX_ALONG_NM = 0.15;
const HOLD_SHORT_PAD_MAX_CROSS_M = 145;
const HOLD_SHORT_PAD_MAX_SPEED_KT = 35;

/**
 * Detects whether a surface aircraft is physically lined up, holding short at a departure
 * runway threshold, or accelerating on an early takeoff roll along a departure-capable runway.
 * Arrival-only runways (e.g. SFO 19L/19R) and descending short-final tracks return false.
 */
export function isDepartureLineupOrRoll(ac, airportIata) {
  if (!ac || !airportIata) return false;
  if (ac.isArrivingTaxi || ac.phase === 'approaching' || ac.phase === 'ground') return false;
  const airport = findAirportByCode(airportIata);
  const altAglFt = getAltitudeAglFt(ac.altFt, airport);
  const isSurface = ac.onGround || (altAglFt !== null && altAglFt <= 150);
  if (!isSurface) return false;
  if (!ac.onGround && Number.isFinite(ac.verticalRateFpm) && ac.verticalRateFpm <= -250) {
    return false;
  }
  if (!Number.isFinite(ac.lat) || !Number.isFinite(ac.lon) || !Number.isFinite(ac.headingDeg)) {
    return false;
  }
  const runways = getAirportRunways(airportIata);
  if (!runways.length) return false;

  const gs = Number.isFinite(ac.groundSpeedKt) ? ac.groundSpeedKt : null;
  for (const rwy of runways) {
    if (rwy.role === 'arrival') continue;
    const trueHdg = getRunwayTrueHeading(rwy);
    if (angularDiffDeg(ac.headingDeg, trueHdg) > LINEUP_MAX_HDG_DIFF_DEG) continue;
    const rwyLenNm = haversineNm(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
    const distNm = haversineNm(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const brg = initialBearingDeg(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const relRad = toRadians(brg - trueHdg);
    const alongNm = distNm * Math.cos(relRad);
    const crossM = Math.abs(distNm * Math.sin(relRad)) * 1852;

    if (
      rwy.role === 'departure' &&
      crossM <= 90 &&
      alongNm >= -0.15 &&
      alongNm <= rwyLenNm + 0.15
    ) {
      return true;
    }
    if (
      crossM <= LINEUP_MAX_CROSS_M &&
      alongNm >= -0.12 &&
      alongNm <= LINEUP_MAX_ALONG_NM &&
      (gs === null || gs <= LINEUP_MAX_SPEED_KT)
    ) {
      return true;
    }
    if (
      crossM <= HOLD_SHORT_PAD_MAX_CROSS_M &&
      alongNm >= HOLD_SHORT_PAD_MIN_ALONG_NM &&
      alongNm <= HOLD_SHORT_PAD_MAX_ALONG_NM &&
      (gs === null || gs <= HOLD_SHORT_PAD_MAX_SPEED_KT)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Pure W1+W2 departure runway highlight resolver.
 * When a departure-queue aircraft (taxiing or taking_off) is selected, resolves its assigned runway,
 * detects whether the aircraft is physically on the runway (to dim the signal ribbon for clarity),
 * and computes lead-in tether / threshold halo / climb-out flags.
 */
export function resolveDepartureRunwayHighlight(
  selectedAircraft,
  runways = [],
  selectedRunwayFilter = 'ALL',
  airport = null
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
        const altAglFt = getAltitudeAglFt(selectedAircraft.altFt, airport);
        const lowAlt =
          selectedAircraft.onGround ||
          altAglFt === null ||
          altAglFt <= 600;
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
