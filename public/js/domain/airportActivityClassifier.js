import { angularDiffDeg, haversineNm, initialBearingDeg } from './geoMath.js';
import { parseFlightCode } from './flightCodeParser.js';
import { AIRLINE_BY_IATA, AIRLINE_BY_ICAO } from '../data/airlines.js';
import { AIRPORTS } from '../data/airports.js';

const NON_COMMERCIAL_PREFIXES = new Set([
  'EJA', // NetJets
  'EJM', // Executive Jet Management
  'LXJ', // Flexjet
  'VJA', // VistaJet
  'WUP', // Wheels Up
  'XSR', // AirShare
  'DPJ', // Delta Private Jets
  'TWY', // Solairus
  'JTL', // Jet Linx
  'GPD', // Tradewind / private
  'RCH', // US Air Force Air Mobility Command
  'CNV', // US Navy
  'PAT', // US Army Priority Air Transport
  'SAM', // Special Air Mission
  'LIFE',
  'MED',
  'POL',
  'CG',
]);

const REGISTRATION_CALLSIGN_REGEX =
  /^(N[1-9][0-9]{0,4}[A-Z]{0,2}|C-?[FG][A-Z]{3}|G-?[A-Z]{4}|JA[0-9]{3,4}[A-Z]?|VH-?[A-Z]{3}|D-?[A-Z]{4}|F-?[A-Z]{4})$/;

const COMMERCIAL_CATEGORIES = new Set(['A3', 'A4', 'A5']);
const NON_COMMERCIAL_CATEGORIES = new Set(['A1', 'A7', 'B1', 'B2', 'B3', 'B4', 'B6', 'B7', 'C1', 'C2', 'C3']);
const GROUND_VEHICLE_CATEGORIES = new Set(['C1', 'C2', 'C3']);
const TAXIING_MIN_SPEED_KT = 3;
const MAX_AIRFIELD_SURFACE_NM = 3.8;
const PEER_AIRPORT_SEARCH_NM = 45;
const PEER_TERMINAL_CAPTURE_NM = 5.0;

/**
 * Classifies whether an ADS-B aircraft is a scheduled commercial airline flight
 * vs general aviation, private/fractional jet, helicopter, or military/government.
 */
export function isCommercialAircraft(rawCallsign, parsed, raw = {}) {
  const cs = (rawCallsign || '').trim().toUpperCase();
  if (!cs) return false;

  const reg = String(raw.r || '').trim().toUpperCase().replace(/-/g, '');
  if (reg && cs.replace(/-/g, '') === reg) return false;
  if (REGISTRATION_CALLSIGN_REGEX.test(cs)) return false;

  const prefix3 = cs.slice(0, 3);
  if (NON_COMMERCIAL_PREFIXES.has(prefix3) || NON_COMMERCIAL_PREFIXES.has(cs.slice(0, 4))) {
    return false;
  }

  // Known commercial airline in IATA/ICAO lookup table
  if (
    parsed &&
    ((parsed.airlineIcao && AIRLINE_BY_ICAO.has(parsed.airlineIcao)) ||
      (parsed.airlineIata && AIRLINE_BY_IATA.has(parsed.airlineIata)))
  ) {
    return true;
  }

  const category = String(raw.category || '').trim().toUpperCase();
  if (NON_COMMERCIAL_CATEGORIES.has(category)) return false;

  // Large/Heavy airliner category with standard 3-letter ICAO + 1-4 digit flight number
  if (COMMERCIAL_CATEGORIES.has(category) && /^[A-Z]{3}[0-9]{1,4}[A-Z]?$/.test(cs)) {
    return true;
  }

  return false;
}

function toFiniteNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Clamps barometric/geometric altitude to >= 0 ft MSL so sea-level QNH offsets
 * (e.g. -150 ft on SFO short final) never surface as negative altitudes.
 */
export function clampAltitudeFt(altFt) {
  const n = toFiniteNum(altFt);
  return n !== null ? Math.max(0, Math.round(n)) : null;
}

/**
 * Single-responsibility ADS-B aircraft normalizer and airport activity classifier.
 * Identifies aircraft taking off / climbing, taxiing on ground, approaching, or overflying.
 */
export function normalizeAdsbAircraft(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const lat = toFiniteNum(raw.lat);
  const lon = toFiniteNum(raw.lon);
  if (lat === null || lon === null) return null;

  const rawCallsign = typeof raw.flight === 'string' ? raw.flight.trim().toUpperCase() : '';
  const parsed = rawCallsign ? parseFlightCode(rawCallsign) : null;
  const onGround = raw.alt_baro === 'ground' || raw.alt_geom === 'ground';
  const rawBaro = toFiniteNum(raw.alt_baro);
  const rawGeom = toFiniteNum(raw.alt_geom);
  const altFt = onGround
    ? 0
    : rawBaro !== null
      ? clampAltitudeFt(rawBaro)
      : rawGeom !== null
        ? clampAltitudeFt(rawGeom)
        : null;

  const baroRate = toFiniteNum(raw.baro_rate);
  const geomRate = toFiniteNum(raw.geom_rate);
  const verticalRateFpm =
    baroRate !== null ? Math.round(baroRate) : geomRate !== null ? Math.round(geomRate) : 0;

  const gsVal = toFiniteNum(raw.gs);
  const trackVal = toFiniteNum(raw.track ?? raw.true_heading ?? raw.mag_heading);
  const seenVal = toFiniteNum(raw.seen);
  const groundSpeedKt = gsVal !== null ? Math.round(gsVal) : null;
  const headingDeg = trackVal !== null ? Math.round(((trackVal % 360) + 360) % 360) : null;
  const hex = String(raw.hex ?? '').toLowerCase();
  const rawType = String(raw.type || '').trim().toLowerCase();
  const aircraftCategory = raw.category ? String(raw.category).trim().toUpperCase() : null;
  const isGroundVehicle = Boolean(aircraftCategory && GROUND_VEHICLE_CATEGORIES.has(aircraftCategory));
  const isNonAircraftTrack = Boolean(
    hex.startsWith('~') ||
      rawCallsign.startsWith('~') ||
      rawType === 'tisb_trackfile' ||
      rawType === 'tisb_other' ||
      (!rawCallsign && !raw.r && rawType.startsWith('tisb'))
  );
  const depIata = raw.depIata || raw.dep_iata ? String(raw.depIata || raw.dep_iata).trim().toUpperCase() : null;
  const arrIata = raw.arrIata || raw.arr_iata ? String(raw.arrIata || raw.arr_iata).trim().toUpperCase() : null;

  return {
    hex,
    callsign: rawCallsign || String(raw.r ?? raw.hex ?? 'UNKNOWN').trim().toUpperCase(),
    iataCode: parsed?.iataCode ?? null,
    icaoCode: parsed?.icaoCode ?? (rawCallsign || null),
    airlineName: parsed?.airlineName ?? (raw.ownOp || null),
    isUnited: Boolean(parsed?.isUnited),
    isCommercial: isCommercialAircraft(rawCallsign, parsed, raw),
    isGroundVehicle,
    isNonAircraftTrack,
    aircraftCategory,
    registration: raw.r || null,
    aircraftType: raw.t || null,
    aircraftDesc: raw.desc || null,
    depIata,
    arrIata,
    lat,
    lon,
    onGround,
    altFt,
    verticalRateFpm,
    groundSpeedKt,
    headingDeg,
    squawk: raw.squawk || null,
    seenSec: seenVal !== null ? seenVal : 0,
  };
}

export function classifyAirportAircraft(aircraftList, airport) {
  const buckets = {
    takingOff: [],
    taxiing: [],
    ground: [],
    approaching: [],
    overflight: [],
  };

  if (!airport || !Array.isArray(aircraftList)) {
    return {
      airport,
      counts: { takingOff: 0, taxiing: 0, ground: 0, approaching: 0, overflight: 0, active: 0, total: 0 },
      ...buckets,
    };
  }

  const airportIata = airport?.iata ? String(airport.iata).trim().toUpperCase() : null;
  const peerAirports = AIRPORTS.filter(
    (peer) =>
      peer.iata !== airportIata &&
      haversineNm(airport.lat, airport.lon, peer.lat, peer.lon) <= PEER_AIRPORT_SEARCH_NM
  );

  const belongsToPeerAirport = (ac, distanceNm, mode) => {
    for (const peer of peerAirports) {
      const peerDistNm = haversineNm(peer.lat, peer.lon, ac.lat, ac.lon);
      if (peerDistNm > PEER_TERMINAL_CAPTURE_NM || peerDistNm >= distanceNm * 0.7) continue;
      if (mode === 'surface') return true;
      const brgFromPeer = initialBearingDeg(peer.lat, peer.lon, ac.lat, ac.lon);
      const brgToPeer = (brgFromPeer + 180) % 360;
      if (mode === 'taking_off') {
        const headingAwayFromPeer =
          ac.headingDeg === null || angularDiffDeg(ac.headingDeg, brgFromPeer) <= 75;
        if (headingAwayFromPeer && (ac.altFt ?? 99999) <= 6500) return true;
      } else if (mode === 'approaching') {
        const headingTowardPeer =
          ac.headingDeg === null || angularDiffDeg(ac.headingDeg, brgToPeer) <= 65;
        if (headingTowardPeer && (ac.altFt ?? 99999) <= 5500) return true;
      }
    }
    return false;
  };

  for (const raw of aircraftList) {
    const ac = raw?.hex && 'onGround' in raw ? raw : normalizeAdsbAircraft(raw);
    if (!ac) continue;

    const distanceNm = Math.round(haversineNm(airport.lat, airport.lon, ac.lat, ac.lon) * 10) / 10;
    const bearingFromAirport = initialBearingDeg(airport.lat, airport.lon, ac.lat, ac.lon);
    const bearingToAirport = (bearingFromAirport + 180) % 360;
    const headingAway =
      ac.headingDeg !== null ? angularDiffDeg(ac.headingDeg, bearingFromAirport) <= 75 : false;
    const headingToward =
      ac.headingDeg !== null ? angularDiffDeg(ac.headingDeg, bearingToAirport) <= 65 : false;

    let phase = 'overflight';

    const isKnownArrivalByRoute = Boolean(
      airportIata &&
        ac.arrIata &&
        String(ac.arrIata).toUpperCase() === airportIata &&
        String(ac.depIata || '').toUpperCase() !== airportIata
    );
    const isOtherAirportDeparture = Boolean(
      airportIata && ac.depIata && String(ac.depIata).toUpperCase() !== airportIata
    );
    const isOtherAirportArrival = Boolean(
      airportIata && ac.arrIata && String(ac.arrIata).toUpperCase() !== airportIata
    );
    let isArrivingTaxi = false;

    const isSurfaceAltitude =
      ac.onGround || (ac.altFt !== null && ac.altFt <= 150 && (ac.groundSpeedKt ?? 0) < 75);
    const isHighSpeedSurfaceRoll =
      !ac.onGround &&
      ac.altFt !== null &&
      ac.altFt <= 150 &&
      (ac.groundSpeedKt ?? 0) >= 75 &&
      distanceNm <= MAX_AIRFIELD_SURFACE_NM &&
      !ac.isNonAircraftTrack &&
      !ac.isGroundVehicle &&
      !belongsToPeerAirport(ac, distanceNm, 'surface');

    if (isSurfaceAltitude) {
      // Ignore ground/taxiing traffic at neighboring metro airports (e.g. OAK/SJC when viewing SFO)
      // and ignore non-aircraft TIS-B synthetic tracks (e.g. "~A7D831") on the airfield surface.
      if (
        ac.isNonAircraftTrack ||
        distanceNm > MAX_AIRFIELD_SURFACE_NM ||
        belongsToPeerAirport(ac, distanceNm, 'surface')
      ) {
        continue;
      }
      if (isKnownArrivalByRoute) {
        // Arriving flight rolling out or taxiing to gate must NEVER enter the Departure Queue
        phase = 'ground';
        isArrivingTaxi = (ac.groundSpeedKt ?? 0) >= TAXIING_MIN_SPEED_KT;
      } else if (!ac.isGroundVehicle && (ac.groundSpeedKt ?? 0) >= TAXIING_MIN_SPEED_KT) {
        phase = 'taxiing';
      } else {
        phase = 'ground';
      }
    } else if (
      isHighSpeedSurfaceRoll &&
      isKnownArrivalByRoute &&
      ac.verticalRateFpm >= 0 &&
      ac.verticalRateFpm < 250
    ) {
      // Known arrival rolling out past 75 kt with barometric alt still <= 150 ft stays in ground/TAXI IN
      phase = 'ground';
      isArrivingTaxi = true;
    } else if (
      distanceNm <= 22 &&
      ac.altFt !== null &&
      ac.altFt <= 16000 &&
      !isOtherAirportDeparture &&
      !belongsToPeerAirport(ac, distanceNm, 'taking_off') &&
      (ac.verticalRateFpm >= 250 ||
        (isHighSpeedSurfaceRoll && !isKnownArrivalByRoute && ac.verticalRateFpm >= 0) ||
        (ac.altFt <= 3500 && (ac.groundSpeedKt ?? 0) >= 95 && headingAway && ac.verticalRateFpm >= 0))
    ) {
      phase = 'taking_off';
    } else if (
      distanceNm <= 24 &&
      ac.altFt !== null &&
      ac.altFt <= 13000 &&
      !isOtherAirportArrival &&
      !belongsToPeerAirport(ac, distanceNm, 'approaching') &&
      (ac.verticalRateFpm <= -250 || (ac.altFt <= 4000 && headingToward))
    ) {
      phase = 'approaching';
    }

    const enriched = {
      ...ac,
      phase,
      isArrivingTaxi,
      distanceNm,
      bearingFromAirport: Math.round(bearingFromAirport),
    };

    if (phase === 'taking_off') buckets.takingOff.push(enriched);
    else if (phase === 'taxiing') buckets.taxiing.push(enriched);
    else if (phase === 'ground') buckets.ground.push(enriched);
    else if (phase === 'approaching') buckets.approaching.push(enriched);
    else buckets.overflight.push(enriched);
  }

  buckets.takingOff.sort((a, b) => (a.altFt ?? 99999) - (b.altFt ?? 99999) || a.distanceNm - b.distanceNm);
  buckets.taxiing.sort((a, b) => (b.groundSpeedKt ?? 0) - (a.groundSpeedKt ?? 0) || a.distanceNm - b.distanceNm);
  buckets.ground.sort((a, b) => a.distanceNm - b.distanceNm);
  buckets.approaching.sort((a, b) => a.distanceNm - b.distanceNm);
  buckets.overflight.sort((a, b) => a.distanceNm - b.distanceNm);

  const active = buckets.takingOff.length + buckets.taxiing.length + buckets.approaching.length;
  const counts = {
    takingOff: buckets.takingOff.length,
    taxiing: buckets.taxiing.length,
    ground: buckets.ground.length,
    approaching: buckets.approaching.length,
    overflight: buckets.overflight.length,
    active,
    total: active + buckets.ground.length + buckets.overflight.length,
  };

  return { airport, counts, ...buckets };
}

/**
 * Selects the default active aircraft to highlight on the runway map when an airport loads:
 * prefers Taking Off, then Approaching, then Taxiing (ignoring idle parked aircraft).
 */
export function selectDefaultActiveAircraft(activity) {
  if (!activity) return null;
  return (
    activity.takingOff?.[0] ||
    activity.approaching?.[0] ||
    activity.taxiing?.[0] ||
    null
  );
}

/**
 * Filters classified airport activity (e.g., commercial-only toggle) and recomputes counts.
 */
export function filterAirportActivity(activity, { commercialOnly = false } = {}) {
  if (!activity || !commercialOnly) return activity;
  const keep = (ac) => Boolean(ac?.isCommercial);
  const takingOff = (activity.takingOff || []).filter(keep);
  const taxiing = (activity.taxiing || []).filter(keep);
  const ground = (activity.ground || []).filter(keep);
  const approaching = (activity.approaching || []).filter(keep);
  const overflight = (activity.overflight || []).filter(keep);
  const active = takingOff.length + taxiing.length + approaching.length;

  return {
    ...activity,
    takingOff,
    taxiing,
    ground,
    approaching,
    overflight,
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
}
