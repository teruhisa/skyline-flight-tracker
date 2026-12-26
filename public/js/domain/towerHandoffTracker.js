import { getAltitudeAglFt } from './airportActivityClassifier.js';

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
    .filter((v) => v && v !== 'UNKNOWN' && !v.startsWith('~'));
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

/**
 * Returns true only when a flight lookup resolves a confirmed live-schedule arrival
 * at `primaryIata` and the aircraft is not holding short / lined up / rolling for departure.
 * Static adsbdb.com records frequently carry stale prior-leg inbound sectors and must never
 * eject taxiing or lined-up departures into `knownArrivalMap`.
 */
export function shouldRecordArrivingFromLookup(
  flight,
  primaryIata,
  { isDepartureLineup = false } = {}
) {
  if (!flight || isDepartureLineup) return false;
  const airport = String(primaryIata || '').trim().toUpperCase();
  if (!airport) return false;
  if (flight.routeStatus !== 'live_schedule') return false;
  const dest = String(flight.destination?.iata || '').trim().toUpperCase();
  const origin = String(flight.origin?.iata || '').trim().toUpperCase();
  return dest === airport && origin !== airport;
}

/**
 * Serializes non-expired known-arrival entries into a compact plain object
 * suitable for localStorage persistence or edge-cache snapshots.
 */
export function serializeKnownArrivalMap(
  knownArrivalMap,
  nowMs = Date.now(),
  ttlMs = TOWER_HANDOFF_POLICY.knownArrivalTtlMs,
  maxEntries = 250
) {
  if (!knownArrivalMap || typeof knownArrivalMap.entries !== 'function') return {};
  const fresh = [];
  for (const [rawKey, rawTs] of knownArrivalMap.entries()) {
    const key = String(rawKey || '').trim().toUpperCase();
    const ts = Number(rawTs);
    if (!key || key === 'UNKNOWN' || key.startsWith('~')) continue;
    if (!Number.isFinite(ts) || ts > nowMs + 60_000 || nowMs - ts > ttlMs) continue;
    fresh.push([key, ts]);
  }
  fresh.sort((a, b) => b[1] - a[1]);
  const out = {};
  for (const [k, ts] of fresh.slice(0, maxEntries)) {
    out[k] = ts;
  }
  return out;
}

/**
 * Hydrates a known-arrival Map from a persisted/cached plain object,
 * pruning stale entries past `ttlMs`.
 */
export function hydrateKnownArrivalMap(
  rawObj,
  nowMs = Date.now(),
  ttlMs = TOWER_HANDOFF_POLICY.knownArrivalTtlMs
) {
  const map = new Map();
  mergeKnownArrivalObject(map, rawObj, nowMs, ttlMs);
  return map;
}

/**
 * Merges newer entries from a plain `{ KEY: timestampMs }` object into `targetMap`,
 * prunes expired entries, and returns true if `targetMap` changed.
 */
export function mergeKnownArrivalObject(
  targetMap,
  rawObj,
  nowMs = Date.now(),
  ttlMs = TOWER_HANDOFF_POLICY.knownArrivalTtlMs
) {
  if (!targetMap) return false;
  let changed = false;
  if (rawObj && typeof rawObj === 'object' && !Array.isArray(rawObj)) {
    for (const [rawKey, rawTs] of Object.entries(rawObj)) {
      const key = String(rawKey || '').trim().toUpperCase();
      const ts = Number(rawTs);
      if (!key || key === 'UNKNOWN' || key.startsWith('~')) continue;
      if (!Number.isFinite(ts) || ts > nowMs + 60_000 || nowMs - ts > ttlMs) continue;
      const existing = targetMap.get(key);
      if (existing === undefined || ts > existing) {
        targetMap.set(key, ts);
        changed = true;
      }
    }
  }
  for (const [k, ts] of targetMap.entries()) {
    if (!Number.isFinite(ts) || nowMs - ts > ttlMs) {
      targetMap.delete(k);
      changed = true;
    }
  }
  return changed;
}

export function isHandedOffFromTower(ac, airport = null) {
  if (!ac) return true;
  const altAglFt = getAltitudeAglFt(ac.altFt, airport);
  if (altAglFt !== null && altAglFt >= TOWER_HANDOFF_POLICY.handoffAltitudeFt) {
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
 * Updates `airborneSeenMap` (key -> firstAirborneAtMs) and partitions taking-off aircraft into:
 * - `kept`: still within Airport Tower ATC control AND within the 10-second post-liftoff bay window
 * - `handedOff`: already past Airport Tower limits (2,500 ft AGL / 4 NM) or expired past 10s, so callers
 *   can preserve them in `overflight` for Quick Watch, map tracking, and active selection
 * plus `nextExpiryMs` so the UI can trigger exact P2-B dequeue right at the 10s mark.
 */
export function filterTowerAirborneAircraft(
  takingOffList = [],
  airborneSeenMap = new Map(),
  nowMs = Date.now(),
  policy = TOWER_HANDOFF_POLICY,
  airport = null
) {
  const kept = [];
  const handedOff = [];
  let nextExpiryMs = null;

  for (const ac of takingOffList) {
    const key = ac?.hex || ac?.callsign;
    if (!key) continue;

    // Immediately hand off if aircraft has already climbed past Airport Tower airspace
    if (isHandedOffFromTower(ac, airport)) {
      // Always mark as expired so brief barometric altitude jitter doesn't re-introduce it
      airborneSeenMap.set(key, nowMs - policy.maxAirborneInBayMs - 1);
      handedOff.push(ac);
      continue;
    }

    let firstSeenMs = airborneSeenMap.get(key);
    if (firstSeenMs === undefined) {
      firstSeenMs = nowMs;
      airborneSeenMap.set(key, firstSeenMs);
    }

    const elapsedMs = nowMs - firstSeenMs;
    if (elapsedMs > policy.maxAirborneInBayMs) {
      handedOff.push(ac);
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

  return { kept, handedOff, nextExpiryMs };
}
