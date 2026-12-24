/**
 * Single-responsibility live radar polling policy and dual-cadence activity merger.
 *
 * - Airborne aircraft (taking off / approaching) refresh frequently (5s when zoomed into airport).
 * - On-ground aircraft refresh less frequently (30s) to avoid visual noise and unnecessary churn,
 *   while immediately removing any ground aircraft that has just rotated into takeoff.
 */

export const POLL_POLICY = Object.freeze({
  zoomedInMinZoom: 10,
  airborneZoomedInMs: 5000,
  airborneZoomedOutMs: 9000,
  groundRefreshMs: 30000,
});

export function getAirbornePollIntervalMs({ zoom = 10, activeTab = 'airport', isVisible = true, isOnline = true } = {}) {
  if (!isVisible || !isOnline || activeTab !== 'airport') return null;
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
