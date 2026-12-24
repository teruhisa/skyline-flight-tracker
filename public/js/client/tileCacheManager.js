import { planFlightTileCache } from '../domain/tileCachePlanner.js';

const CACHE_PREFIX = 'flight-tiles-';

function cacheNameForFlight(flightId) {
  return `${CACHE_PREFIX}${flightId}`;
}

/**
 * Downloads tiered offline map tiles (Origin z10-13, Dest z10-13, Corridor z3-6)
 * into Cache Storage with bounded concurrency for iOS Safari reliability.
 */
export async function cacheFlightMapPack(flight, onProgress, options = {}) {
  if (typeof caches === 'undefined') {
    throw new Error('Offline Cache Storage requires HTTPS or localhost.');
  }
  if (!flight?.origin || !flight?.destination) {
    throw new Error('Origin and destination coordinates are required to cache the flight map.');
  }

  // Request persistent storage on iOS/Safari so cached tiles survive flight duration
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    navigator.storage.persist().catch(() => {});
  }

  const plan = planFlightTileCache(flight.origin, flight.destination, {
    arrivalIso: flight.arrivalIso,
  });

  const cache = await caches.open(cacheNameForFlight(flight.id));
  const total = plan.urls.length;
  const tileTimeoutMs = Number(options.tileTimeoutMs) || 8000;
  let completed = 0;
  let failed = 0;
  let quotaExceeded = false;
  const concurrency = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < total && !quotaExceeded) {
      const idx = cursor;
      cursor += 1;
      const url = plan.urls[idx];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), tileTimeoutMs);
      try {
        const existing = await cache.match(url);
        if (!existing) {
          const res = await fetch(url, { mode: 'cors', signal: controller.signal });
          if (res.ok) {
            await cache.put(url, res);
          } else {
            failed += 1;
          }
        }
      } catch (err) {
        failed += 1;
        if (err?.name === 'QuotaExceededError') {
          quotaExceeded = true;
        }
      } finally {
        clearTimeout(timer);
        completed += 1;
        if (onProgress) {
          onProgress({
            completed,
            total,
            failed,
            pct: Math.round((completed / Math.max(1, total)) * 100),
          });
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));

  const cachedTiles = Math.max(0, completed - failed);
  const effectiveFailed = total - cachedTiles;
  const isComplete = !quotaExceeded && cachedTiles > 0 && effectiveFailed / Math.max(1, total) <= 0.1;

  return {
    flightId: flight.id,
    cacheName: cacheNameForFlight(flight.id),
    cachedTiles,
    totalTiles: total,
    failedTiles: effectiveFailed,
    quotaExceeded,
    completed: isComplete,
    summary: plan.summary,
    cachedAt: new Date().toISOString(),
    expiresAt: plan.expiresAt,
  };
}

export async function deleteFlightMapPack(flightId) {
  if (typeof caches === 'undefined') return false;
  return caches.delete(cacheNameForFlight(flightId));
}

export async function pruneExpiredFlightCaches(cachedPacks = {}, nowMs = Date.now()) {
  const updated = { ...cachedPacks };
  let removedCount = 0;

  for (const [flightId, meta] of Object.entries(updated)) {
    const expMs = meta?.expiresAt ? Date.parse(meta.expiresAt) : NaN;
    if (Number.isFinite(expMs) && nowMs > expMs) {
      await deleteFlightMapPack(flightId).catch(() => {});
      delete updated[flightId];
      removedCount += 1;
    }
  }

  return { updatedPacks: updated, removedCount };
}

export async function clearAllFlightCaches() {
  if (typeof caches === 'undefined') return 0;
  const keys = await caches.keys();
  const targets = keys.filter(
    (k) => k.startsWith(CACHE_PREFIX) || k.startsWith('skyline-tiles-runtime-')
  );
  await Promise.all(targets.map((k) => caches.delete(k)));
  return targets.length;
}
