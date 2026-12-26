import { angularDiffDeg, haversineNm, initialBearingDeg, toRadians } from './geoMath.js';
import { parseFlightCode } from './flightCodeParser.js';
import { AIRLINE_BY_IATA, AIRLINE_BY_ICAO } from '../data/airlines.js';
import { AIRPORTS, PEER_ONLY_AIRPORTS } from '../data/airports.js';
import { getCorridorRunways } from '../data/runways.js';
import { AIRCRAFT_SPECS } from './routeBriefing.js';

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
  /^(N[1-9][0-9]{0,4}[A-Z]{0,2}|C-?[FG][A-Z]{3}|G-?[A-Z]{4}|JA[0-9]{3,4}[A-Z]?|VH-?[A-Z]{3}|D-?[A-Z]{4}|F-?[A-Z]{4}|EI-?[A-Z]{3})$/;

const COMMERCIAL_CATEGORIES = new Set(['A3', 'A4', 'A5']);
const NON_COMMERCIAL_CATEGORIES = new Set(['A1', 'A7', 'B1', 'B2', 'B3', 'B4', 'B6', 'B7', 'C1', 'C2', 'C3']);
const ICAO_COMMERCIAL_CALLSIGN_REGEX = /^[A-Z]{3}(?:[0-9]{1,4}[A-Z]?|[0-9]{1,3}[A-Z]{2})$/;
const EXTRA_COMMERCIAL_AIRLINER_TYPES = new Set([
  'A318', 'A338', 'A342', 'A343', 'A346', 'A306',
  'B37M', 'B3XM', 'B712', 'B733', 'B734', 'B735', 'B736', 'B762', 'B773',
  'E290', 'E295', 'AT45', 'AT46', 'AT75', 'DH8A', 'DH8B', 'DH8C', 'C919',
]);

function isCommercialAirlinerType(rawType) {
  const code = String(rawType || '').trim().toUpperCase();
  if (!code) return false;
  return Object.hasOwn(AIRCRAFT_SPECS, code) || EXTRA_COMMERCIAL_AIRLINER_TYPES.has(code);
}
const GROUND_VEHICLE_CATEGORIES = new Set(['C1', 'C2', 'C3']);
const TAXIING_MIN_SPEED_KT = 3;
const MAX_AIRFIELD_SURFACE_NM = 3.8;
const PEER_AIRPORT_SEARCH_NM = 45;
const PEER_TERMINAL_CAPTURE_NM = 5.0;
const PEER_CORRIDOR_MAX_NM = 12.0;
const PEER_CORRIDOR_MAX_CROSS_NM = 1.5;
const PEER_CORRIDOR_MAX_HDG_DIFF_DEG = 25;
const PEER_TAKEOFF_MAX_ALT_FT = 6500;
const PEER_APPROACH_MAX_ALT_FT = 5500;
const PEER_DISTANT_PRIMARY_MIN_NM = 12.0;
const PEER_DISTANT_MAX_NM = 13.5;
const PEER_DISTANT_RATIO = 0.65;
const PEER_DISTANT_TAKEOFF_MAX_ALT_FT = 16000;
const PEER_DISTANT_APPROACH_MAX_ALT_FT = 13000;
const PEER_MAX_CLIMB_FT_PER_NM = 1800;
const PEER_PRIMARY_PROTECT_NM = 24.0;

const ALL_PEER_CANDIDATES = Object.freeze([...AIRPORTS, ...PEER_ONLY_AIRPORTS]);

function getRunwayTrueHeading(rwy) {
  if (
    Number.isFinite(rwy?.threshLat) &&
    Number.isFinite(rwy?.threshLon) &&
    Number.isFinite(rwy?.endLat) &&
    Number.isFinite(rwy?.endLon) &&
    haversineNm(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon) > 0.01
  ) {
    return initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
  }
  return rwy?.headingDeg ?? 0;
}

/**
 * Expands runway axes bidirectionally so one-way entries (e.g. OAK 28R/28L, JFK 31L/31R,
 * EWR 29, HND 05/22) still define extended-centerline corridors for reciprocal ends.
 */
function expandBidirectionalRunways(runways) {
  if (!runways.length) return [];
  const expanded = runways.map((r) => ({
    threshLat: r.threshLat,
    threshLon: r.threshLon,
    endLat: r.endLat,
    endLon: r.endLon,
    trueHeadingDeg: getRunwayTrueHeading(r),
    lengthNm:
      Number.isFinite(r.endLat) && Number.isFinite(r.endLon)
        ? haversineNm(r.threshLat, r.threshLon, r.endLat, r.endLon)
        : 0,
  }));

  const extras = [];
  for (const r of expanded) {
    if (r.lengthNm <= 0.01) continue;
    const recipHeading = (r.trueHeadingDeg + 180) % 360;
    const hasRecip = expanded.some(
      (other) =>
        angularDiffDeg(other.trueHeadingDeg, recipHeading) <= 5 &&
        haversineNm(other.threshLat, other.threshLon, r.endLat, r.endLon) <= 0.15
    );
    if (!hasRecip) {
      extras.push({
        threshLat: r.endLat,
        threshLon: r.endLon,
        endLat: r.threshLat,
        endLon: r.threshLon,
        trueHeadingDeg: recipHeading,
        lengthNm: r.lengthNm,
      });
    }
  }
  return extras.length ? [...expanded, ...extras] : expanded;
}

function matchRunwayCorridor(ac, runways, mode, maxAlongNm = PEER_CORRIDOR_MAX_NM) {
  if (!runways.length || ac.headingDeg === null) return null;
  let best = null;
  for (const rwy of runways) {
    const hdgDiffDeg = angularDiffDeg(ac.headingDeg, rwy.trueHeadingDeg);
    if (hdgDiffDeg > PEER_CORRIDOR_MAX_HDG_DIFF_DEG) continue;

    const distNm = haversineNm(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const brg = initialBearingDeg(rwy.threshLat, rwy.threshLon, ac.lat, ac.lon);
    const relRad = toRadians(brg - rwy.trueHeadingDeg);
    const alongNm = distNm * Math.cos(relRad);
    const crossNm = Math.abs(distNm * Math.sin(relRad));
    if (crossNm > PEER_CORRIDOR_MAX_CROSS_NM) continue;

    let anchorAlongNm;
    if (mode === 'taking_off') {
      if (alongNm < -0.5 || alongNm > rwy.lengthNm + maxAlongNm) continue;
      anchorAlongNm = Math.max(0, alongNm - rwy.lengthNm);
    } else if (mode === 'approaching') {
      if (alongNm < -maxAlongNm || alongNm > 0.8) continue;
      anchorAlongNm = Math.max(0, -alongNm);
    } else {
      continue;
    }

    const score = crossNm * 2.0 + hdgDiffDeg / 10 + anchorAlongNm * 0.15;
    if (!best || score < best.score) {
      best = { score, crossNm, alongNm, hdgDiffDeg };
    }
  }
  return best;
}

/**
 * Filters distant or off-centerline peer metro departures and arrivals (e.g. LGA->ATL climbs
 * at 8,200 ft / 20.3 nm, LGA approaches at 1,800-4,000 ft, ORY arrivals at 5,000-8,500 ft)
 * while protecting extended primary-hub runway centerlines.
 */
function isDistantPeerTraffic(ac, distanceNm, mode, peerAirports, primaryProtected, airport) {
  const maxAltFt =
    mode === 'taking_off' ? PEER_DISTANT_TAKEOFF_MAX_ALT_FT : PEER_DISTANT_APPROACH_MAX_ALT_FT;
  const altAglFt = getAltitudeAglFt(ac.altFt, airport);
  if (
    (altAglFt ?? 99999) > maxAltFt ||
    distanceNm < PEER_DISTANT_PRIMARY_MIN_NM ||
    primaryProtected ||
    ac.headingDeg === null ||
    !airport
  ) {
    return false;
  }

  const brgFromPrimary = initialBearingDeg(airport.lat, airport.lon, ac.lat, ac.lon);
  const diffFromPrimary = angularDiffDeg(ac.headingDeg, brgFromPrimary);

  return peerAirports.some((peer) => {
    const peerDistNm = haversineNm(peer.lat, peer.lon, ac.lat, ac.lon);
    // Reject physically impossible peer climbs (e.g. an 8,200 ft LGA departure passing 2.8 nm above TEB)
    const peerAltAglFt = getAltitudeAglFt(ac.altFt, peer) ?? 0;
    if (mode === 'taking_off' && peerDistNm < peerAltAglFt / PEER_MAX_CLIMB_FT_PER_NM) {
      return false;
    }
    if (matchRunwayCorridor(ac, peer.runways, mode)) return true;

    if (peerDistNm > PEER_DISTANT_MAX_NM || peerDistNm >= distanceNm * PEER_DISTANT_RATIO) {
      return false;
    }

    if (mode === 'taking_off') {
      const brgFromPeer = initialBearingDeg(peer.lat, peer.lon, ac.lat, ac.lon);
      const diffFromPeer = angularDiffDeg(ac.headingDeg, brgFromPeer);
      // Compare radial alignment against the peer vs primary hub so westbound/SW peer climbs
      // (e.g. LGA->ATL) are filtered without discarding primary-hub climbs flying past a peer.
      return diffFromPeer <= 75 && diffFromPeer < diffFromPrimary;
    }
    const brgToPeer = initialBearingDeg(ac.lat, ac.lon, peer.lat, peer.lon);
    return angularDiffDeg(ac.headingDeg, brgToPeer) <= 65;
  });
}

function isPeerAirportTraffic(ac, distanceNm, mode, peerAirports, primaryRunways, airport) {
  if (!peerAirports.length) return false;

  if (mode === 'surface') {
    return peerAirports.some((peer) => {
      const peerDistNm = haversineNm(peer.lat, peer.lon, ac.lat, ac.lon);
      return peerDistNm <= PEER_TERMINAL_CAPTURE_NM && peerDistNm < distanceNm * 0.7;
    });
  }

  const primaryMatch = matchRunwayCorridor(ac, primaryRunways, mode);
  const maxAltFt = mode === 'taking_off' ? PEER_TAKEOFF_MAX_ALT_FT : PEER_APPROACH_MAX_ALT_FT;
  const altAglFt = getAltitudeAglFt(ac.altFt, airport);
  if ((altAglFt ?? 99999) <= maxAltFt) {
    for (const peer of peerAirports) {
      const peerDistNm = haversineNm(peer.lat, peer.lon, ac.lat, ac.lon);
      const peerMatch = matchRunwayCorridor(ac, peer.runways, mode);

      if (peerMatch && (!primaryMatch || peerMatch.score < primaryMatch.score)) {
        return true;
      }

      if (peerDistNm > PEER_TERMINAL_CAPTURE_NM || peerDistNm >= distanceNm * 0.7) continue;
      if (primaryMatch && (!peerMatch || primaryMatch.score <= peerMatch.score)) continue;

      const brgFromPeer = initialBearingDeg(peer.lat, peer.lon, ac.lat, ac.lon);
      const brgToPeer = (brgFromPeer + 180) % 360;
      if (mode === 'taking_off') {
        const headingAwayFromPeer =
          ac.headingDeg === null || angularDiffDeg(ac.headingDeg, brgFromPeer) <= 75;
        if (headingAwayFromPeer) return true;
      } else if (mode === 'approaching') {
        const headingTowardPeer =
          ac.headingDeg === null || angularDiffDeg(ac.headingDeg, brgToPeer) <= 65;
        if (headingTowardPeer) return true;
      }
    }
  }

  const primaryProtected = Boolean(
    primaryMatch || matchRunwayCorridor(ac, primaryRunways, mode, PEER_PRIMARY_PROTECT_NM)
  );
  return isDistantPeerTraffic(ac, distanceNm, mode, peerAirports, primaryProtected, airport);
}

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
  // or Eurocontrol 1-3 digit + 1-2 letter alphanumeric ATC callsign.
  // Also preserve A0 (unspecified) / null-category OpenSky tracks when aircraft type is a known airliner.
  if (!ICAO_COMMERCIAL_CALLSIGN_REGEX.test(cs)) return false;

  if (COMMERCIAL_CATEGORIES.has(category)) {
    return true;
  }

  if ((!category || category === 'A0') && isCommercialAirlinerType(raw.t || raw.aircraftType)) {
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
 * Converts a barometric/geometric MSL altitude (ft) to height above airport elevation (AGL).
 * Accepts either an airport object (`{ elevationFt }`) or a numeric elevation in feet.
 */
export function getAltitudeAglFt(altFt, airport = null) {
  const n = toFiniteNum(altFt);
  if (n === null) return null;
  const rawElev = typeof airport === 'number' ? airport : airport?.elevationFt;
  const elev = toFiniteNum(rawElev);
  return Math.max(0, n - (elev !== null ? elev : 0));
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
  const primaryRunways = expandBidirectionalRunways(getCorridorRunways(airportIata));
  const peerAirports = ALL_PEER_CANDIDATES.filter(
    (peer) =>
      peer.iata !== airportIata &&
      haversineNm(airport.lat, airport.lon, peer.lat, peer.lon) <= PEER_AIRPORT_SEARCH_NM
  ).map((peer) => ({
    ...peer,
    runways: expandBidirectionalRunways(getCorridorRunways(peer.iata)),
  }));

  const belongsToPeerAirport = (ac, distanceNm, mode) =>
    isPeerAirportTraffic(ac, distanceNm, mode, peerAirports, primaryRunways, airport);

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

    const altAglFt = getAltitudeAglFt(ac.altFt, airport);
    const isSurfaceAltitude =
      ac.onGround || (altAglFt !== null && altAglFt <= 150 && (ac.groundSpeedKt ?? 0) < 75);
    const isHighSpeedSurfaceRoll =
      !ac.onGround &&
      altAglFt !== null &&
      altAglFt <= 150 &&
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
      // Known arrival rolling out past 75 kt with altitude still <= 150 ft AGL stays in ground/TAXI IN
      phase = 'ground';
      isArrivingTaxi = true;
    } else if (
      distanceNm <= 22 &&
      altAglFt !== null &&
      altAglFt <= 16000 &&
      !isOtherAirportDeparture &&
      (ac.verticalRateFpm >= 250 ||
        (isHighSpeedSurfaceRoll && !isKnownArrivalByRoute && ac.verticalRateFpm >= 0) ||
        (altAglFt <= 3500 && (ac.groundSpeedKt ?? 0) >= 95 && headingAway && ac.verticalRateFpm >= 0))
    ) {
      // Prevent peer-airport climbs aimed toward the primary hub (e.g. SJC 30L -> SFO) from falling through into approaching.
      phase = belongsToPeerAirport(ac, distanceNm, 'taking_off') ? 'overflight' : 'taking_off';
    } else if (
      distanceNm <= 24 &&
      altAglFt !== null &&
      altAglFt <= 13000 &&
      !isOtherAirportArrival &&
      !belongsToPeerAirport(ac, distanceNm, 'approaching') &&
      (ac.verticalRateFpm <= -250 || (altAglFt <= 4000 && headingToward))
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
