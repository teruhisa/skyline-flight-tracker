import { greatCirclePath, haversineKm, initialBearingDeg } from './geoMath.js';

const FRESH_UNITED_MS = 15 * 60 * 1000;
const FRESH_LIVE_MS = 5 * 60 * 1000;
const KM_PER_NM = 1.852;

function isFresh(isoString, nowMs, maxAgeMs) {
  if (!isoString) return false;
  const ts = Date.parse(isoString);
  return Number.isFinite(ts) && nowMs - ts <= maxAgeMs;
}

/**
 * Resolves live flight position and progress using a strict reliability priority chain:
 * 1. United Free Inflight Wi-Fi Telemetry (no paid internet)
 * 2. Live ADS-B Radar Fix
 * 3. iPhone Airplane-Mode GPS
 * 4. Great-Circle Schedule Dead-Reckoning Fallback
 */
function hasCoords(a) {
  return Boolean(a && Number.isFinite(a.lat) && Number.isFinite(a.lon));
}

export function resolveFlightPosition(flight, telemetry = {}, nowMs = Date.now()) {
  const origin = hasCoords(flight?.origin) ? flight.origin : null;
  const dest = hasCoords(flight?.destination) ? flight.destination : null;
  const totalKm = origin && dest ? haversineKm(origin.lat, origin.lon, dest.lat, dest.lon) : 0;

  // 1. United Inflight Telemetry (reject fixes whose declared route conflicts with this flight's route)
  const united = telemetry.united;
  const hasUnitedRouteMismatch = Boolean(
    united &&
      origin?.iata &&
      dest?.iata &&
      united.originIata &&
      united.destIata &&
      (String(united.originIata).toUpperCase() !== String(origin.iata).toUpperCase() ||
        String(united.destIata).toUpperCase() !== String(dest.iata).toUpperCase())
  );
  if (united && !hasUnitedRouteMismatch && isFresh(united.capturedAt, nowMs, FRESH_UNITED_MS)) {
    let lat = Number.isFinite(united.lat) ? united.lat : null;
    let lon = Number.isFinite(united.lon) ? united.lon : null;
    let progress = null;

    if (lat !== null && lon !== null && origin && dest && totalKm > 0) {
      const remKm = haversineKm(lat, lon, dest.lat, dest.lon);
      progress = Math.max(0, Math.min(1, 1 - remKm / totalKm));
    } else if (Number.isFinite(united.distanceRemainingNm) && totalKm > 0 && origin && dest) {
      progress = Math.max(0, Math.min(1, 1 - (united.distanceRemainingNm * KM_PER_NM) / totalKm));
      const pts = greatCirclePath(origin, dest, 100);
      const idx = Math.min(pts.length - 1, Math.round(progress * (pts.length - 1)));
      lat = pts[idx].lat;
      lon = pts[idx].lon;
    }

    if (lat !== null && lon !== null) {
      return {
        source: 'UNITED_WIFI',
        sourceLabel: 'United Free Wi-Fi',
        lat,
        lon,
        altFt: united.altFt,
        groundSpeedKt: united.groundSpeedKt,
        headingDeg:
          united.headingDeg ??
          (dest ? Math.round(initialBearingDeg(lat, lon, dest.lat, dest.lon)) : null),
        progressPct: progress !== null ? Math.round(progress * 100) : null,
        remainingKm:
          dest ? Math.round(haversineKm(lat, lon, dest.lat, dest.lon)) : null,
        timeRemainingMin: united.timeRemainingMin ?? null,
        updatedAt: united.capturedAt,
      };
    }
  }

  // 2. Live ADS-B Radar Fix
  const adsb = telemetry.adsb;
  if (adsb && Number.isFinite(adsb.lat) && Number.isFinite(adsb.lon) && isFresh(adsb.updatedAt, nowMs, FRESH_LIVE_MS)) {
    const remKm = dest ? haversineKm(adsb.lat, adsb.lon, dest.lat, dest.lon) : null;
    const progress =
      remKm !== null && totalKm > 0 ? Math.max(0, Math.min(1, 1 - remKm / totalKm)) : null;
    return {
      source: 'LIVE_ADSB',
      sourceLabel: 'Live ADS-B Radar',
      lat: adsb.lat,
      lon: adsb.lon,
      altFt: adsb.altFt ?? null,
      groundSpeedKt: adsb.groundSpeedKt ?? null,
      headingDeg: adsb.headingDeg ?? null,
      progressPct: progress !== null ? Math.round(progress * 100) : null,
      remainingKm: remKm !== null ? Math.round(remKm) : null,
      timeRemainingMin:
        remKm !== null && adsb.groundSpeedKt > 100
          ? Math.round((remKm / (adsb.groundSpeedKt * KM_PER_NM)) * 60)
          : null,
      updatedAt: adsb.updatedAt,
    };
  }

  // 3. iPhone Airplane-Mode GPS
  const gps = telemetry.gps;
  if (gps && Number.isFinite(gps.lat) && Number.isFinite(gps.lon) && isFresh(gps.updatedAt, nowMs, FRESH_LIVE_MS)) {
    const remKm = dest ? haversineKm(gps.lat, gps.lon, dest.lat, dest.lon) : null;
    const progress =
      remKm !== null && totalKm > 0 ? Math.max(0, Math.min(1, 1 - remKm / totalKm)) : null;
    return {
      source: 'IPHONE_GPS',
      sourceLabel: 'iPhone GPS (Offline)',
      lat: gps.lat,
      lon: gps.lon,
      altFt: gps.altFt ?? null,
      groundSpeedKt: gps.groundSpeedKt ?? null,
      headingDeg:
        gps.headingDeg ??
        (dest ? Math.round(initialBearingDeg(gps.lat, gps.lon, dest.lat, dest.lon)) : null),
      progressPct: progress !== null ? Math.round(progress * 100) : null,
      remainingKm: remKm !== null ? Math.round(remKm) : null,
      timeRemainingMin:
        remKm !== null && gps.groundSpeedKt > 100
          ? Math.round((remKm / (gps.groundSpeedKt * KM_PER_NM)) * 60)
          : null,
      updatedAt: gps.updatedAt,
    };
  }

  // 4. Dead-Reckoning Schedule Estimator
  if (origin && dest) {
    const depMs = flight.departureIso ? Date.parse(flight.departureIso) : NaN;
    const arrMs = flight.arrivalIso ? Date.parse(flight.arrivalIso) : NaN;
    if (Number.isFinite(depMs) && Number.isFinite(arrMs) && arrMs > depMs) {
      const rawFrac = (nowMs - depMs) / (arrMs - depMs);
      const frac = Math.max(0, Math.min(1, rawFrac));
      const pts = greatCirclePath(origin, dest, 100);
      const idx = Math.min(pts.length - 1, Math.round(frac * (pts.length - 1)));
      const pt = pts[idx];
      const remKm = Math.round(totalKm * (1 - frac));
      const remMin = Math.max(0, Math.round((arrMs - nowMs) / 60000));
      return {
        source: 'ESTIMATED',
        sourceLabel: rawFrac < 0 ? 'Scheduled' : rawFrac >= 1 ? 'Arrived (Est.)' : 'Estimated Path',
        lat: pt.lat,
        lon: pt.lon,
        altFt: rawFrac > 0.05 && rawFrac < 0.95 ? 36000 : 0,
        groundSpeedKt: rawFrac > 0 && rawFrac < 1 ? 460 : 0,
        headingDeg: Math.round(initialBearingDeg(pt.lat, pt.lon, dest.lat, dest.lon)),
        progressPct: Math.round(frac * 100),
        remainingKm: remKm,
        timeRemainingMin: remMin,
        updatedAt: new Date(nowMs).toISOString(),
      };
    }
  }

  return null;
}
