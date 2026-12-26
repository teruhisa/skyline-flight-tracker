/**
 * Single-responsibility Airport Tower ATC handoff & 10-second post-liftoff strip retention tracker.
 *
 * Keeps newly airborne departing aircraft in the Airport Tower DEP Queue for up to 10 seconds
 * OR until they climb out of Airport Tower airspace (2,500 ft AGL or 4.0 NM from airfield),
 * whichever comes first — then dequeues them smoothly via P2-B strip motion.
 */

export const TOWER_HANDOFF_POLICY = Object.freeze({
  maxAirborneInBayMs: 10000,
  handoffAltitudeFt: 2500,
  handoffDistanceNm: 4.0,
  pruneStaleEntryMs: 10 * 60 * 1000,
  knownArrivalTtlMs: 20 * 60 * 1000,
});

function extractAircraftKeys(ac) {
  if (!ac) return [];
  return [ac.hex, ac.iataCode, ac.icaoCode, ac.callsign]
    .map((v) => String(v || '').trim().toUpperCase())
    .filter(Boolean);
}

/**
 * Records arriving aircraft (seen approaching or resolved with destination === airport)
 * so that once they touch down and taxi to the gate they are NEVER placed in the Departure Queue.
 */
export function recordArrivingAircraft(
  knownArrivalMap = new Map(),
  aircraftList = [],
  nowMs = Date.now(),
  ttlMs = TOWER_HANDOFF_POLICY.knownArrivalTtlMs
) {
  if (!knownArrivalMap) return;
  for (const ac of aircraftList) {
    for (const k of extractAircraftKeys(ac)) {
      knownArrivalMap.set(k, nowMs);
    }
  }
  for (const [k, ts] of knownArrivalMap.entries()) {
    if (nowMs - ts > ttlMs) knownArrivalMap.delete(k);
  }
}

export function isKnownArrivalAircraft(
  ac,
  knownArrivalMap = null,
  nowMs = Date.now(),
  ttlMs = TOWER_HANDOFF_POLICY.knownArrivalTtlMs
) {
  if (!ac || !knownArrivalMap || !knownArrivalMap.size) return false;
  for (const k of extractAircraftKeys(ac)) {
    const ts = knownArrivalMap.get(k);
    if (ts !== undefined && nowMs - ts <= ttlMs) {
      return true;
    }
  }
  return false;
}

export function isHandedOffFromTower(ac) {
  if (!ac) return true;
  if (ac.altFt !== null && ac.altFt !== undefined && Number(ac.altFt) >= TOWER_HANDOFF_POLICY.handoffAltitudeFt) {
    return true;
  }
  if (
    ac.distanceNm !== null &&
    ac.distanceNm !== undefined &&
    Number(ac.distanceNm) >= TOWER_HANDOFF_POLICY.handoffDistanceNm
  ) {
    return true;
  }
  return false;
}

/**
 * Updates `airborneSeenMap` (key -> firstAirborneAtMs) and returns ONLY taking-off aircraft
 * still within Airport Tower ATC control AND within the 10-second post-liftoff retention window,
 * plus `nextExpiryMs` so the UI can trigger exact P2-B dequeue right at the 10s mark.
 */
export function filterTowerAirborneAircraft(
  takingOffList = [],
  airborneSeenMap = new Map(),
  nowMs = Date.now(),
  policy = TOWER_HANDOFF_POLICY
) {
  const kept = [];
  let nextExpiryMs = null;

  for (const ac of takingOffList) {
    const key = ac?.hex || ac?.callsign;
    if (!key) continue;

    // Immediately hand off if aircraft has already climbed past Airport Tower airspace
    if (isHandedOffFromTower(ac)) {
      // Always mark as expired so brief barometric altitude jitter doesn't re-introduce it
      airborneSeenMap.set(key, nowMs - policy.maxAirborneInBayMs - 1);
      continue;
    }

    let firstSeenMs = airborneSeenMap.get(key);
    if (firstSeenMs === undefined) {
      firstSeenMs = nowMs;
      airborneSeenMap.set(key, firstSeenMs);
    }

    const elapsedMs = nowMs - firstSeenMs;
    if (elapsedMs > policy.maxAirborneInBayMs) {
      continue;
    }

    const remainingMs = Math.max(0, policy.maxAirborneInBayMs - elapsedMs);
    if (nextExpiryMs === null || remainingMs < nextExpiryMs) {
      nextExpiryMs = remainingMs;
    }

    kept.push({
      ...ac,
      airborneElapsedSec: Math.floor(elapsedMs / 1000),
      handoffRemainingSec: Math.ceil(remainingMs / 1000),
    });
  }

  // Prune old entries so map stays tiny during long sessions
  for (const [k, ts] of airborneSeenMap.entries()) {
    if (nowMs - ts > policy.pruneStaleEntryMs) {
      airborneSeenMap.delete(k);
    }
  }

  return { kept, nextExpiryMs };
}
