import test from 'node:test';
import assert from 'node:assert/strict';

import { AIRPORTS, PEER_ONLY_AIRPORTS } from '../public/js/data/airports.js';
import { AIRLINES } from '../public/js/data/airlines.js';
import { ATC_FREQUENCIES_BY_IATA, getAirportAtcProfile } from '../public/js/data/atcFrequencies.js';
import { AIRPORT_RUNWAYS, PEER_CORRIDOR_RUNWAYS, getCorridorRunways } from '../public/js/data/runways.js';
import {
  buildAtcRadioViewModel,
  computeFrequencyDrumSteps,
  isUsDatisAirport,
  parseDatisSummary,
  recommendChannelForPhase,
  resolveByoStreamForAirport,
  toIosSafariExternalUrl,
  validateByoStreamUrl,
} from '../public/js/domain/atcRadio.js';
import {
  angularDiffDeg,
  greatCirclePath,
  haversineKm,
  initialBearingDeg,
  latLonToTile,
  toDegrees,
  toRadians,
  unwrapPathForLeaflet,
} from '../public/js/domain/geoMath.js';
import {
  findAirportByCode,
  findNearestAirports,
  findPrimaryAirport,
  searchAirports,
} from '../public/js/domain/airportLocator.js';
import {
  isFlightDateWithinLiveWindow,
  normalizeFlightDate,
  parseFlightCode,
} from '../public/js/domain/flightCodeParser.js';
import {
  clampAltitudeFt,
  classifyAirportAircraft,
  filterAirportActivity,
  getAltitudeAglFt,
  isCommercialAircraft,
  normalizeAdsbAircraft,
  selectDefaultActiveAircraft,
} from '../public/js/domain/airportActivityClassifier.js';
import { planFlightTileCache } from '../public/js/domain/tileCachePlanner.js';
import { extractFlightsFromCalendarEvents } from '../public/js/domain/calendarFlightExtractor.js';
import {
  buildUnitedBookmarklet,
  decodeInflightHashPayload,
  encodeInflightHashPayload,
  parseUnitedInflightPayload,
} from '../public/js/domain/unitedInflightParser.js';
import { resolveFlightPosition } from '../public/js/domain/flightProgressEstimator.js';
import {
  buildAirportViewModel,
  buildFlightDetailViewModel,
  isRouteTabEnabled,
  resolveSelectedAirportAircraft,
} from '../public/js/domain/presenter.js';
import {
  extractFlightsFromIcs,
  extractFlightsFromPastedText,
  parseIcsToCalendarEvents,
} from '../public/js/domain/icsCalendarParser.js';
import { getPhaseBadgeMeta, renderPhaseIconSvg, resolveSurfaceStatus } from '../public/js/domain/phaseIcon.js';
import {
  AIRPORT_RUNWAY_ZOOM,
  computeFocusOffsetPx,
  createAircraftPopupHtml,
  createFlatPlaneSvg,
  getVisibleRadarAircraft,
} from '../public/js/client/mapController.js';
import {
  clusterAircraftByProximity,
  clusterRadiusForZoom,
  computeUnclusteredZoomForAircraft,
} from '../public/js/domain/aircraftClusterer.js';
import {
  buildRouteRefreshContext,
  getAirbornePollIntervalMs,
  mergeAirportActivity,
  mergeRefreshedRouteFlight,
  resolveLiveAdsbPhase,
  ROUTE_LIVE_REFRESH_MS,
  shouldRefreshRouteTelemetry,
} from '../public/js/domain/radarUpdatePolicy.js';
import { BUNDLED_AIRLINE_LOGOS, renderAirlineIconSvg } from '../public/js/domain/airlineIcon.js';
import {
  isRouteConsistentWithPosition,
  resolveAuthoritativeRoute,
} from '../public/js/domain/routeValidator.js';
import {
  assignRunwayForAircraft,
  buildRunwayQueues,
  isDepartureLineupOrRoll,
  rankDepartureTaxiing,
  resolveDepartureRunwayHighlight,
} from '../public/js/domain/runwayQueueManager.js';
import {
  filterTowerAirborneAircraft,
  hydrateKnownArrivalMap,
  isHandedOffFromTower,
  isKnownArrivalAircraft,
  mergeKnownArrivalObject,
  recordArrivingAircraft,
  serializeKnownArrivalMap,
  shouldRecordArrivingFromLookup,
} from '../public/js/domain/towerHandoffTracker.js';
import {
  buildRecessedRunwayHtml,
  computeStripDiff,
  P2B_MOTION_SPEC,
  R3_DEPARTURE_MOTION_SPEC,
} from '../public/js/client/stripMotion.js';
import {
  computeCurtainBounds,
  computeCurtainMetrics,
  M3_CURTAIN_SPEC,
  resolveCurtainSnapTarget,
} from '../public/js/client/sheetCurtain.js';
import {
  buildRouteBriefingViewModel,
  buildSimplifiedRouteViewModel,
  decodeWmoWeather,
  degreesToCompass,
  formatRouteHeaderLabel,
  formatTemperature,
  interpretArrivalWeather,
  AIRPORT_ARRIVAL_GUIDES,
  isRegionalFlight,
  lookupAircraftSpecs,
  lookupAirportArrivalGuide,
  renderAircraftSilhouetteSvg,
  renderWeatherIconSvg,
} from '../public/js/domain/routeBriefing.js';
import {
  buildDualClockViewModel,
  formatClockInTimeZone,
  resolveAirportTimeZone,
} from '../public/js/domain/airportTimezone.js';
import {
  computeDialAngles,
  renderBiCompaxChronographSvg,
} from '../public/js/domain/pilotChronograph.js';

test('data integrity: AIRPORTS, AIRLINES, and AIRPORT_RUNWAYS have unique codes and valid coordinates', () => {
  assert.ok(AIRPORTS.length >= 80, `Expected >=80 airports, got ${AIRPORTS.length}`);
  const seenIata = new Set();
  for (const ap of AIRPORTS) {
    assert.match(ap.iata, /^[A-Z]{3}$/, `Invalid IATA: ${ap.iata}`);
    assert.equal(seenIata.has(ap.iata), false, `Duplicate airport IATA: ${ap.iata}`);
    seenIata.add(ap.iata);
    assert.ok(Number.isFinite(ap.lat) && ap.lat >= -90 && ap.lat <= 90, `Bad lat for ${ap.iata}`);
    assert.ok(Number.isFinite(ap.lon) && ap.lon >= -180 && ap.lon <= 180, `Bad lon for ${ap.iata}`);
    // Every catalog airport resolves to a valid IANA timezone
    const tz = resolveAirportTimeZone(ap);
    assert.ok(typeof tz === 'string' && tz.includes('/'), `Invalid TZ for ${ap.iata}: ${tz}`);
  }

  assert.ok(AIRLINES.length >= 40);
  for (const al of AIRLINES) {
    assert.match(al.iata, /^[A-Z0-9]{2}$/, `Invalid airline IATA: ${al.iata}`);
    assert.match(al.icao, /^[A-Z]{3}$/, `Invalid airline ICAO: ${al.icao}`);
    assert.ok(al.name.length > 0);
  }

  for (const [iata, runways] of Object.entries(AIRPORT_RUNWAYS)) {
    assert.ok(seenIata.has(iata), `Runway config references unknown airport: ${iata}`);
    assert.ok(Array.isArray(runways) && runways.length > 0);
    for (const r of runways) {
      assert.ok(typeof r.id === 'string' && r.id.length > 0);
      assert.ok(Number.isFinite(r.headingDeg) && r.headingDeg >= 0 && r.headingDeg <= 360);
      assert.ok(Number.isFinite(r.threshLat) && Number.isFinite(r.threshLon));
    }
  }
});

test('geoMath: computes Haversine distance, anti-meridian west & east wrap, and antipodal stability', () => {
  const sfo = findAirportByCode('SFO');
  const hnd = findAirportByCode('HND');
  const ewr = findAirportByCode('EWR');

  const sfoToHndKm = haversineKm(sfo.lat, sfo.lon, hnd.lat, hnd.lon);
  assert.ok(sfoToHndKm > 8200 && sfoToHndKm < 8400, `Expected ~8290km, got ${sfoToHndKm}`);

  const sfoToEwrKm = haversineKm(sfo.lat, sfo.lon, ewr.lat, ewr.lon);
  assert.ok(sfoToEwrKm > 4050 && sfoToEwrKm < 4200, `Expected ~4116km, got ${sfoToEwrKm}`);

  const bearing = initialBearingDeg(sfo.lat, sfo.lon, hnd.lat, hnd.lon);
  assert.ok(bearing > 290 && bearing < 320, `Expected NW bearing from SFO to HND, got ${bearing}`);

  // Westbound SFO -> HND unwraps smoothly (< -200 deg)
  const gcWest = greatCirclePath(sfo, hnd, 60);
  assert.equal(gcWest.length, 61);
  const unwrappedWest = unwrapPathForLeaflet(gcWest);
  for (let i = 1; i < unwrappedWest.length; i += 1) {
    assert.ok(Math.abs(unwrappedWest[i].lon - unwrappedWest[i - 1].lon) < 25);
  }
  assert.ok(unwrappedWest[unwrappedWest.length - 1].lon < -200);

  // Eastbound HND -> SFO unwraps smoothly (> +200 deg)
  const unwrappedEast = unwrapPathForLeaflet(greatCirclePath(hnd, sfo, 60));
  for (let i = 1; i < unwrappedEast.length; i += 1) {
    assert.ok(Math.abs(unwrappedEast[i].lon - unwrappedEast[i - 1].lon) < 25);
  }
  assert.ok(unwrappedEast[unwrappedEast.length - 1].lon > 200);

  // Zero-distance and near-antipodal points never yield NaN
  const samePath = greatCirclePath(sfo, sfo, 8);
  assert.ok(samePath.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)));
  const antipodal = greatCirclePath({ lat: 0, lon: 0 }, { lat: 0, lon: 179.999 }, 10);
  assert.ok(antipodal.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)));
  assert.deepEqual(unwrapPathForLeaflet([]), []);
});

test('airportLocator: finds nearest primary airport from GPS, resolves ICAO/IATA, and searches', () => {
  const primary = findPrimaryAirport(37.5841, -122.3661);
  assert.equal(primary.iata, 'SFO');
  assert.ok(primary.distanceKm < 10);

  const top3 = findNearestAirports(37.5841, -122.3661, 3);
  assert.deepEqual(
    top3.map((a) => a.iata),
    ['SFO', 'OAK', 'SJC']
  );

  assert.equal(findAirportByCode('ksfo')?.iata, 'SFO');
  assert.equal(findAirportByCode('rjtt')?.iata, 'HND');
  assert.equal(findAirportByCode(''), null);

  const tokyoMatches = searchAirports('Tokyo');
  assert.ok(tokyoMatches.some((a) => a.iata === 'HND'));
  assert.ok(tokyoMatches.some((a) => a.iata === 'NRT'));
});

test('flightCodeParser: normalizes IATA/ICAO codes, supports alphanumeric carriers, and rejects garbage/digits', () => {
  const ua = parseFlightCode('ua 1947');
  assert.equal(ua.iataCode, 'UA1947');
  assert.equal(ua.icaoCode, 'UAL1947');
  assert.equal(ua.airlineName, 'United Airlines');
  assert.equal(ua.isUnited, true);

  const jl = parseFlightCode('JL01');
  assert.equal(jl.iataCode, 'JL1');
  assert.equal(jl.icaoCode, 'JAL1');
  assert.equal(jl.airlineName, 'Japan Airlines');
  assert.equal(jl.isUnited, false);
  assert.ok(jl.callsignCandidates.includes('JAL1'));
  assert.ok(jl.callsignCandidates.includes('JAL01'));
  assert.ok(jl.callsignCandidates.includes('JAL001'));

  const jalIcao = parseFlightCode('JAL001');
  assert.equal(jalIcao.iataCode, 'JL1');
  assert.equal(jalIcao.icaoCode, 'JAL1');

  // Alphanumeric 2-char IATA carriers (JetBlue B6, Frontier F9, Endeavor 9E)
  const b6 = parseFlightCode('B6 615');
  assert.equal(b6?.iataCode, 'B6615');
  assert.equal(b6?.icaoCode, 'JBU615');

  // Reject pure numbers, disallowed punctuation, and garbage (Round 1 P1 regression)
  assert.equal(parseFlightCode(''), null);
  assert.equal(parseFlightCode('1234'), null);
  assert.equal(parseFlightCode('123456'), null);
  assert.equal(parseFlightCode('UA$!1947'), null);
  assert.equal(parseFlightCode('UA1947<script>'), null);
  assert.equal(parseFlightCode('NOT_A_FLIGHT'), null);

  assert.equal(normalizeFlightDate('2026-12-20'), '2026-12-20');
  assert.match(normalizeFlightDate('bad-date'), /^\d{4}-\d{2}-\d{2}$/);
});

test('airportActivityClassifier: classifies phases cleanly and prevents Number(null)===0 Null Island bugs', () => {
  const sfo = findAirportByCode('SFO');
  const rawAircraft = [
    { hex: 'a1', flight: 'UAL1947 ', lat: 37.65, lon: -122.42, alt_baro: 2400, baro_rate: 2200, gs: 195, track: 290, t: 'B739' },
    { hex: 'a2', flight: 'JAL1    ', lat: 37.72, lon: -122.55, alt_baro: 8500, baro_rate: 1800, gs: 300, track: 300, t: 'B77W' },
    { hex: 'a3', flight: 'DAL405  ', lat: 37.619, lon: -122.382, alt_baro: 'ground', baro_rate: 0, gs: 18, track: 100, t: 'A321', category: 'A3' },
    { hex: 'a6', flight: 'UAL893  ', lat: 37.616, lon: -122.386, alt_baro: 'ground', baro_rate: 0, gs: 0, track: 100, t: 'B77W', category: 'A5' },
    { hex: 'v1', flight: 'R92     ', lat: 37.621, lon: -122.380, alt_baro: 'ground', baro_rate: 0, gs: 20, track: 290, category: 'C1' },
    { hex: 'a4', flight: 'ASA12   ', lat: 37.54, lon: -122.24, alt_baro: 2100, baro_rate: -800, gs: 145, track: 295, t: 'B39M' },
    { hex: 'a5', flight: 'SWA900  ', lat: 37.65, lon: -122.2, alt_baro: 37000, baro_rate: 0, gs: 460, track: 160, t: 'B738' },
    // Round 1 P0 regression: null/empty lat/lon/alt_baro must NOT coerce to 0!
    { hex: 'bad1', flight: 'UAL999', lat: null, lon: null, alt_baro: null, gs: null },
    { hex: 'bad2', flight: 'UAL998', lat: '', lon: '', alt_baro: '', gs: '' },
  ];

  // normalizeAdsbAircraft drops null/empty coords completely (returns null) and preserves null alt/speed
  assert.equal(
    normalizeAdsbAircraft({ hex: 'n1', flight: 'UAL100', lat: null, lon: '', alt_baro: null, baro_rate: null, gs: null }),
    null
  );
  const validCoordsNullTelemetry = normalizeAdsbAircraft({
    hex: 'n2',
    flight: 'UAL100',
    lat: 37.62,
    lon: -122.38,
    alt_baro: null,
    baro_rate: null,
    gs: null,
  });
  assert.equal(validCoordsNullTelemetry.altFt, null);
  assert.equal(validCoordsNullTelemetry.verticalRateFpm, 0);
  assert.equal(validCoordsNullTelemetry.groundSpeedKt, null);
  assert.equal(validCoordsNullTelemetry.onGround, false);

  const classified = classifyAirportAircraft(rawAircraft, sfo);
  assert.equal(classified.counts.takingOff, 2);
  assert.equal(classified.counts.taxiing, 1);
  assert.equal(classified.counts.ground, 2);
  assert.equal(classified.counts.approaching, 1);
  assert.equal(classified.counts.overflight, 1);
  assert.equal(classified.counts.active, 4);
  // Null-coordinate rows are dropped cleanly
  assert.equal(classified.counts.total, 7);

  assert.equal(selectDefaultActiveAircraft(classified).iataCode, 'UA1947');
  assert.equal(AIRPORT_RUNWAY_ZOOM, 13);

  const visibleDefault = getVisibleRadarAircraft(classified, { includeParked: false });
  assert.equal(visibleDefault.length, 4);
  assert.equal(visibleDefault.some((a) => a.hex === 'a6'), false);

  const visibleWithWatch = getVisibleRadarAircraft(classified, {
    includeParked: false,
    watchedCodes: ['UA893'],
  });
  assert.equal(visibleWithWatch.length, 5);
  assert.equal(visibleWithWatch.some((a) => a.hex === 'a6'), true);
});

test('filterAirportActivity: keeps all flights by default and filters out non-commercial when enabled', () => {
  const sfo = findAirportByCode('SFO');
  const mixed = classifyAirportAircraft(
    [
      { hex: 'c1', flight: 'UAL1947 ', lat: 37.65, lon: -122.42, alt_baro: 2400, baro_rate: 2200, gs: 195, track: 290, t: 'B739', category: 'A3' },
      { hex: 'c2', flight: 'SKW5508 ', lat: 37.619, lon: -122.382, alt_baro: 'ground', baro_rate: 0, gs: 15, track: 100, t: 'E75L', category: 'A3' },
      { hex: 'p1', flight: 'N172SP  ', r: 'N172SP', lat: 37.64, lon: -122.41, alt_baro: 1800, baro_rate: 700, gs: 110, track: 280, t: 'C172', category: 'A1' },
      { hex: 'p2', flight: 'EJA412  ', r: 'N412QS', lat: 37.66, lon: -122.44, alt_baro: 3200, baro_rate: 1800, gs: 210, track: 290, t: 'CL35', category: 'A2' },
      { hex: 'p3', flight: 'LIFE1   ', lat: 37.63, lon: -122.39, alt_baro: 1200, baro_rate: 400, gs: 115, track: 310, t: 'EC35', category: 'A7' },
      { hex: 'p4', flight: 'REH03   ', lat: 37.67, lon: -122.45, alt_baro: 4000, baro_rate: 1500, gs: 200, track: 300, t: 'BE20', category: 'A2' },
    ],
    sfo
  );

  const unfiltered = filterAirportActivity(mixed, { commercialOnly: false });
  assert.equal(unfiltered.counts.total, 6);

  const commercial = filterAirportActivity(mixed, { commercialOnly: true });
  assert.equal(commercial.counts.total, 2);
  assert.equal(commercial.takingOff[0].iataCode, 'UA1947');
  assert.equal(commercial.taxiing[0].iataCode, 'OO5508');
});

test('tileCachePlanner: caches detailed origin/dest (z10-13) and ONLY zoomed-out corridor (z3-6) in between', () => {
  const sfo = findAirportByCode('SFO');
  const hnd = findAirportByCode('HND');
  const arrivalIso = '2026-12-21T07:00:00Z';

  const plan = planFlightTileCache(sfo, hnd, { arrivalIso });
  assert.ok(plan.summary.originTileCount > 0);
  assert.ok(plan.summary.destTileCount > 0);
  assert.ok(plan.summary.corridorTileCount > 0);
  assert.equal(plan.urls.length, plan.tiles.length * 2);
  assert.ok(plan.urls.every((u) => u.startsWith('https://server.arcgisonline.com/')));
  assert.equal(new Set(plan.urls).size, plan.urls.length);

  const corridorTiles = plan.tiles.filter((t) => t.tier === 'corridor');
  assert.ok(corridorTiles.every((t) => t.z >= 3 && t.z <= 5));
  assert.ok(plan.urls.length < 360, `Expected compact fair-use tile pack (<360 URLs), got ${plan.urls.length}`);

  const midDetailed = latLonToTile(45, -175, 12);
  const midZoomedOut = latLonToTile(45, -175, 5);
  const tileKeys = new Set(plan.tiles.map((t) => t.key));
  assert.equal(tileKeys.has(`12/${midDetailed.x}/${midDetailed.y}`), false);
  assert.equal(tileKeys.has(`5/${midZoomedOut.x}/${midZoomedOut.y}`), true);
  assert.equal(plan.expiresAt, '2026-12-21T13:00:00.000Z');
});

test('calendarFlightExtractor & icsCalendarParser: extracts alphanumeric IATA flights, handles folded ICS & cancelled events', () => {
  const events = [
    {
      id: 'ev1',
      summary: 'Flight to Tokyo (JL 01)',
      description: 'Japan Airlines JL01 SFO -> HND\nConfirmation: ABC123',
      start: { dateTime: '2026-12-20T12:40:00-08:00' },
      end: { dateTime: '2026-12-21T17:10:00+09:00' },
    },
    {
      id: 'ev2',
      summary: 'UA1947 SFO-EWR',
      description: 'United Airlines flight',
      start: { dateTime: '2026-12-24T08:00:00-08:00' },
      end: { dateTime: '2026-12-24T16:30:00-05:00' },
    },
    // Alphanumeric 2-char carrier JetBlue B6 (Round 1 P1 regression)
    {
      id: 'ev_b6',
      summary: 'JetBlue B6 615 SFO to JFK',
      description: 'Flight confirmation: JET999',
      start: { dateTime: '2026-12-26T09:00:00-08:00' },
      end: { dateTime: '2026-12-26T17:30:00-05:00' },
    },
    {
      id: 'ev1_dup',
      summary: 'JL01 SFO to HND',
      start: { dateTime: '2026-12-20T12:40:00-08:00' },
    },
    {
      id: 'ev3',
      summary: 'Team 1:1 with Engineering',
      description: 'Discuss Q1 roadmap and OKRs',
      start: { dateTime: '2026-12-22T10:00:00-08:00' },
    },
  ];

  const extracted = extractFlightsFromCalendarEvents(events);
  assert.equal(extracted.length, 3);
  assert.equal(extracted[0].flightCode, 'JL1');
  assert.equal(extracted[0].confirmationCode, 'ABC123');
  assert.equal(extracted[1].flightCode, 'UA1947');
  assert.equal(extracted[2].flightCode, 'B6615');
  assert.equal(extracted[2].originIata, 'SFO');
  assert.equal(extracted[2].destIata, 'JFK');

  // Folded RFC 5545 lines + STATUS:CANCELLED handling
  const foldedIcs = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:evt-1',
    'SUMMARY:Flight to Tokyo ',
    ' (JL 01)',
    'DESCRIPTION:Japan Airlines JL01 SFO -> HND\\nConfirmation: XYZ789',
    'DTSTART:20261221T204000Z',
    'DTEND:20261222T081000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:evt-cancelled',
    'STATUS:CANCELLED',
    'SUMMARY:Flight UA999 SFO -> LAX',
    'DTSTART:20261222T120000Z',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const fromIcs = extractFlightsFromIcs(foldedIcs, { nowMs: Date.parse('2026-12-20T00:00:00Z') });
  assert.equal(fromIcs.length, 1);
  assert.equal(fromIcs[0].flightCode, 'JL1');
  assert.equal(fromIcs[0].confirmationCode, 'XYZ789');

  const fromPaste = extractFlightsFromPastedText('United UA1947 SFO -> EWR on 2026-12-22');
  assert.equal(fromPaste.length, 1);
  assert.equal(fromPaste[0].flightCode, 'UA1947');
  assert.equal(fromPaste[0].date, '2026-12-22');
});

test('unitedInflightParser: parses FLIFO + Panasonic, supports "45m"/"02:30", and sanitizes untrusted strings', () => {
  const sample = {
    flifo: {
      flightNumber: 'UAL 1947',
      originAirportCode: 'sfo',
      destinationAirportCode: 'ewr',
      timeRemainingToDestination: '02:30',
      arrivalGate: 'C102',
    },
    panasonic: {
      td_id_fltdata_present_position_latitude: '40.1234',
      td_id_fltdata_present_position_longitude: '-98.5678',
      td_id_fltdata_altitude: '37000',
      td_id_fltdata_ground_speed: '495',
      td_id_fltdata_true_heading: '87',
    },
  };

  const parsed = parseUnitedInflightPayload(sample, Date.parse('2026-12-20T18:00:00Z'));
  assert.equal(parsed.source, 'UNITED_WIFI');
  assert.equal(parsed.flightCode, 'UA1947');
  assert.equal(parsed.originIata, 'SFO');
  assert.equal(parsed.destIata, 'EWR');
  assert.equal(parsed.timeRemainingMin, 150);

  const minsOnly = parseUnitedInflightPayload({ flifo: { timeRemainingToDestination: '45m' } });
  assert.equal(minsOnly.timeRemainingMin, 45);

  // Untrusted XSS in flight/IATA fields rejected cleanly (payload with only invalid fields returns null; with valid position sanitizes flight/IATA to null)
  const maliciousNoPos = parseUnitedInflightPayload({
    flifo: {
      flightNumber: '<img src=x onerror=alert(1)>',
      originAirportCode: '<script>',
      destinationAirportCode: 'EWR',
    },
  });
  assert.equal(maliciousNoPos, null);

  const maliciousWithPos = parseUnitedInflightPayload({
    lat: 39.5,
    lon: -101.2,
    flifo: {
      flightNumber: '<img src=x onerror=alert(1)>',
      originAirportCode: '<script>',
      destinationAirportCode: 'EWR',
    },
  });
  assert.equal(maliciousWithPos.flightCode, null);
  assert.equal(maliciousWithPos.originIata, null);
  assert.equal(maliciousWithPos.destIata, 'EWR');

  const hash = encodeInflightHashPayload(parsed);
  assert.ok(hash.startsWith('#inflight='));
  const decoded = decodeInflightHashPayload(hash);
  assert.equal(decoded.flightCode, 'UA1947');
  assert.equal(decodeInflightHashPayload('#other=1'), null);
  assert.equal(decodeInflightHashPayload('#inflight=%%%BAD%%%'), null);

  // Safe bookmarklet encoding, minimal field extraction & invalid scheme neutralization
  const bm = buildUnitedBookmarklet('https://skyline.pages.dev');
  assert.ok(bm.startsWith('javascript:'));
  assert.ok(bm.includes('/portal/r/getAllSessionData'));
  assert.ok(bm.includes('https://skyline.pages.dev/#inflight='));
  assert.equal(bm.includes('clipboard.writeText'), false, 'Must not dump portal payload into system clipboard');
  assert.equal(bm.includes('out.flifo=d.flifo||d'), false, 'Must not dump raw session object');
  const badBm = buildUnitedBookmarklet('javascript:alert(1)');
  assert.equal(badBm.includes('alert(1)'), false);
  assert.ok(badBm.includes('"/#inflight="'));
});

test('flightProgressEstimator & presenter: enforces 4-tier priority chain, stale fallthroughs, and United telemetry isolation', () => {
  const sfo = findAirportByCode('SFO');
  const ewr = findAirportByCode('EWR');
  const hnd = findAirportByCode('HND');
  const nowMs = Date.parse('2026-12-20T18:00:00Z');
  const uaFlight = {
    id: 'flt_UA1947_2026-12-20',
    flightCode: 'UA1947',
    airlineName: 'United Airlines',
    isUnited: true,
    date: '2026-12-20',
    origin: sfo,
    destination: ewr,
    departureIso: '2026-12-20T16:00:00Z',
    arrivalIso: '2026-12-20T21:00:00Z',
  };

  // Priority 1: Fresh United Wi-Fi overrides ADS-B & GPS
  const p1 = resolveFlightPosition(
    uaFlight,
    {
      united: { lat: 40.0, lon: -100.0, altFt: 37000, groundSpeedKt: 500, capturedAt: '2026-12-20T17:58:00Z' },
      adsb: { lat: 39.8, lon: -100.5, altFt: 36500, groundSpeedKt: 490, updatedAt: '2026-12-20T17:59:30Z' },
      gps: { lat: 39.5, lon: -101.0, altFt: 36000, groundSpeedKt: 480, updatedAt: '2026-12-20T17:59:00Z' },
    },
    nowMs
  );
  assert.equal(p1.source, 'UNITED_WIFI');

  // Priority 1 with undefined lat/lon (Round 1 P0 regression) falls through cleanly to Priority 2 LIVE_ADSB!
  const p2Fallback = resolveFlightPosition(
    uaFlight,
    {
      united: { altFt: 37000, capturedAt: '2026-12-20T17:59:00Z' }, // lat/lon undefined!
      adsb: { lat: 39.8, lon: -100.5, altFt: 36500, groundSpeedKt: 490, updatedAt: '2026-12-20T17:59:30Z' },
    },
    nowMs
  );
  assert.equal(p2Fallback.source, 'LIVE_ADSB');
  assert.equal(p2Fallback.altFt, 36500);

  // Stale ADS-B (> 5 min) falls through to Priority 3 IPHONE_GPS
  const p3 = resolveFlightPosition(
    uaFlight,
    {
      adsb: { lat: 39.8, lon: -100.5, altFt: 36500, updatedAt: '2026-12-20T17:50:00Z' },
      gps: { lat: 39.5, lon: -101.0, altFt: 36000, groundSpeedKt: 480, updatedAt: '2026-12-20T17:59:00Z' },
    },
    nowMs
  );
  assert.equal(p3.source, 'IPHONE_GPS');

  // Stale United Wi-Fi (> 10 min) falls through to Priority 2 LIVE_ADSB
  const staleUnited = resolveFlightPosition(
    uaFlight,
    {
      united: { lat: 40.0, lon: -100.0, altFt: 37000, capturedAt: '2026-12-20T17:40:00Z' },
      adsb: { lat: 39.8, lon: -100.5, altFt: 36500, groundSpeedKt: 490, updatedAt: '2026-12-20T17:59:30Z' },
    },
    nowMs
  );
  assert.equal(staleUnited.source, 'LIVE_ADSB');

  // Stale GPS (> 10 min) falls through to Priority 4 ESTIMATED
  const staleGps = resolveFlightPosition(
    uaFlight,
    { gps: { lat: 39.5, lon: -101.0, updatedAt: '2026-12-20T17:40:00Z' } },
    nowMs
  );
  assert.equal(staleGps.source, 'ESTIMATED');
  assert.equal(staleGps.progressPct, 40);

  // ESTIMATED boundaries: before departure (0%) and after arrival (100%)
  assert.equal(resolveFlightPosition(uaFlight, {}, Date.parse('2026-12-20T15:00:00Z')).progressPct, 0);
  assert.equal(resolveFlightPosition(uaFlight, {}, Date.parse('2026-12-20T22:00:00Z')).progressPct, 100);

  // Presenter: lastUnitedTelemetry MUST NOT leak onto non-United (JL1) OR a DIFFERENT United flight (UA893)!
  const otherUaFlight = {
    ...uaFlight,
    id: 'flt_UA893_2026-12-20',
    flightCode: 'UA893',
    destination: hnd,
  };
  const otherUaVm = buildFlightDetailViewModel(
    otherUaFlight,
    {
      lastUnitedTelemetry: {
        flightCode: 'UA1947',
        lat: 40.0,
        lon: -100.0,
        altFt: 37000,
        capturedAt: '2026-12-20T17:59:00Z',
      },
    },
    nowMs
  );
  assert.equal(otherUaVm.position.source, 'ESTIMATED', 'UA1947 Wi-Fi fix must never leak onto UA893');

  const jlFlight = {
    id: 'flt_JL1_2026-12-20',
    flightCode: 'JL1',
    airlineName: 'Japan Airlines',
    isUnited: false,
    date: '2026-12-20',
    origin: sfo,
    destination: hnd,
    departureIso: '2026-12-20T16:00:00Z',
    arrivalIso: '2026-12-21T03:00:00Z',
  };
  const jlVm = buildFlightDetailViewModel(
    jlFlight,
    {
      lastUnitedTelemetry: {
        flightCode: 'UA1947',
        lat: 40.0,
        lon: -100.0,
        altFt: 37000,
        capturedAt: '2026-12-20T17:59:00Z',
      },
    },
    nowMs
  );
  assert.equal(jlVm.position.source, 'ESTIMATED', 'United Wi-Fi fix must never leak onto JL1');
  assert.equal(jlVm.route.departureIso, '2026-12-20T16:00:00Z');
  assert.equal(jlVm.route.arrivalIso, '2026-12-21T03:00:00Z');

  // Regression: departing flight selected from Airport radar (liveAdsb without updatedAt)
  // MUST use its live origin-airport position instead of falling through to 'Arrived (Est.)' at destination!
  const departingPreview = {
    ...uaFlight,
    id: 'preview_UA1947_2026-12-20',
    departureIso: '2026-12-20T08:00:00Z',
    arrivalIso: '2026-12-20T13:00:00Z', // earlier schedule window -> dead reckoning would place aircraft at EWR!
    liveAdsb: {
      hex: 'a19470',
      callsign: 'UAL1947',
      iataCode: 'UA1947',
      phase: 'taxiing',
      lat: 37.611,
      lon: -122.377,
      altFt: 0,
      groundSpeedKt: 12,
      headingDeg: 14,
      // intentionally omitted updatedAt (matches raw Airport radar aircraft object)
    },
  };
  const depVm = buildFlightDetailViewModel(
    departingPreview,
    { airportUpdatedAt: '2026-12-20T17:59:30Z' },
    nowMs
  );
  assert.equal(depVm.position.source, 'LIVE_ADSB');
  assert.ok(Math.abs(depVm.position.lat - 37.611) < 0.001, 'Departing aircraft must plot at origin SFO, not destination EWR');
  assert.ok(depVm.position.progressPct <= 2, `Expected ~0% progress at origin, got ${depVm.position.progressPct}%`);

  // Airport ViewModel rows & chips contract
  const activity = classifyAirportAircraft(
    [
      { hex: 'a1', flight: 'UAL1947 ', lat: 37.638, lon: -122.361, alt_baro: 1450, baro_rate: 2250, gs: 185, track: 15, t: 'B739' },
      { hex: 'a2', flight: 'DAL1421 ', lat: 37.6095, lon: -122.377, alt_baro: 'ground', baro_rate: 0, gs: 8, track: 14, t: 'B738', category: 'A3' },
    ],
    sfo
  );
  const airportVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: activity,
    activityFilter: 'queue_dep',
    watchedFlightCode: 'UA1947',
    selectedStripCallsign: 'UA1947',
  });
  assert.equal(airportVm.schema, 'uibuilder.v1');
  assert.equal(airportVm.screen, 'airport_radar');
  assert.deepEqual(
    airportVm.summaryChips.map((c) => c.filter),
    ['queue_dep', 'queue_arr', 'ground']
  );
  assert.deepEqual(
    airportVm.summaryChips.map((c) => c.iconPhase),
    ['taking_off', 'approaching', 'ground']
  );
  assert.equal(airportVm.rows.length, 2);
  assert.equal(airportVm.rows[0].isWatched, true);
  assert.equal(airportVm.rows[0].isSelected, true);
});

test('aircraftClusterer (D1): clusters nearby aircraft at z10 and dissolves when zoomed to z13+', () => {
  const sample = [
    { hex: 'g1', callsign: 'UAL10', phase: 'ground', lat: 37.6213, lon: -122.379 },
    { hex: 'g2', callsign: 'DAL20', phase: 'ground', lat: 37.6225, lon: -122.377 },
    { hex: 't1', callsign: 'UA1947', phase: 'taking_off', lat: 37.625, lon: -122.382 },
    { hex: 'a1', callsign: 'JAL1', phase: 'approaching', lat: 37.45, lon: -122.15 },
  ];

  const z10 = clusterAircraftByProximity(sample, 10);
  assert.equal(z10.length, 2);
  const sfoCluster = z10.find((c) => c.isCluster);
  assert.ok(sfoCluster);
  assert.equal(sfoCluster.count, 3);
  assert.equal(sfoCluster.hasTakeoff, true);
  assert.equal(sfoCluster.dominantPhase, 'taking_off');

  assert.ok(clusterRadiusForZoom(14) < clusterRadiusForZoom(10));
  assert.equal(clusterRadiusForZoom(15), 0);

  const z10Pinned = clusterAircraftByProximity(sample, 10, undefined, {
    excludeKeys: new Set(['t1']),
  });
  assert.ok(z10Pinned.find((c) => !c.isCluster && c.items[0].hex === 't1'));

  const tightQueue = [
    { hex: 'q1', callsign: 'UA1947', phase: 'taxiing', lat: 37.611, lon: -122.376 },
    { hex: 'q2', callsign: 'DL1421', phase: 'taxiing', lat: 37.6113, lon: -122.3758 },
    { hex: 'far', callsign: 'JL1', phase: 'approaching', lat: 37.54, lon: -122.24 },
  ];
  assert.equal(computeUnclusteredZoomForAircraft(tightQueue[2], tightQueue, { minZoom: 13, maxZoom: 16 }), 13);
  assert.ok(computeUnclusteredZoomForAircraft(tightQueue[0], tightQueue, { minZoom: 13, maxZoom: 16 }) >= 15);
});

test('radarUpdatePolicy: polls airborne at 15s/25s, AirLabs at 30s, steps down & pauses on idle, backs off on outage, and throttles ground to 30s', () => {
  assert.equal(getAirbornePollIntervalMs({ zoom: 11, activeTab: 'airport', isVisible: true, isOnline: true }), 15000);
  assert.equal(getAirbornePollIntervalMs({ zoom: 11, activeTab: 'airport', isVisible: true, isOnline: true, radarSource: 'airlabs' }), 30000);
  assert.equal(getAirbornePollIntervalMs({ zoom: 8, activeTab: 'airport', isVisible: true, isOnline: true }), 25000);
  assert.equal(getAirbornePollIntervalMs({ zoom: 11, activeTab: 'airport', isVisible: true, isOnline: true, idleMs: 6 * 60 * 1000 }), 30000);
  assert.equal(getAirbornePollIntervalMs({ zoom: 11, activeTab: 'airport', isVisible: true, isOnline: true, idleMs: 11 * 60 * 1000 }), null);
  assert.equal(getAirbornePollIntervalMs({ zoom: 11, activeTab: 'airport', isVisible: true, isOnline: true, upstreamUnavailable: true }), 45000);
  assert.equal(getAirbornePollIntervalMs({ zoom: 11, activeTab: 'flights', isVisible: true, isOnline: true }), null);
  assert.equal(getAirbornePollIntervalMs({ zoom: 11, activeTab: 'airport', isVisible: false, isOnline: true }), null);
  assert.equal(getAirbornePollIntervalMs({ zoom: 11, activeTab: 'airport', isVisible: true, isOnline: false }), null);

  const prev = {
    airport: { iata: 'SFO' },
    takingOff: [{ hex: 't1', callsign: 'UAL10', altFt: 1200 }],
    approaching: [],
    overflight: [],
    ground: [
      { hex: 'g1', callsign: 'DAL20', altFt: 0 },
      { hex: 'g2', callsign: 'JAL1', altFt: 0 },
    ],
  };
  const fresh = {
    airport: { iata: 'SFO' },
    takingOff: [
      { hex: 't1', callsign: 'UAL10', altFt: 2100 },
      { hex: 'g2', callsign: 'JAL1', altFt: 600 },
    ],
    approaching: [{ hex: 'a1', callsign: 'ASA5', altFt: 3000 }],
    overflight: [],
    ground: [{ hex: 'g9', callsign: 'NEW1', altFt: 0 }],
  };

  const fast = mergeAirportActivity(prev, fresh, { nowMs: 105000, lastGroundSyncMs: 100000 });
  assert.equal(fast.groundUpdated, false);
  assert.equal(fast.activity.takingOff.length, 2);
  assert.deepEqual(fast.activity.ground.map((a) => a.hex), ['g1']);

  const full = mergeAirportActivity(prev, fresh, { nowMs: 131000, lastGroundSyncMs: 100000 });
  assert.equal(full.groundUpdated, true);
  assert.deepEqual(full.activity.ground.map((a) => a.hex), ['g9']);

  // Cold start (prev === null) and airport change force immediate ground update
  assert.equal(mergeAirportActivity(null, fresh, { nowMs: 101000, lastGroundSyncMs: 100000 }).groundUpdated, true);
  const switched = mergeAirportActivity(
    { ...prev, airport: { iata: 'LAX' } },
    fresh,
    { nowMs: 101000, lastGroundSyncMs: 100000 }
  );
  assert.equal(switched.groundUpdated, true);
});

test('airlineIcon & aircraft popup: renders logos, avoids false ICAO attribution, and escapes XSS safely', () => {
  assert.equal(BUNDLED_AIRLINE_LOGOS.size, 42);
  assert.ok(renderAirlineIconSvg('UAL1947', 'United Airlines').includes('src="/icons/airlines/UA.png"'));
  assert.ok(renderAirlineIconSvg('JAL1', 'Japan Airlines').includes('src="/icons/airlines/JL.png"'));
  assert.ok(renderAirlineIconSvg('SKW5508', 'SkyWest Airlines').includes('src="/icons/airlines/OO.png"'));
  // Non-bundled airline uses local Braun monogram SVG (zero third-party pics.avs.io tracking)
  const nonBundledIcon = renderAirlineIconSvg('IBE6250', 'Iberia');
  assert.ok(nonBundledIcon.includes('<svg'));
  assert.ok(nonBundledIcon.includes('>IB<'));
  assert.equal(nonBundledIcon.includes('pics.avs.io'), false);

  // Round 1 P1 regression: unknown 3-letter ICAO callsign BAX123 must NOT misattribute to BA (British Airways)
  const unknownIcao = renderAirlineIconSvg('BAX123', 'Unknown Cargo');
  assert.equal(unknownIcao.includes('/icons/airlines/BA.png'), false);
  assert.ok(unknownIcao.includes('<svg'));

  // No inline onerror handler and XSS quotes/angles are escaped
  const xssIcon = renderAirlineIconSvg('ZZ999', `Bad"'><img src=x>`);
  assert.equal(xssIcon.includes('onerror='), false);
  assert.equal(xssIcon.includes('<img'), false);
  assert.ok(xssIcon.includes('&#39;'));

  const takeoffPopup = createAircraftPopupHtml({
    iataCode: 'UA1947',
    icaoCode: 'UAL1947',
    airlineName: 'United Airlines',
    phase: 'taking_off',
    runwayId: '01R',
    onGround: false,
    altFt: 2400,
    verticalRateFpm: 2200,
    groundSpeedKt: 195,
    aircraftType: 'B739',
    distanceNm: 2.3,
  });
  assert.ok(takeoffPopup.includes('f3-micro-card'));
  assert.ok(takeoffPopup.includes('data-phase-icon="takeoff"'));
  assert.ok(takeoffPopup.includes('RWY 01R'));

  // Round 1 P0 XSS regression in mapController popup template
  const xssPopup = createAircraftPopupHtml({
    iataCode: '<script>alert(1)</script>',
    airlineName: '<img src=x onerror=alert(2)>',
    phase: 'taxiing',
    runwayId: '01R"<b>',
    queueLabel: '<svg/onload=1>',
    aircraftType: 'B738<x>',
    onGround: true,
    groundSpeedKt: 12,
  });
  assert.equal(xssPopup.includes('<script>'), false);
  assert.equal(xssPopup.includes('<img src=x'), false);
  assert.equal(xssPopup.includes('<svg/onload'), false);
  assert.ok(xssPopup.includes('&lt;script&gt;'));

  assert.equal(computeFocusOffsetPx(268), 32);
  assert.equal(computeFocusOffsetPx(120), 20);

  // Exercise all 5 phaseIcon.js branches (taking_off, taxiing, approaching, ground, airborne/default)
  for (const [phase, iconKey, label] of [
    ['taking_off', 'takeoff', 'TAKING OFF'],
    ['taxiing', 'taxi', 'TAXIING'],
    ['approaching', 'landing', 'APPROACHING'],
    ['ground', 'parked', 'PARKED'],
    ['overflight', 'airborne', 'AIRBORNE'],
  ]) {
    const meta = getPhaseBadgeMeta(phase);
    assert.equal(meta.iconKey, iconKey);
    assert.equal(meta.label, label);
    assert.ok(renderPhaseIconSvg(phase, 16).includes(`data-phase-icon="${iconKey}"`));
  }

  const svg = createFlatPlaneSvg('#D9531E', 295, 20);
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('rotate(295deg)'));
  assert.equal(svg.includes('✈'), false);
});

test('routeValidator: validates enroute corridor, rejects stale PHL->ATL for SFO takeoff, and prefers live schedule', () => {
  const phl = findAirportByCode('PHL');
  const atl = findAirportByCode('ATL');
  const sfo = findAirportByCode('SFO');
  const lax = findAirportByCode('LAX');
  const ewr = findAirportByCode('EWR');

  const liveClimbingSfo = { lat: 37.388, lon: -122.365, altFt: 13400, verticalRateFpm: 2750, onGround: false };

  assert.equal(isRouteConsistentWithPosition(phl, atl, liveClimbingSfo, { airportIata: 'SFO', phase: 'taking_off' }), false);
  assert.equal(isRouteConsistentWithPosition(sfo, lax, liveClimbingSfo, { airportIata: 'SFO', phase: 'taking_off' }), true);

  // Enroute consistency: Kansas mid-flight is consistent with SFO->EWR, NOT consistent with SFO->LAX
  const midUS = { lat: 39.2, lon: -99.0, altFt: 36000, verticalRateFpm: 0, onGround: false };
  assert.equal(isRouteConsistentWithPosition(sfo, ewr, midUS, {}), true);
  assert.equal(isRouteConsistentWithPosition(sfo, lax, midUS, {}), false);

  const resolvedKeyless = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: phl, destination: atl },
    schedule: null,
    liveAdsb: liveClimbingSfo,
    context: { airportIata: 'SFO', phase: 'taking_off' },
  });
  assert.equal(resolvedKeyless.routeStatus, 'stale_rejected');
  assert.equal(resolvedKeyless.origin.iata, 'SFO');
  assert.equal(resolvedKeyless.destination, null);

  const resolvedWithAirlabs = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: phl, destination: atl },
    schedule: { provider: 'airlabs', originIata: 'SFO', destIata: 'LAX' },
    liveAdsb: liveClimbingSfo,
    context: { airportIata: 'SFO', phase: 'taking_off' },
  });
  assert.equal(resolvedWithAirlabs.routeStatus, 'live_schedule');
  assert.equal(resolvedWithAirlabs.origin.iata, 'SFO');
  assert.equal(resolvedWithAirlabs.destination.iata, 'LAX');
  assert.equal(resolvedWithAirlabs.scheduleValid, true);

  // Regression (DL2006 departing SFO): stale landed inbound schedule (ATL -> SFO, status: 'landed')
  // MUST be rejected when aircraft is departing/taxiing at SFO, anchoring origin=SFO and scheduleValid=false!
  const resolvedStaleLandedDep = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: phl, destination: atl },
    schedule: { provider: 'airlabs', status: 'landed', originIata: 'ATL', destIata: 'SFO' },
    liveAdsb: liveClimbingSfo,
    context: { airportIata: 'SFO', phase: 'taking_off' },
  });
  assert.equal(resolvedStaleLandedDep.routeStatus, 'stale_rejected');
  assert.equal(resolvedStaleLandedDep.scheduleValid, false);
  assert.equal(resolvedStaleLandedDep.origin.iata, 'SFO');
  assert.equal(resolvedStaleLandedDep.destination, null);
  assert.match(resolvedStaleLandedDep.routeNote, /prior landed leg \(ATL → SFO\)/);

  // Taxiing at SFO allows legitimate just-landed arrival (EWR -> SFO, e.g. UA1755 taxiing to gate)
  const taxiingAtSfo = { lat: 37.6207, lon: -122.3928, altFt: 0, verticalRateFpm: 0, onGround: true, phase: 'taxiing' };
  const resolvedTaxiInArrival = resolveAuthoritativeRoute({
    staticRoute: null,
    schedule: { provider: 'airlabs', status: 'landed', originIata: 'EWR', destIata: 'SFO' },
    liveAdsb: taxiingAtSfo,
    context: { airportIata: 'SFO', phase: 'taxiing' },
  });
  assert.equal(resolvedTaxiInArrival.routeStatus, 'live_schedule');
  assert.equal(resolvedTaxiInArrival.origin.iata, 'EWR');
  assert.equal(resolvedTaxiInArrival.destination.iata, 'SFO');

  // Regression (UA1755 arriving at SFO):
  // 1) true_heading on surface ADS-B is captured into headingDeg
  const ua1755Raw = {
    hex: 'a0b845',
    flight: 'UAL1755 ',
    r: 'N14545',
    t: 'A21N',
    alt_baro: 'ground',
    gs: 8.8,
    true_heading: 160.31,
    lat: 37.620679,
    lon: -122.392785,
    category: 'A3',
    arrIata: 'SFO',
    depIata: 'EWR',
  };
  const normUa1755 = normalizeAdsbAircraft(ua1755Raw);
  assert.equal(normUa1755.headingDeg, 160);
  assert.equal(normUa1755.arrIata, 'SFO');

  // 2) Arriving flight with arrIata === SFO taxiing on surface MUST NOT enter DEP queue (goes to ground as TAXI IN)
  const classifiedWithArr = classifyAirportAircraft([ua1755Raw], sfo);
  assert.equal(classifiedWithArr.taxiing.length, 0, 'Arriving UA1755 (arrIata=SFO) must not enter taxiing/DEP');
  assert.equal(classifiedWithArr.ground.length, 1);
  assert.equal(classifiedWithArr.ground[0].isArrivingTaxi, true);

  // 3) Keyless ADS-B arrival previously seen approaching (knownArrivalMap) is excluded from DEP queue once on ground
  const knownArr = new Map();
  recordArrivingAircraft(knownArr, [{ hex: 'a0b845', callsign: 'UAL1755', iataCode: 'UA1755' }], 100000);
  assert.equal(isKnownArrivalAircraft({ hex: 'a0b845' }, knownArr, 120000), true);
  const keylessTaxiUa1755 = classifyAirportAircraft([{ ...ua1755Raw, arrIata: null, depIata: null }], sfo);
  assert.equal(keylessTaxiUa1755.taxiing.length, 1);
  const depVmFiltered = buildAirportViewModel(
    {
      primaryAirport: sfo,
      airportActivity: keylessTaxiUa1755,
      activityFilter: 'queue_dep',
      knownArrivalMap: knownArr,
      settings: { commercialOnly: true },
    },
    120000
  );
  assert.equal(depVmFiltered.rows.length, 0, 'Known arriving UA1755 must be excluded from DEP queue');
  const groundVm = buildAirportViewModel(
    {
      primaryAirport: sfo,
      airportActivity: keylessTaxiUa1755,
      activityFilter: 'ground',
      knownArrivalMap: knownArr,
      settings: { commercialOnly: true },
    },
    120000
  );
  assert.equal(groundVm.rows.length, 1);
  assert.equal(groundVm.rows[0].phaseLabel, 'TAXI IN');

  // 4) High-speed landing rollout on SFO arrival runway 28R (not active departure runway) excluded from DEP queue
  const rolloutActivity = classifyAirportAircraft(
    [
      { hex: 'dep01', flight: 'UAL100 ', lat: 37.624, lon: -122.368, alt_baro: 1200, baro_rate: 2200, gs: 180, track: 14, t: 'B739', category: 'A3' },
      { hex: 'arr01', flight: 'UAL200 ', lat: 37.595, lon: -122.305, alt_baro: 1300, baro_rate: -750, gs: 148, track: 284, t: 'B77W', category: 'A5' },
      { hex: 'roll1', flight: 'UAL1755 ', lat: 37.6211, lon: -122.3752, alt_baro: 'ground', gs: 52, true_heading: 294, t: 'A21N', category: 'A3' },
    ],
    sfo
  );
  const rolloutQueues = buildRunwayQueues(rolloutActivity, sfo);
  assert.equal(
    rolloutQueues.departureQueue.some((a) => a.hex === 'roll1'),
    false,
    'High-speed arrival rollout on RWY 28R must not enter Departure Queue'
  );
  assert.equal(rolloutQueues.arrivalRollouts.length, 1);

  // Regression (WN3239 at OAK appearing in SFO departure queue):
  // 1) Taxiing at OAK (9.2 NM from SFO) MUST be excluded from SFO taxiing & ground, while included at OAK!
  const oak = findAirportByCode('OAK');
  const wn3239TaxiOak = {
    hex: 'a55055',
    flight: 'SWA3239 ',
    r: 'N441WN',
    t: 'B737',
    alt_baro: 'ground',
    gs: 8.2,
    true_heading: 129.38,
    lat: 37.705891,
    lon: -122.21713,
    category: 'A3',
  };
  const sfoWithOakTaxi = classifyAirportAircraft([wn3239TaxiOak], sfo);
  assert.equal(sfoWithOakTaxi.taxiing.length, 0, 'OAK taxiing WN3239 must not appear in SFO taxiing/DEP');
  assert.equal(sfoWithOakTaxi.ground.length, 0, 'OAK ground WN3239 must not appear in SFO parked/ground');
  const oakWithOakTaxi = classifyAirportAircraft([wn3239TaxiOak], oak);
  assert.equal(oakWithOakTaxi.taxiing.length, 1, 'OAK taxiing WN3239 must appear when viewing OAK');

  // 2) Low-altitude takeoff climbing out of OAK RWY 30 MUST NOT enter SFO takingOff/DEP!
  const wn3239TakeoffOak = {
    hex: 'a55056',
    flight: 'SWA3239 ',
    t: 'B737',
    alt_baro: 1400,
    baro_rate: 2100,
    gs: 175,
    track: 298,
    lat: 37.728,
    lon: -122.255,
    category: 'A3',
  };
  const sfoWithOakTakeoff = classifyAirportAircraft([wn3239TakeoffOak], sfo);
  assert.equal(sfoWithOakTakeoff.takingOff.length, 0, 'OAK takeoff must not enter SFO departure queue');
  assert.equal(sfoWithOakTakeoff.overflight.length, 1);
  const oakWithOakTakeoff = classifyAirportAircraft([wn3239TakeoffOak], oak);
  assert.equal(oakWithOakTakeoff.takingOff.length, 1, 'OAK takeoff must appear in OAK departure queue');

  // Regression (UA2635 lining up for SFO 28R while 01R is active departure runway):
  // 1) Physically lined up on 28R threshold heading ~294° true MUST assign 28R (not 01R!)
  // 2) Taxiing southeast toward 28L/28R thresholds (0.25 NM away) MUST assign 28L/28R (never 01R 0.66 NM away!)
  const ua2635Flow = classifyAirportAircraft(
    [
      { hex: 'dep01', flight: 'UAL100 ', lat: 37.624, lon: -122.368, alt_baro: 1200, baro_rate: 2200, gs: 180, track: 14, t: 'B739', category: 'A3' },
      { hex: 'arr01', flight: 'UAL200 ', lat: 37.595, lon: -122.305, alt_baro: 1300, baro_rate: -750, gs: 148, track: 284, t: 'B77W', category: 'A5' },
      { hex: 'u2635a', flight: 'UAL2635 ', lat: 37.6143, lon: -122.3590, alt_baro: 'ground', gs: 10, true_heading: 294, t: 'B38M', category: 'A3' },
      { hex: 'u2635b', flight: 'UAL2636 ', lat: 37.611543, lon: -122.362752, alt_baro: 'ground', gs: 16.5, true_heading: 118, t: 'B38M', category: 'A3' },
    ],
    sfo
  );
  const ua2635Queues = buildRunwayQueues(ua2635Flow, sfo);
  const linedUp28R = ua2635Queues.departureQueue.find((a) => a.hex === 'u2635a');
  const taxiing28 = ua2635Queues.departureQueue.find((a) => a.hex === 'u2635b');
  assert.equal(linedUp28R?.runwayId, '28R', 'Aircraft lined up on SFO 28R must be assigned 28R, not 01R');
  assert.ok(['28L', '28R'].includes(taxiing28?.runwayId), `Aircraft taxiing to 28L/28R must be assigned 28L/28R, got ${taxiing28?.runwayId}`);

  // Presenter never renders stale 'landed' status when live ADS-B shows departing/taxiing
  const depVm = buildFlightDetailViewModel(
    {
      id: 'preview_DL2006_2026-12-25',
      flightCode: 'DL2006',
      date: '2026-12-25',
      origin: sfo,
      destination: null,
      schedule: { status: 'landed' },
      liveAdsb: { ...liveClimbingSfo, phase: 'taking_off', updatedAt: '2026-12-25T20:25:00Z' },
    },
    {},
    Date.parse('2026-12-25T20:25:10Z')
  );
  assert.equal(depVm.displayStatus, 'Departing');

  // Expanded SFO spoke airports resolve coordinates & timezones cleanly
  assert.equal(findAirportByCode('BOI')?.city, 'Boise');
  assert.equal(findAirportByCode('BZN')?.city, 'Bozeman');
  assert.equal(findAirportByCode('SBA')?.city, 'Santa Barbara');
  assert.equal(resolveAirportTimeZone(findAirportByCode('BOI')), 'America/Boise');

  // Unknown AirLabs spoke IATA (outside embedded AIRPORTS) is preserved instead of dropped to TBD,
  // and safely handles null lat/lon across timezone, position estimator, and presenter!
  const resolvedUnknownSpoke = resolveAuthoritativeRoute({
    staticRoute: null,
    schedule: {
      provider: 'airlabs',
      status: 'en-route',
      originIata: 'SFO',
      destIata: 'ZXY',
      destName: 'Smalltown Regional',
      destCity: 'Smalltown',
      destCountry: 'US',
    },
    liveAdsb: liveClimbingSfo,
    context: { airportIata: 'SFO', phase: 'taking_off' },
  });
  assert.equal(resolvedUnknownSpoke.routeStatus, 'live_schedule');
  assert.equal(resolvedUnknownSpoke.origin.iata, 'SFO');
  assert.equal(resolvedUnknownSpoke.destination.iata, 'ZXY');
  assert.equal(resolvedUnknownSpoke.destination.city, 'Smalltown');
  assert.equal(resolvedUnknownSpoke.destination.lat, null);
  assert.equal(resolveAirportTimeZone(resolvedUnknownSpoke.destination), null);

  const spokeVm = buildFlightDetailViewModel(
    {
      id: 'preview_UA574_2026-12-25',
      flightCode: 'UA574',
      date: '2026-12-25',
      origin: resolvedUnknownSpoke.origin,
      destination: resolvedUnknownSpoke.destination,
      liveAdsb: { ...liveClimbingSfo, phase: 'taking_off', updatedAt: '2026-12-25T20:25:00Z' },
    },
    {},
    Date.parse('2026-12-25T20:25:10Z')
  );
  assert.equal(spokeVm.route.destIata, 'ZXY');
  assert.equal(spokeVm.route.destCity, 'Smalltown');
  assert.equal(spokeVm.position.source, 'LIVE_ADSB');
  assert.equal(spokeVm.position.lat, liveClimbingSfo.lat);
  assert.equal(spokeVm.offlineMap.planSummary, null);

  // Approaching context rejects stale route and infers destination as SFO
  const liveApproachingSfo = { lat: 37.58, lon: -122.28, altFt: 1600, verticalRateFpm: -750, onGround: false };
  const resolvedApproaching = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: phl, destination: atl },
    schedule: null,
    liveAdsb: liveApproachingSfo,
    context: { airportIata: 'SFO', phase: 'approaching' },
  });
  assert.equal(resolvedApproaching.routeStatus, 'stale_rejected');
  assert.equal(resolvedApproaching.origin, null);
  assert.equal(resolvedApproaching.destination.iata, 'SFO');

  // Unverified static route without live ADS-B and unknown route when nothing matches
  const unverified = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: sfo, destination: ewr },
    schedule: null,
    liveAdsb: null,
    context: {},
  });
  assert.equal(unverified.routeStatus, 'verified_static');
  assert.equal(unverified.origin.iata, 'SFO');
  assert.equal(unverified.destination.iata, 'EWR');

  const unknown = resolveAuthoritativeRoute({ staticRoute: null, schedule: null, liveAdsb: null, context: {} });
  assert.equal(unknown.routeStatus, 'unknown');
  assert.equal(unknown.origin, null);

  // Presenter additional branches: empty flight detail, queue_arr, ground, runway filter
  assert.equal(buildFlightDetailViewModel(null, {}).screen, 'flight_detail_empty');
  const fullActivity = classifyAirportAircraft(
    [
      { hex: 'd1', flight: 'UAL1947 ', lat: 37.638, lon: -122.361, alt_baro: 1450, baro_rate: 2250, gs: 185, track: 15, t: 'B739' },
      { hex: 'a1', flight: 'JAL1    ', lat: 37.595, lon: -122.305, alt_baro: 1300, baro_rate: -750, gs: 148, track: 284, t: 'B77W' },
      { hex: 'g1', flight: 'UAL2818 ', lat: 37.616, lon: -122.386, alt_baro: 'ground', baro_rate: 0, gs: 0, track: 90, t: 'B38M', category: 'A3' },
    ],
    sfo
  );
  const arrVm = buildAirportViewModel({ primaryAirport: sfo, airportActivity: fullActivity, activityFilter: 'queue_arr' });
  assert.equal(arrVm.rows.length, 1);
  assert.equal(arrVm.rows[0].callsign, 'JL1');
  const gndVm = buildAirportViewModel({ primaryAirport: sfo, airportActivity: fullActivity, activityFilter: 'ground' });
  assert.equal(gndVm.rows.length, 1);
  assert.equal(gndVm.rows[0].callsign, 'UA2818');
  const rwyVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: fullActivity,
    activityFilter: 'queue_dep',
    selectedRunway: '01R',
  });
  assert.equal(rwyVm.runwaySummary.selectedRunway, '01R');
});

test('runwayQueueManager: assigns SFO runways and synthesizes virtual runways for unmapped airports', () => {
  const sfo = findAirportByCode('SFO');
  const classified = classifyAirportAircraft(
    [
      { hex: 'd1', flight: 'UAL1947 ', lat: 37.638, lon: -122.361, alt_baro: 1200, baro_rate: 2200, gs: 175, track: 15, t: 'B739' },
      { hex: 't1', flight: 'DAL1421 ', lat: 37.6095, lon: -122.377, alt_baro: 'ground', baro_rate: 0, gs: 6, track: 14, t: 'B738', category: 'A3' },
      { hex: 't2', flight: 'ASA312  ', lat: 37.615, lon: -122.384, alt_baro: 'ground', baro_rate: 0, gs: 14, track: 150, t: 'B39M', category: 'A3' },
      { hex: 'a1', flight: 'UAL837  ', lat: 37.595, lon: -122.305, alt_baro: 1100, baro_rate: -700, gs: 145, track: 284, t: 'B77W' },
      { hex: 'a2', flight: 'JAL1    ', lat: 37.565, lon: -122.230, alt_baro: 2600, baro_rate: -800, gs: 170, track: 284, t: 'B77W' },
    ],
    sfo
  );

  const q = buildRunwayQueues(classified, sfo);
  assert.ok(q.activeRunways.departures.includes('01R'));
  assert.equal(q.departureQueue[0].iataCode, 'UA1947');
  assert.equal(q.departureQueue[0].queueLabel, 'AIRBORNE');
  assert.equal(q.departureQueue[1].iataCode, 'DL1421');
  assert.equal(q.departureQueue[1].queueLabel, 'NEXT #1');
  assert.equal(q.arrivalQueue[0].iataCode, 'UA837');
  assert.ok(q.arrivalQueue[0].estEtaMin >= 1);

  // Airport without explicit runway table (e.g. AUS) still assigns virtual runway from track heading
  const aus = findAirportByCode('AUS');
  const ausClassified = classifyAirportAircraft(
    [{ hex: 'x1', flight: 'SWA100  ', lat: aus.lat + 0.01, lon: aus.lon, alt_baro: 1100, baro_rate: 2000, gs: 170, track: 175 }],
    aus
  );
  const ausQ = buildRunwayQueues(ausClassified, aus);
  assert.equal(ausQ.departureQueue.length, 1);
  assert.match(ausQ.departureQueue[0].runwayId, /^\d{2}$/);

  // W1+W2 hybrid departure runway highlight: queued taxiing shows tether + full ribbon; on-runway dims ribbon & hides tether
  const sfoRunways = q.runways;
  const queuedHighlight = resolveDepartureRunwayHighlight(
    { phase: 'taxiing', runwayId: '01R', lat: 37.6115, lon: -122.382, onGround: true, altFt: 0 },
    sfoRunways
  );
  assert.equal(queuedHighlight.runwayId, '01R');
  assert.equal(queuedHighlight.isOnRunway, false);
  assert.equal(queuedHighlight.showTether, true);
  assert.equal(queuedHighlight.showThresholdHalo, true);
  assert.ok(queuedHighlight.ribbonStyle.coreOpacity >= 0.8);

  const onRunwayHighlight = resolveDepartureRunwayHighlight(
    { phase: 'taxiing', runwayId: '01R', lat: 37.6204, lon: -122.37055, onGround: true, altFt: 0 },
    sfoRunways
  );
  assert.equal(onRunwayHighlight.runwayId, '01R');
  assert.equal(onRunwayHighlight.isOnRunway, true);
  assert.equal(onRunwayHighlight.showTether, false);
  assert.equal(onRunwayHighlight.showThresholdHalo, false);
  assert.ok(onRunwayHighlight.ribbonStyle.coreOpacity < 0.5, 'Signal ribbon must dim when aircraft is on the runway');

  const airborneHighlight = resolveDepartureRunwayHighlight(
    { phase: 'taking_off', runwayId: '01R', lat: 37.638, lon: -122.361, onGround: false, altFt: 1450 },
    sfoRunways
  );
  assert.equal(airborneHighlight.showClimbVector, true);
  assert.equal(airborneHighlight.showTether, false);

  // Approaching aircraft does not trigger departure runway highlight when filter is ALL
  assert.equal(
    resolveDepartureRunwayHighlight({ phase: 'approaching', runwayId: '28R', lat: 37.595, lon: -122.305 }, sfoRunways),
    null
  );
});

test('runwayQueueManager (QA-001): enforces coherent SFO West Plan flow, excludes departure-only arrivals, and ranks short final ahead of high-altitude downwind', () => {
  const sfo = findAirportByCode('SFO');
  const sfoWestPlanWithNoise = classifyAirportAircraft(
    [
      // Real West Plan departure climbing straight out on 01R
      { hex: 'd01r', flight: 'UAL1947 ', lat: 37.638, lon: -122.361, alt_baro: 1200, baro_rate: 2200, gs: 175, track: 20, t: 'B739', category: 'A3' },
      // Climbing departure turned east at 6,500 ft onto 104° (must NOT vote for opposing RWY 10L!)
      { hex: 'dturn', flight: 'DAL400  ', lat: 37.628, lon: -122.340, alt_baro: 6500, baro_rate: 2100, gs: 280, track: 104, t: 'A321', category: 'A3' },
      // Real West Plan arrivals on 28R/28L final
      { hex: 'a28r', flight: 'UAL837  ', lat: 37.595, lon: -122.305, alt_baro: 1100, baro_rate: -700, gs: 145, track: 295, t: 'B77W', category: 'A5' },
      { hex: 'a28l', flight: 'JAL1    ', lat: 37.565, lon: -122.230, alt_baro: 2600, baro_rate: -800, gs: 170, track: 298, t: 'B77W', category: 'A5' },
      // High-altitude downwind DL2919 overhead SFO (10,150 ft, ~1.7 nm, hdg 140°) — must NOT get 19L/10L or FINAL #1!
      { hex: 'dl2919', flight: 'DAL2919 ', lat: 37.639, lon: -122.392, alt_baro: 10150, baro_rate: -900, gs: 280, track: 140, t: 'A21N', category: 'A3' },
      // High-altitude transition AS924 (7,375 ft, ~15.5 nm, hdg 51°) — must NOT get departure-only 01L or #1 ARR!
      { hex: 'as924', flight: 'ASA924  ', lat: 37.460, lon: -122.620, alt_baro: 7375, baro_rate: -600, gs: 250, track: 51, t: 'A21N', category: 'A3' },
      // Mid-altitude transition UA1112 (4,300 ft, ~14.1 nm, hdg 18°) — must NOT get departure-only 01R or #1 ARR!
      { hex: 'ua1112', flight: 'UAL1112 ', lat: 37.390, lon: -122.440, alt_baro: 4300, baro_rate: -500, gs: 220, track: 18, t: 'B38M', category: 'A3' },
      // Six taxiing departures around SFO terminals/runways (must NEVER be forced onto opposing 19R/19L/10L/10R!)
      { hex: 'tx1', flight: 'UAL101  ', lat: 37.6102, lon: -122.3768, alt_baro: 'ground', gs: 8, true_heading: 24, t: 'B739', category: 'A3' },
      { hex: 'tx2', flight: 'UAL102  ', lat: 37.6125, lon: -122.3792, alt_baro: 'ground', gs: 10, true_heading: 24, t: 'B38M', category: 'A3' },
      { hex: 'tx3', flight: 'DAL103  ', lat: 37.6143, lon: -122.3590, alt_baro: 'ground', gs: 9, true_heading: 294, t: 'A321', category: 'A3' },
      { hex: 'tx4', flight: 'ASA104  ', lat: 37.6115, lon: -122.3627, alt_baro: 'ground', gs: 14, true_heading: 118, t: 'B39M', category: 'A3' },
      { hex: 'tx5', flight: 'SWA105  ', lat: 37.6165, lon: -122.3835, alt_baro: 'ground', gs: 12, true_heading: 150, t: 'B738', category: 'A3' },
      { hex: 'tx6', flight: 'AAL106  ', lat: 37.6185, lon: -122.3810, alt_baro: 'ground', gs: 11, true_heading: 145, t: 'A21N', category: 'A3' },
    ],
    sfo
  );

  const q = buildRunwayQueues(sfoWestPlanWithNoise, sfo);
  const allActive = [...q.activeRunways.departures, ...q.activeRunways.arrivals];

  // Active runway bar contains only coherent West Plan runways (never opposing 10L/10R/19L/19R)
  for (const forbidden of ['10L', '10R', '19L', '19R']) {
    assert.equal(allActive.includes(forbidden), false, `Opposing RWY ${forbidden} leaked into active bar: ${allActive.join(',')}`);
  }
  // Departure-only 01L/01R never appear in arrivals
  assert.equal(q.activeRunways.arrivals.includes('01L'), false);
  assert.equal(q.activeRunways.arrivals.includes('01R'), false);
  assert.ok(q.activeRunways.arrivals.every((id) => ['28L', '28R'].includes(id)));
  assert.ok(q.activeRunways.departures.includes('01R'));

  // Turning departure at 6,500 ft must not be assigned opposing 10L/10R
  const turnedDep = q.departureQueue.find((a) => a.hex === 'dturn');
  assert.equal(turnedDep?.runwayId, null);

  // Every taxiing aircraft stays on West Plan runways (01L/01R/28L/28R) — never forced onto 19R
  const taxiDeps = q.departureQueue.filter((a) => a.phase === 'taxiing');
  assert.equal(taxiDeps.length, 6);
  for (const ac of taxiDeps) {
    assert.ok(
      ['01L', '01R', '28L', '28R'].includes(ac.runwayId),
      `Taxiing ${ac.iataCode} wrongly assigned RWY ${ac.runwayId}`
    );
  }

  // Arrivals: short final UA837 is ranked FINAL #1 ahead of downwind DL2919 & transitions AS924/UA1112
  assert.equal(q.arrivalQueue[0].hex, 'a28r');
  assert.equal(q.arrivalQueue[0].queueLabel, 'FINAL #1');
  assert.equal(q.arrivalQueue[0].runwayId, '28R');
  assert.equal(q.arrivalQueue[1].hex, 'a28l');
  assert.ok(['28L', '28R'].includes(q.arrivalQueue[1].runwayId));

  for (const hex of ['dl2919', 'as924', 'ua1112']) {
    const ac = q.arrivalQueue.find((item) => item.hex === hex);
    assert.equal(ac?.runwayId, null, `${hex} must not be assigned an opposing or departure-only runway (got ${ac?.runwayId})`);
    assert.equal(ac?.queuePosition, null, `${hex} must not claim FINAL #1 or #1 ARR`);
    assert.equal(ac?.queueLabel, 'INBOUND');
  }

  // Even with NO departures airborne and DL2919 overhead, active bar stays coherent on 28L/28R & taxi flights avoid 19R
  const noDepActivity = classifyAirportAircraft(
    [
      { hex: 'a28r', flight: 'UAL837  ', lat: 37.595, lon: -122.305, alt_baro: 1100, baro_rate: -700, gs: 145, track: 295, t: 'B77W', category: 'A5' },
      { hex: 'dl2919', flight: 'DAL2919 ', lat: 37.639, lon: -122.392, alt_baro: 10150, baro_rate: -900, gs: 280, track: 140, t: 'A21N', category: 'A3' },
      { hex: 'tx1', flight: 'UAL101  ', lat: 37.6102, lon: -122.3768, alt_baro: 'ground', gs: 8, true_heading: 24, t: 'B739', category: 'A3' },
    ],
    sfo
  );
  const noDepQ = buildRunwayQueues(noDepActivity, sfo);
  assert.deepEqual(noDepQ.activeRunways.arrivals, ['28R']);
  assert.equal(noDepQ.departureQueue[0].runwayId, '01R');
  assert.equal(noDepQ.arrivalQueue[0].hex, 'a28r');
  assert.equal(noDepQ.arrivalQueue[0].queueLabel, 'FINAL #1');
  assert.equal(noDepQ.arrivalQueue[1].hex, 'dl2919');
  assert.equal(noDepQ.arrivalQueue[1].runwayId, null);

  // Coherent flow rejects a weaker stray opposing runway vote in favor of the dominant cluster
  const strayVoteActivity = classifyAirportAircraft(
    [
      { hex: 'a1', flight: 'UAL10   ', lat: 37.595, lon: -122.305, alt_baro: 1100, baro_rate: -700, gs: 145, track: 295, t: 'B77W', category: 'A5' },
      { hex: 'a2', flight: 'UAL11   ', lat: 37.589, lon: -122.292, alt_baro: 1500, baro_rate: -700, gs: 150, track: 298, t: 'B739', category: 'A3' },
      // Single noisy low-altitude descent aligned with opposing 10L
      { hex: 'stray10', flight: 'N123AB  ', lat: 37.648, lon: -122.445, alt_baro: 2800, baro_rate: -500, gs: 160, track: 118, t: 'B738', category: 'A3' },
    ],
    sfo
  );
  const strayQ = buildRunwayQueues(strayVoteActivity, sfo);
  assert.equal(strayQ.activeRunways.arrivals.includes('10L'), false);
  assert.equal(strayQ.activeRunways.arrivals.includes('10R'), false);
  assert.equal(strayQ.arrivalQueue.find((a) => a.hex === 'stray10')?.runwayId, null);

  // Genuine SFO Southeast Plan (arrivals on 19L, departures on 10L) still works cleanly!
  const sePlan = classifyAirportAircraft(
    [
      { hex: 'seArr', flight: 'UAL500  ', lat: 37.675, lon: -122.340, alt_baro: 1200, baro_rate: -700, gs: 145, track: 204, t: 'B739', category: 'A3' },
      { hex: 'seDep', flight: 'DAL501  ', lat: 37.610, lon: -122.345, alt_baro: 1100, baro_rate: 2100, gs: 175, track: 118, t: 'A321', category: 'A3' },
    ],
    sfo
  );
  const seQ = buildRunwayQueues(sePlan, sfo);
  assert.ok(seQ.activeRunways.arrivals.some((id) => ['19L', '19R'].includes(id)));
  assert.ok(seQ.activeRunways.departures.some((id) => ['10L', '10R'].includes(id)));
  assert.equal(seQ.activeRunways.arrivals.includes('28R'), false);
  assert.equal(seQ.activeRunways.departures.includes('01R'), false);
});

test('stripMotion & towerHandoffTracker: detects diffs and prevents altitude jitter re-insertion', () => {
  const entry = computeStripDiff(null, { index: 2, phase: 'taxiing', queueLabel: '#3 QUEUE', altText: '11 kt', vrateText: '~6m wait' });
  assert.equal(entry.isNew, true);

  const promoted = computeStripDiff(
    { index: 2, phase: 'taxiing', queueLabel: '#3 QUEUE', altText: '11 kt', vrateText: '~6m wait' },
    { index: 1, phase: 'taxiing', queueLabel: '#2 QUEUE', altText: '14 kt', vrateText: '~4m wait' }
  );
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.rankChanged, true);
  assert.equal(promoted.metricChanged, true);
  assert.equal(P2B_MOTION_SPEC.unlatchMs, 360);
  assert.ok(R3_DEPARTURE_MOTION_SPEC.planeRollMs >= 950, 'R3 plane rollout must be slowed for readability');
  assert.ok(R3_DEPARTURE_MOTION_SPEC.gapDelayMs >= 700);
  const idleRecess = buildRecessedRunwayHtml('01R', { rolling: false });
  assert.ok(idleRecess.includes('01R'));
  assert.ok(idleRecess.includes('data-recess-plane="1"'));
  assert.equal(idleRecess.includes('is-rolling'), false);
  const rollingRecess = buildRecessedRunwayHtml('28L<script>', { rolling: true });
  assert.ok(rollingRecess.includes('is-rolling'));
  assert.ok(rollingRecess.includes('atc-recess-slipstream'));
  assert.equal(rollingRecess.includes('<script>'), false);

  // buildAirportViewModel filters user-swiped dismissedDepartureIds cleanly
  const sfo = findAirportByCode('SFO');
  const depActivity = {
    takingOff: [
      { hex: 'dep1', callsign: 'UAL1947', iataCode: 'UA1947', isCommercial: true, phase: 'taking_off', altFt: 1100, distanceNm: 0.9, lat: 37.62, lon: -122.37 },
    ],
    taxiing: [
      { hex: 'dep2', callsign: 'DAL1421', iataCode: 'DL1421', isCommercial: true, phase: 'taxiing', groundSpeedKt: 8, distanceNm: 0.3, lat: 37.618, lon: -122.38 },
    ],
    approaching: [],
    ground: [],
    counts: { takingOff: 1, taxiing: 1, approaching: 0, ground: 0, total: 2 },
  };
  const beforeSwipeVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: depActivity,
    activityFilter: 'queue_dep',
    settings: { commercialOnly: true },
  });
  assert.equal(beforeSwipeVm.rows.length, 2);
  const afterSwipeVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: depActivity,
    activityFilter: 'queue_dep',
    dismissedDepartureIds: new Set(['dep1']),
    settings: { commercialOnly: true },
  });
  assert.equal(afterSwipeVm.rows.length, 1);
  assert.equal(afterSwipeVm.rows[0].callsign, 'DL1421');

  const seen = new Map();
  const justLiftedOff = { hex: 'a1', callsign: 'UAL1947', altFt: 900, distanceNm: 1.1 };
  const climbedPastTower = { hex: 'a2', callsign: 'JAL1', altFt: 2800, distanceNm: 2.2 };

  assert.equal(isHandedOffFromTower(justLiftedOff), false);
  assert.equal(isHandedOffFromTower(climbedPastTower), true);

  const t0 = filterTowerAirborneAircraft([justLiftedOff, climbedPastTower], seen, 100000);
  assert.equal(t0.kept.length, 1);
  assert.equal(t0.kept[0].hex, 'a1');
  assert.equal(t0.handedOff.length, 1);
  assert.equal(t0.handedOff[0].hex, 'a2');

  // Round 1 P1 regression: once a2 is handed off at 2800 ft, baro jitter back to 2400 ft MUST NOT re-insert it!
  const jittered = { ...climbedPastTower, altFt: 2400, distanceNm: 2.3 };
  const t2 = filterTowerAirborneAircraft([jittered], seen, 102000);
  assert.equal(t2.kept.length, 0, 'Handed-off flight must stay expired despite altitude jitter');
  assert.equal(t2.handedOff.length, 1, 'Handed-off flight must remain available for overflight preservation');

  // Exceeding 10s window dequeues cleanly into handedOff
  const t11 = filterTowerAirborneAircraft([justLiftedOff], seen, 110100);
  assert.equal(t11.kept.length, 0);
  assert.equal(t11.handedOff.length, 1);
  assert.equal(t11.handedOff[0].hex, 'a1');
});

test('sheetCurtain (M3 3-state) & selection policy: pure math, detents, and Route tab enablement', () => {
  const stageH = 700;
  const vpH = 800;
  const bounds = computeCurtainBounds(stageH, vpH);
  assert.equal(bounds.minMapH, M3_CURTAIN_SPEC.minMapHeightPx);
  assert.equal(bounds.defaultMapH, 312);
  assert.equal(bounds.maxMapH, stageH - M3_CURTAIN_SPEC.maxDockHeightPx);

  assert.equal(computeCurtainMetrics(0, stageH, vpH).state, 'default');
  assert.equal(computeCurtainMetrics(1, stageH, vpH).state, 'min');
  assert.equal(computeCurtainMetrics(-1, stageH, vpH).state, 'max');
  assert.equal(computeCurtainMetrics(-2.5, stageH, vpH).pos, -1);
  assert.equal(computeCurtainMetrics(2.5, stageH, vpH).pos, 1);

  assert.equal(resolveCurtainSnapTarget({ pos: 0.4, startPos: 0, velocityPxPerMs: 0 }), 1);
  assert.equal(resolveCurtainSnapTarget({ pos: -0.4, startPos: 0, velocityPxPerMs: 0 }), -1);
  assert.equal(resolveCurtainSnapTarget({ pos: 0.15, startPos: 0, velocityPxPerMs: 0.5 }), 1);
  assert.equal(resolveCurtainSnapTarget({ pos: -0.15, startPos: 0, velocityPxPerMs: -0.5 }), -1);
  assert.equal(resolveCurtainSnapTarget({ pos: -0.5, startPos: -1, velocityPxPerMs: 0 }), 0);
  assert.equal(resolveCurtainSnapTarget({ pos: 0.5, startPos: 1, velocityPxPerMs: 0 }), 0);

  const sfo = findAirportByCode('SFO');
  const classified = classifyAirportAircraft(
    [
      { hex: 'a1', flight: 'UAL1947 ', lat: 37.65, lon: -122.42, alt_baro: 2400, baro_rate: 2200, gs: 195, track: 290, t: 'B739' },
      { hex: 'a2b10d', flight: 'UAL2818 ', lat: 37.6068, lon: -122.3808, alt_baro: 'ground', baro_rate: 0, gs: 0, track: null, t: 'B38M', category: 'A3' },
    ],
    sfo
  );

  const visible = getVisibleRadarAircraft(classified, {
    includeParked: false,
    selectedCodes: ['UA2818', 'UAL2818'],
    selectedRunway: '01R',
  });
  assert.equal(visible.some((a) => a.hex === 'a2b10d'), true);
  assert.equal(resolveSelectedAirportAircraft(classified, 'UA2818')?.hex, 'a2b10d');
  assert.equal(resolveSelectedAirportAircraft(classified, 'DL9999'), null);

  assert.equal(isRouteTabEnabled({ trips: [], selectedStripCallsign: '', previewFlight: null }), false);
  assert.equal(isRouteTabEnabled({ trips: [], selectedStripCallsign: 'UA2818', previewFlight: null }), true);
  assert.equal(isRouteTabEnabled({ trips: [{ id: 'flt_UA1947_2026-12-24' }], selectedStripCallsign: '', previewFlight: null }), true);
});

test('airportTimezone (T1-A) & pilotChronograph (D2): dual-clock edge cases (+1D, -1D, half-hour) and dial clamping', () => {
  const sfo = findAirportByCode('SFO');
  const lax = findAirportByCode('LAX');
  const ewr = findAirportByCode('EWR');
  const hnd = findAirportByCode('HND');
  const del = findAirportByCode('DEL');

  assert.equal(resolveAirportTimeZone(sfo), 'America/Los_Angeles');
  assert.equal(resolveAirportTimeZone(hnd), 'Asia/Tokyo');
  assert.equal(resolveAirportTimeZone(del), 'Asia/Kolkata');

  const fixedMs = Date.parse('2026-12-24T22:07:00Z'); // 14:07 PST

  const sameTz = buildDualClockViewModel({ destAirport: lax, localTimeZone: 'America/Los_Angeles', nowMs: fixedMs });
  assert.equal(sameTz.showDualClock, false);

  const ewrTz = buildDualClockViewModel({ destAirport: ewr, localTimeZone: 'America/Los_Angeles', nowMs: fixedMs });
  assert.equal(ewrTz.showDualClock, true);
  assert.equal(ewrTz.offsetLabel, '+3h');
  assert.equal(ewrTz.dayDeltaLabel, '');

  const hndTz = buildDualClockViewModel({ destAirport: hnd, localTimeZone: 'America/Los_Angeles', nowMs: fixedMs });
  assert.equal(hndTz.offsetLabel, '+17h');
  assert.equal(hndTz.dayDeltaLabel, '+1D');

  // Reverse direction HND -> SFO yields -17h and -1D
  const backTz = buildDualClockViewModel({ destAirport: sfo, localTimeZone: 'Asia/Tokyo', nowMs: fixedMs });
  assert.equal(backTz.offsetLabel, '-17h');
  assert.equal(backTz.dayDeltaLabel, '-1D');

  // Summer DST check: July PDT (UTC-7) -> Tokyo JST (UTC+9) = +16h
  const summerTz = buildDualClockViewModel({
    destAirport: hnd,
    localTimeZone: 'America/Los_Angeles',
    nowMs: Date.parse('2026-07-15T20:00:00Z'),
  });
  assert.equal(summerTz.offsetLabel, '+16h');
  assert.equal(summerTz.dayDeltaLabel, '+1D');

  // Half-hour timezone offset (SFO PST -8 -> DEL IST +5:30 = +13.5h)
  const delTz = buildDualClockViewModel({ destAirport: del, localTimeZone: 'America/Los_Angeles', nowMs: fixedMs });
  assert.equal(delTz.offsetLabel, '+13.5h');

  // formatClockInTimeZone returns 24h HH:MM string or empty on bad input
  assert.equal(formatClockInTimeZone('2026-12-24T16:00:00Z', 'America/Los_Angeles'), '08:00');
  assert.equal(formatClockInTimeZone('not-a-date', 'America/Los_Angeles'), '');

  // D2 Bi-Compax Chronograph: empty string/null must NOT render as 0; negative clamps cleanly
  assert.deepEqual(computeDialAngles('', ''), {
    altAngleDeg: -135,
    spdAngleDeg: -130,
    hasAlt: false,
    hasSpd: false,
  });
  assert.deepEqual(computeDialAngles(null, -10), {
    altAngleDeg: -135,
    spdAngleDeg: -130,
    hasAlt: false,
    hasSpd: true,
  });
  assert.deepEqual(computeDialAngles(45000, 600), {
    altAngleDeg: 135,
    spdAngleDeg: 130,
    hasAlt: true,
    hasSpd: true,
  });

  const svg = renderBiCompaxChronographSvg({ altFt: 36000, groundSpeedKt: 492, verticalRateFpm: 2200 });
  assert.ok(svg.includes('data-testid="d2-pilot-chronograph"'));
  assert.ok(svg.includes('>36.0k<'));
  assert.ok(svg.includes('>492<'));
  assert.ok(svg.includes('ALT · +2,200'));
});

test('routeBriefing (D2-C): aircraft specs, arrival airport guides, arrival-hour weather, and SVGs', () => {
  const b789 = lookupAircraftSpecs('b789');
  assert.equal(b789.model, 'B787-9 Dreamliner');
  assert.equal(b789.isWidebody, true);
  assert.equal(b789.cabinAlt, '6k ft cabin');

  const unknownAcft = lookupAircraftSpecs('XXXX');
  assert.equal(unknownAcft.model, 'Aircraft XXXX');
  assert.equal(unknownAcft.isWidebody, false);

  const hndGuide = lookupAirportArrivalGuide('HND');
  assert.equal(hndGuide.taxiEstMin, 9);
  assert.ok(hndGuide.transitShort.includes('Keikyu'));

  assert.equal(degreesToCompass(340), 'N');
  assert.equal(degreesToCompass(50), 'NE');
  assert.equal(formatTemperature(11, 'C'), '11°C');
  assert.equal(formatTemperature(11, 'F'), '52°F');
  assert.equal(decodeWmoWeather(0, true).icon, 'clear-night');
  assert.equal(decodeWmoWeather(63, false).icon, 'rain');
  assert.equal(decodeWmoWeather(95, false).icon, 'storm');
  assert.equal(decodeWmoWeather(45, false).icon, 'fog');
  assert.equal(decodeWmoWeather(73, false).icon, 'snow');

  const wxPayload = {
    current: { time: '2026-12-25T16:00', tempC: 13, weatherCode: 0, windKt: 10, gustKt: 12, windDirDeg: 350 },
    hourly: [
      { time: '2026-12-25T17:00', tempC: 11, precipProb: 10, weatherCode: 0, windKt: 14, gustKt: 18, windDirDeg: 340, visibilityM: 14000 },
    ],
    sunsets: ['2026-12-25T16:36'],
  };
  const hndWx = interpretArrivalWeather(wxPayload, '2026-12-25T08:15:00Z', 'Asia/Tokyo', 'C');
  assert.equal(hndWx.isForecastForArrival, true);
  assert.equal(hndWx.tempDisplay, '11°C');
  assert.equal(hndWx.flightRules, 'VFR');
  assert.ok(hndWx.wearCue.includes('Light jacket'));
  assert.ok(hndWx.wearCue.includes('Dark on arrival'));

  // Storm/IFR weather check
  const ifrWx = interpretArrivalWeather(
    {
      current: { time: '2026-12-24T16:00', tempC: 4, weatherCode: 63, windKt: 22, gustKt: 31, windDirDeg: 50 },
      hourly: [
        { time: '2026-12-24T16:00', tempC: 4, precipProb: 85, weatherCode: 63, windKt: 22, gustKt: 31, windDirDeg: 50, visibilityM: 3200 },
      ],
      sunsets: ['2026-12-24T16:33'],
    },
    '2026-12-24T21:15:00Z',
    'America/New_York',
    'F'
  );
  assert.equal(ifrWx.flightRules, 'IFR');
  assert.equal(ifrWx.tempDisplay, '39°F');
  assert.ok(ifrWx.wearCue.includes('Rain shell'));

  const sfo = findAirportByCode('SFO');
  const hnd = findAirportByCode('HND');
  const vm = buildRouteBriefingViewModel({
    flight: {
      origin: sfo,
      destination: hnd,
      arrivalIso: '2026-12-25T08:15:00Z',
      liveAdsb: { aircraftType: 'B789', registration: 'N29961' },
      schedule: { arrTerminal: '3', arrGate: '108', arrBaggage: '4', aircraftBuiltYear: 2020, delayMin: 0 },
    },
    position: { progressPct: 55 },
    weather: wxPayload,
    destTimeZone: 'Asia/Tokyo',
    tempUnit: 'C',
    nowMs: Date.parse('2026-12-25T02:00:00Z'),
  });

  assert.equal(vm.destIata, 'HND');
  assert.equal(vm.airframe.clockLabel, 'ENRT');
  assert.equal(vm.airframe.model, 'B787-9 Dreamliner');
  assert.equal(vm.airframe.regLabel, 'N29961');
  assert.equal(vm.weather.clockLabel, '17:15');
  assert.equal(vm.weather.tempDisplay, '11°C');
  assert.equal(vm.arrival.clockLabel, '~17:24');
  assert.equal(vm.arrival.gateShort, 'T3 · G108');
  assert.ok(vm.arrival.metaLine.includes('Belt 4'));
  assert.ok(vm.arrival.metaLine.includes('Intl Entry'));

  assert.ok(renderAircraftSilhouetteSvg(true).includes('d2c-plane-svg'));
  assert.ok(renderAircraftSilhouetteSvg(false).includes('d2c-plane-svg'));
  for (const k of ['clear-day', 'clear-night', 'partly', 'cloud', 'fog', 'rain', 'snow', 'storm']) {
    assert.ok(renderWeatherIconSvg(k).includes('d2c-wx-svg'));
  }

  // A1 Regional jet detection (distinguishes SkyWest/Horizon/E75L/CRJ from mainline jets)
  assert.equal(isRegionalFlight({ iataCode: 'OO5508', icaoCode: 'SKW5508', aircraftType: 'E75L' }), true);
  assert.equal(isRegionalFlight({ callsign: 'QXE2140' }), true);
  assert.equal(isRegionalFlight({ iataCode: 'UA1947', aircraftType: 'CRJ9' }), true);
  assert.equal(isRegionalFlight({ iataCode: 'UA837', icaoCode: 'UAL837', aircraftType: 'B789' }), false);
  assert.equal(isRegionalFlight({ iataCode: 'DL1421', icaoCode: 'DAL1421', aircraftType: 'B738' }), false);

  // R1 Simplified Route View (no destination detected -> zero TBD, live origin/heading/airframe)
  const noDestFlight = {
    id: 'preview_OO5508_2026-12-25',
    flightCode: 'OO5508',
    icaoCode: 'SKW5508',
    airlineName: 'SkyWest Airlines',
    date: '2026-12-25',
    origin: sfo,
    destination: null,
    isTemporaryPreview: true,
    liveAdsb: {
      lat: 37.71,
      lon: -122.48,
      altFt: 4250,
      groundSpeedKt: 248,
      headingDeg: 312,
      verticalRateFpm: 1850,
      aircraftType: 'E75L',
      registration: 'N142SY',
      phase: 'taking_off',
      onGround: false,
      updatedAt: '2026-12-25T20:25:00Z',
    },
  };
  const r1Vm = buildFlightDetailViewModel(
    noDestFlight,
    { settings: { airlabsKey: '' }, runtimeConfig: { hasServerScheduleKeys: false } },
    Date.parse('2026-12-25T20:25:10Z')
  );
  assert.equal(r1Vm.isRegional, true);
  assert.equal(r1Vm.hasKnownDestination, false);
  assert.equal(r1Vm.dualClock, null);
  assert.equal(r1Vm.briefing, null);
  assert.equal(r1Vm.simplifiedRoute.originIata, 'SFO');
  assert.equal(r1Vm.simplifiedRoute.anchorLabel, 'DEPARTED');
  assert.match(r1Vm.simplifiedRoute.telemetryLine, /HDG 312° NW/);
  assert.match(r1Vm.simplifiedRoute.telemetryLine, /nm out/);
  assert.equal(r1Vm.simplifiedRoute.airframeModel, 'Embraer E175');
  assert.equal(r1Vm.simplifiedRoute.showKeyCta, true);
  assert.equal(buildSimplifiedRouteViewModel({ flight: null }), null);

  // Stale saved taxiing liveAdsb (> 5m old) MUST NOT show 'TAXI' or 'Taxiing' once flight is en route!
  const icn = findAirportByCode('ICN');
  const staleTaxiKe24 = buildFlightDetailViewModel(
    {
      id: 'flt_KE24_2026-12-25',
      flightCode: 'KE24',
      icaoCode: 'KAL24',
      date: '2026-12-25',
      origin: sfo,
      destination: icn,
      departureIso: '2026-12-25T20:10:00Z',
      arrivalIso: '2026-12-26T08:10:00Z',
      schedule: { status: 'en-route' },
      liveAdsb: {
        lat: 37.618,
        lon: -122.38,
        altFt: 0,
        groundSpeedKt: 9,
        verticalRateFpm: 0,
        phase: 'taxiing',
        onGround: true,
        updatedAt: '2026-12-25T19:55:00Z',
      },
    },
    {},
    Date.parse('2026-12-25T21:30:00Z')
  );
  assert.equal(staleTaxiKe24.position.source, 'ESTIMATED');
  assert.equal(staleTaxiKe24.displayStatus, 'en-route');
  assert.equal(staleTaxiKe24.briefing.airframe.clockLabel, 'ENRT');
  assert.equal(staleTaxiKe24.verticalRateFpm, null);
});

test('QA-002: shared-runway rollouts, TIS-B filtering, contiguous DEP queue re-ranking, and knownArrivalMap persistence', () => {
  const sfo = findAirportByCode('SFO');

  // 1. Non-aircraft TIS-B synthetic track (~A7D831) must never enter DEP queue even with commercialOnly=false
  const tisbClassified = classifyAirportAircraft(
    [
      { hex: '~a7d831', lat: 37.611, lon: -122.377, alt_baro: 'ground', gs: 12, track: 20, type: 'tisb_trackfile' },
      { hex: '~b12345', lat: 37.612, lon: -122.378, alt_baro: 'ground', gs: 8, track: 20 },
      { hex: 'g172sp', flight: 'N172SP  ', r: 'N172SP', lat: 37.610, lon: -122.376, alt_baro: 'ground', gs: 10, track: 24, t: 'C172', category: 'A1' },
    ],
    sfo
  );
  assert.equal(tisbClassified.taxiing.length, 1);
  assert.equal(tisbClassified.taxiing[0].hex, 'g172sp', 'Legitimate GA aircraft must remain while TIS-B tracks are excluded');
  const tisbVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: tisbClassified,
    activityFilter: 'queue_dep',
    settings: { commercialOnly: false },
  });
  assert.equal(tisbVm.rows.length, 1);
  assert.equal(tisbVm.rows[0].callsign, 'N172SP');

  // 2. Shared SFO 28R/28L runway (when a heavy departs 28R):
  //    - Midfield decelerating arrival rollouts (15–80 kt, >=0.55 NM along) MUST be excluded from DEP
  //    - Low-speed exit on arrival-only 28L (18 kt) MUST be excluded from DEP
  //    - Heavy lined up at 28R threshold (8 kt, <=0.45 NM), early roll (55 kt, 0.25 NM), and high-speed takeoff roll (125 kt, 1.0 NM) STAY in DEP
  const sharedRunwayActivity = classifyAirportAircraft(
    [
      // Active departures on BOTH 01R and 28R
      { hex: 'dep01r', flight: 'UAL100  ', lat: 37.624, lon: -122.368, alt_baro: 1200, baro_rate: 2200, gs: 180, track: 24, t: 'B739', category: 'A3' },
      { hex: 'dep28r', flight: 'UAL837  ', lat: 37.638, lon: -122.412, alt_baro: 1400, baro_rate: 2000, gs: 195, track: 299, t: 'B77W', category: 'A5' },
      // Active arrivals on 28R and 28L
      { hex: 'arr28r', flight: 'ACA761  ', lat: 37.595, lon: -122.305, alt_baro: 1100, baro_rate: -700, gs: 145, track: 299, t: 'B789', category: 'A5' },
      { hex: 'arr28l', flight: 'AAL1430 ', lat: 37.588, lon: -122.295, alt_baro: 1500, baro_rate: -700, gs: 148, track: 299, t: 'A21N', category: 'A3' },
      // Arrival rollout on SHARED 28R (~0.97 NM along, 52 kt)
      { hex: 'roll28r', flight: 'UAL2400 ', lat: 37.6211, lon: -122.3752, alt_baro: 'ground', gs: 52, true_heading: 299, t: 'B752', category: 'A3' },
      // Slower exit rollout on arrOnly 28L (~1.1 NM along, 18 kt)
      { hex: 'exit28l', flight: 'ACA745  ', lat: 37.6199, lon: -122.3780, alt_baro: 'ground', gs: 18, true_heading: 310, t: 'A220', category: 'A3' },
      // Real heavy lined up at 28R threshold (~0.08 NM along, 8 kt)
      { hex: 'line28r', flight: 'DAL400  ', lat: 37.6141, lon: -122.3585, alt_baro: 'ground', gs: 8, true_heading: 299, t: 'A359', category: 'A5' },
      // Real heavy starting takeoff roll on 28R (~0.25 NM along, 55 kt)
      { hex: 'init28r', flight: 'DLH455  ', lat: 37.6154, lon: -122.3616, alt_baro: 'ground', gs: 55, true_heading: 299, t: 'A346', category: 'A5' },
      // Real heavy high-speed takeoff roll past midfield on 28R (~0.97 NM along, 125 kt)
      { hex: 'fast28r', flight: 'ANA7    ', lat: 37.6211, lon: -122.3752, alt_baro: 'ground', gs: 125, true_heading: 299, t: 'B77W', category: 'A5' },
    ],
    sfo
  );
  const sharedQueues = buildRunwayQueues(sharedRunwayActivity, sfo);
  assert.ok(sharedQueues.activeRunways.departures.includes('28R'), 'Heavy departure puts 28R into activeDepIds');
  assert.equal(sharedQueues.departureQueue.some((a) => a.hex === 'roll28r'), false, 'Midfield arrival rollout on shared 28R must stay out of DEP');
  assert.equal(sharedQueues.departureQueue.some((a) => a.hex === 'exit28l'), false, '18 kt rollout exit on 28L must stay out of DEP');
  assert.equal(sharedQueues.arrivalRollouts.some((a) => a.hex === 'roll28r'), true);
  assert.equal(sharedQueues.arrivalRollouts.some((a) => a.hex === 'exit28l'), true);
  for (const depHex of ['line28r', 'init28r', 'fast28r']) {
    assert.equal(
      sharedQueues.departureQueue.some((a) => a.hex === depHex),
      true,
      `Real departure ${depHex} on shared 28R must remain in DEP queue`
    );
  }

  // 3. Contiguous DEP queue re-ranking when arrivals (knownArrivalMap) or dismissedDepartureIds are filtered
  const sixOn01R = classifyAirportAircraft(
    [
      { hex: 'd01', flight: 'UAL10   ', lat: 37.624, lon: -122.368, alt_baro: 1200, baro_rate: 2200, gs: 180, track: 24, t: 'B739', category: 'A3' },
      { hex: 'ua2400', flight: 'UAL2400 ', lat: 37.6098, lon: -122.3765, alt_baro: 'ground', gs: 8, true_heading: 24, t: 'B752', category: 'A3' },
      { hex: 'ua1118', flight: 'UAL1118 ', lat: 37.6090, lon: -122.3768, alt_baro: 'ground', gs: 9, true_heading: 24, t: 'B738', category: 'A3' },
      { hex: 'aa1430', flight: 'AAL1430 ', lat: 37.6080, lon: -122.3772, alt_baro: 'ground', gs: 10, true_heading: 24, t: 'A21N', category: 'A3' },
      { hex: 'dep004', flight: 'DAL401  ', lat: 37.6068, lon: -122.3776, alt_baro: 'ground', gs: 11, true_heading: 24, t: 'A321', category: 'A3' },
      { hex: 'dep005', flight: 'SWA502  ', lat: 37.6056, lon: -122.3780, alt_baro: 'ground', gs: 12, true_heading: 24, t: 'B738', category: 'A3' },
      { hex: 'dep006', flight: 'ASA603  ', lat: 37.6044, lon: -122.3784, alt_baro: 'ground', gs: 13, true_heading: 24, t: 'B39M', category: 'A3' },
    ],
    sfo
  );
  const nowMs = 1_700_000_000_000;
  const knownArr = new Map();
  recordArrivingAircraft(
    knownArr,
    [
      { hex: 'ua2400', callsign: 'UAL2400', iataCode: 'UA2400' },
      { hex: 'ua1118', callsign: 'UAL1118', iataCode: 'UA1118' },
    ],
    nowMs
  );

  // Removing top 2 arrivals (#1 UA2400 and #2 UA1118) must re-rank remaining 4 taxiing flights to #1..#4 (never #3..#6!)
  const rerankedVm = buildAirportViewModel(
    {
      primaryAirport: sfo,
      airportActivity: sixOn01R,
      activityFilter: 'queue_dep',
      knownArrivalMap: knownArr,
      settings: { commercialOnly: true },
    },
    nowMs + 5000
  );
  const taxiRows = rerankedVm.rows.filter((r) => r.phase === 'taxiing');
  assert.equal(taxiRows.length, 4);
  assert.deepEqual(
    taxiRows.map((r) => r.callsign),
    ['AA1430', 'DL401', 'WN502', 'AS603']
  );
  assert.deepEqual(
    taxiRows.map((r) => r.queueLabel),
    ['NEXT #1', '#2 QUEUE', '#3 QUEUE', '#4 QUEUE']
  );
  assert.deepEqual(
    rerankedVm.queues.byRunway['01R'].departures
      .filter((a) => a.phase === 'taxiing')
      .map((a) => a.queuePosition),
    [1, 2, 3, 4]
  );

  // Removing middle strips via dismissedDepartureIds (#2 DL401 and #3 WN502) must re-rank remaining to #1, #2 (never #1, #4!)
  const dismissedVm = buildAirportViewModel(
    {
      primaryAirport: sfo,
      airportActivity: sixOn01R,
      activityFilter: 'queue_dep',
      knownArrivalMap: knownArr,
      dismissedDepartureIds: new Set(['dep004', 'dep005']),
      settings: { commercialOnly: true },
    },
    nowMs + 5000
  );
  const dismissedTaxiRows = dismissedVm.rows.filter((r) => r.phase === 'taxiing');
  assert.deepEqual(
    dismissedTaxiRows.map((r) => r.queueLabel),
    ['NEXT #1', '#2 QUEUE']
  );

  // Direct rankDepartureTaxiing check preserves independent contiguous numbering per runway
  const mixed = rankDepartureTaxiing([
    { hex: 'a', runwayId: '01R', distToThreshNm: 0.9, holdingShort: false, groundSpeedKt: 10 },
    { hex: 'b', runwayId: '01R', distToThreshNm: 0.2, holdingShort: true, groundSpeedKt: 8 },
    { hex: 'c', runwayId: '01L', distToThreshNm: 0.6, holdingShort: false, groundSpeedKt: 11 },
  ]);
  assert.equal(mixed.find((x) => x.hex === 'b').queueLabel, 'NEXT #1');
  assert.equal(mixed.find((x) => x.hex === 'a').queueLabel, '#2 QUEUE');
  assert.equal(mixed.find((x) => x.hex === 'c').queueLabel, '#1 QUEUE');

  // 4. serializeKnownArrivalMap / hydrateKnownArrivalMap / mergeKnownArrivalObject round-trip & TTL pruning
  const ser = serializeKnownArrivalMap(
    new Map([
      ['UA2400', nowMs],
      ['EXPIRED', nowMs - 25 * 60 * 1000],
      ['UNKNOWN', nowMs],
      ['~A7D831', nowMs],
    ]),
    nowMs
  );
  assert.deepEqual(ser, { UA2400: nowMs });
  const hydrated = hydrateKnownArrivalMap(ser, nowMs + 1000);
  assert.equal(hydrated.get('UA2400'), nowMs);
  assert.equal(hydrated.size, 1);
  assert.equal(
    mergeKnownArrivalObject(hydrated, { AA1430: nowMs + 500, OLD: nowMs - 30 * 60 * 1000 }, nowMs + 1000),
    true
  );
  assert.equal(hydrated.has('AA1430'), true);
  assert.equal(hydrated.has('OLD'), false);
});

test('routeValidator (QA-003): rejects neighboring metro airport routes (OAK/SJC at SFO, LGA at JFK, NRT at HND) while keeping valid flights', () => {
  const sfo = findAirportByCode('SFO');
  const oak = findAirportByCode('OAK');
  const sjc = findAirportByCode('SJC');
  const las = findAirportByCode('LAS');
  const bur = findAirportByCode('BUR');
  const ewr = findAirportByCode('EWR');
  const jfk = findAirportByCode('JFK');
  const lga = findAirportByCode('LGA');
  const mia = findAirportByCode('MIA');
  const hnd = findAirportByCode('HND');
  const nrt = findAirportByCode('NRT');
  const lax = findAirportByCode('LAX');

  // 1. WN2936 on short final to SFO RWY 28L (0.9 nm & 3.4 nm from SFO, ~8.9 nm from OAK)
  const wn2936ShortFinal = { lat: 37.612, lon: -122.357, altFt: 575, verticalRateFpm: -700, groundSpeedKt: 138, onGround: false };
  const wn2936MidFinal = { lat: 37.595, lon: -122.305, altFt: 1200, verticalRateFpm: -750, groundSpeedKt: 145, onGround: false };
  const wn2936Final12nm = { lat: 37.545, lon: -122.145, altFt: 3600, verticalRateFpm: -700, groundSpeedKt: 170, onGround: false };
  const wn2936Touchdown = { lat: 37.616, lon: -122.369, altFt: 0, verticalRateFpm: 0, groundSpeedKt: 90, onGround: true };

  for (const pos of [wn2936ShortFinal, wn2936MidFinal, wn2936Final12nm, wn2936Touchdown]) {
    const res = resolveAuthoritativeRoute({
      staticRoute: { provider: 'adsbdb.com', origin: las, destination: oak },
      schedule: null,
      liveAdsb: pos,
      context: { airportIata: 'SFO', phase: 'approaching' },
    });
    assert.equal(res.routeStatus, 'stale_rejected', `Expected LAS->OAK rejected at (${pos.lat}, ${pos.lon})`);
    assert.equal(res.rejectedRoute, 'LAS → OAK');
    assert.equal(res.origin, null);
    assert.equal(res.destination.iata, 'SFO');
  }
  assert.equal(
    isRouteConsistentWithPosition(las, sjc, wn2936ShortFinal, { airportIata: 'SFO', phase: 'approaching' }),
    false,
    'Stale LAS->SJC on SFO short final must be rejected'
  );
  // Even without radar context, short final at SFO rejects LAS->OAK
  assert.equal(isRouteConsistentWithPosition(las, oak, wn2936ShortFinal, {}), false);
  assert.equal(isRouteConsistentWithPosition(las, oak, wn2936MidFinal, {}), false);

  // 2. WN3547 parked at SFO gate (0.3-0.5 nm from SFO, ~9.9 nm from OAK, alt 0, gs 0)
  const wn3547Parked = { lat: 37.616, lon: -122.386, altFt: 0, verticalRateFpm: 0, groundSpeedKt: 0, onGround: true };
  const wn3547ParkedBaroZero = { ...wn3547Parked, onGround: false };
  for (const pos of [wn3547Parked, wn3547ParkedBaroZero]) {
    for (const ctx of [{ airportIata: 'SFO', phase: 'ground' }, { airportIata: 'SFO', phase: 'taxiing' }, {}]) {
      const res = resolveAuthoritativeRoute({
        staticRoute: { provider: 'adsbdb.com', origin: oak, destination: bur },
        schedule: null,
        liveAdsb: pos,
        context: ctx,
      });
      assert.equal(res.routeStatus, 'stale_rejected', 'Parked WN3547 at SFO must reject OAK->BUR');
      assert.equal(res.rejectedRoute, 'OAK → BUR');
      assert.equal(res.origin.iata, 'SFO');
      assert.equal(res.destination, null);
    }
  }
  assert.equal(isRouteConsistentWithPosition(sjc, las, wn3547Parked, { airportIata: 'SFO', phase: 'ground' }), false);
  assert.equal(isRouteConsistentWithPosition(oak, bur, null, { airportIata: 'SFO', phase: 'ground' }), false);
  assert.equal(isRouteConsistentWithPosition(oak, bur, null, { airportIata: 'SFO', phase: 'approaching' }), false);

  // 3. SFO departure rejects stale OAK->BUR and unmapped OAK->ZXY
  const sfoDeparture = { lat: 37.638, lon: -122.361, altFt: 1400, verticalRateFpm: 2200, groundSpeedKt: 180, onGround: false };
  assert.equal(isRouteConsistentWithPosition(oak, bur, sfoDeparture, { airportIata: 'SFO', phase: 'taking_off' }), false);
  assert.equal(isRouteConsistentWithPosition(oak, bur, sfoDeparture, {}), false);
  assert.equal(
    isRouteConsistentWithPosition(oak, { iata: 'ZXY', lat: null, lon: null }, sfoDeparture, { airportIata: 'SFO', phase: 'taking_off' }),
    false
  );
  assert.equal(
    isRouteConsistentWithPosition(oak, { iata: 'ZXY', lat: null, lon: null }, wn3547Parked, {}),
    false
  );

  // 4. Other metro airport pairs (JFK/LGA, HND/NRT)
  const parkedJfk = { lat: 40.6413, lon: -73.7781, altFt: 0, verticalRateFpm: 0, groundSpeedKt: 0, onGround: true };
  assert.equal(isRouteConsistentWithPosition(lga, mia, parkedJfk, { airportIata: 'JFK', phase: 'ground' }), false);
  const approachingHnd = { lat: 35.535, lon: 139.81, altFt: 900, verticalRateFpm: -700, groundSpeedKt: 140, onGround: false };
  assert.equal(isRouteConsistentWithPosition(lax, nrt, approachingHnd, { airportIata: 'HND', phase: 'approaching' }), false);

  // 5. Valid routes remain accepted (no false rejections)
  assert.equal(isRouteConsistentWithPosition(las, sfo, wn2936ShortFinal, { airportIata: 'SFO', phase: 'approaching' }), true);
  assert.equal(isRouteConsistentWithPosition(las, sfo, wn2936Final12nm, { airportIata: 'SFO', phase: 'approaching' }), true);
  const sfoFinal18nmOverSjc = { lat: 37.5, lon: -122.03, altFt: 5500, verticalRateFpm: -1200, groundSpeedKt: 210, onGround: false };
  assert.equal(isRouteConsistentWithPosition(las, sfo, sfoFinal18nmOverSjc, { airportIata: 'SFO', phase: 'approaching' }), true);
  assert.equal(isRouteConsistentWithPosition(las, sfo, sfoFinal18nmOverSjc, {}), true);

  const parkedOak = { lat: 37.7213, lon: -122.2208, altFt: 0, verticalRateFpm: 0, groundSpeedKt: 0, onGround: true };
  assert.equal(isRouteConsistentWithPosition(oak, bur, parkedOak, {}), true);
  assert.equal(isRouteConsistentWithPosition(oak, bur, parkedOak, { airportIata: 'OAK', phase: 'ground' }), true);
  const oakFinalEast = { lat: 37.63, lon: -122.02, altFt: 3500, verticalRateFpm: -700, groundSpeedKt: 175, onGround: false };
  assert.equal(isRouteConsistentWithPosition(las, oak, oakFinalEast, { airportIata: 'OAK', phase: 'approaching' }), true);
  assert.equal(isRouteConsistentWithPosition(las, oak, oakFinalEast, {}), true);
  assert.equal(isRouteConsistentWithPosition(las, oak, oakFinalEast, { airportIata: 'SFO', phase: 'approaching' }), false);
  const sfoClimbingHighOverOak = { lat: 37.72, lon: -122.25, altFt: 14000, verticalRateFpm: 2500, groundSpeedKt: 310, onGround: false };
  assert.equal(isRouteConsistentWithPosition(sfo, ewr, sfoClimbingHighOverOak, {}), true);
  const parkedUnmappedSpoke = { lat: 39.0, lon: -120.5, altFt: 0, verticalRateFpm: 0, groundSpeedKt: 0, onGround: true };
  assert.equal(isRouteConsistentWithPosition(sfo, { iata: 'ZXY', lat: null, lon: null }, parkedUnmappedSpoke, {}), true);
});

test('QA-004: future-dated manual flights isolate from today ADS-B radar, AirLabs status, tail reg, and NOW weather', () => {
  const sfo = findAirportByCode('SFO');
  const mia = findAirportByCode('MIA');
  const atl = findAirportByCode('ATL');
  const nowMs = Date.parse('2026-12-26T06:13:53Z'); // 2026-12-25 22:13 PST

  // Live window helper boundaries (±36h around UTC noon)
  assert.equal(isFlightDateWithinLiveWindow('2026-12-25', nowMs), true);
  assert.equal(isFlightDateWithinLiveWindow('2026-12-26', nowMs), true);
  assert.equal(isFlightDateWithinLiveWindow('2026-12-27', nowMs), true);
  assert.equal(isFlightDateWithinLiveWindow('2026-12-28', nowMs), false);
  assert.equal(isFlightDateWithinLiveWindow('2027-01-15', nowMs), false);
  assert.equal(isFlightDateWithinLiveWindow('2026-12-23', nowMs), false);
  assert.equal(isFlightDateWithinLiveWindow(undefined, nowMs), true);

  const liveSfoActivity = classifyAirportAircraft(
    [
      {
        hex: 'a14300',
        flight: 'AAL1430 ',
        r: 'N172US',
        lat: 37.611,
        lon: -122.377,
        alt_baro: 'ground',
        baro_rate: 0,
        gs: 11,
        track: 24,
        t: 'A321',
        category: 'A3',
      },
      {
        hex: 'a21800',
        flight: 'UAL2180 ',
        r: 'N77518',
        lat: 37.68,
        lon: -122.45,
        alt_baro: 9175,
        baro_rate: 1800,
        gs: 280,
        track: 300,
        t: 'B738',
        category: 'A3',
      },
    ],
    sfo
  );

  const todayWeather = {
    current: { time: '2026-12-25T22:00', tempC: 11, weatherCode: 3, windKt: 9, gustKt: 11, windDirDeg: 290, visibilityM: 16000 },
    hourly: [
      { time: '2026-12-25T22:00', tempC: 11, precipProb: 10, weatherCode: 3, windKt: 9, gustKt: 11, windDirDeg: 290, visibilityM: 16000 },
    ],
    sunsets: ['2026-12-25T16:56'],
  };

  // 1. AA1430 saved for 2027-01-15 must ignore live SFO taxiing AA1430, stale liveAdsb, stale AirLabs schedule, GPS, and NOW weather
  const futureAa1430 = {
    id: 'flt_AA1430_2027-01-15',
    flightCode: 'AA1430',
    icaoCode: 'AAL1430',
    airlineName: 'American Airlines',
    isUnited: false,
    date: '2027-01-15',
    origin: sfo,
    destination: mia,
    departureIso: '2026-12-25T22:30:00Z',
    arrivalIso: '2026-12-26T04:15:00Z',
    schedule: {
      provider: 'airlabs',
      status: 'en-route',
      registration: 'N172US',
      aircraftType: 'A321',
      departureTime: '2026-12-25T22:30:00Z',
      arrivalTime: '2026-12-26T04:15:00Z',
    },
    liveAdsb: {
      hex: 'a14300',
      callsign: 'AAL1430',
      registration: 'N172US',
      aircraftType: 'A321',
      phase: 'taxiing',
      lat: 37.611,
      lon: -122.377,
      altFt: 0,
      groundSpeedKt: 11,
      onGround: true,
      updatedAt: new Date(nowMs).toISOString(),
    },
  };
  const futureAaVm = buildFlightDetailViewModel(
    futureAa1430,
    {
      airportActivity: liveSfoActivity,
      airportUpdatedAt: new Date(nowMs).toISOString(),
      gpsFix: { lat: 37.62, lon: -122.38, altFt: 15, groundSpeedKt: 0, updatedAt: new Date(nowMs).toISOString() },
      gpsWatchActive: true,
      destinationWeatherByIata: { MIA: { data: todayWeather, loading: false } },
    },
    nowMs
  );
  assert.equal(futureAaVm.position, null, 'Future AA1430 must stay in Standby with no live/GPS position');
  assert.equal(futureAaVm.displayStatus, 'Tracked', 'Future AA1430 must never render Taxiing/en-route');
  assert.equal(futureAaVm.verticalRateFpm, null);
  assert.equal(futureAaVm.aircraftType, null);
  assert.equal(futureAaVm.schedule, null, 'Stale AirLabs schedule must be stripped on future flight');
  assert.equal(futureAaVm.route.departureIso, null);
  assert.equal(futureAaVm.route.arrivalIso, null);
  assert.equal(futureAaVm.inflightTools.gpsActive, false);
  assert.equal(futureAaVm.briefing.airframe.clockLabel, 'ACFT');
  assert.equal(futureAaVm.briefing.airframe.regLabel, 'SCHED');
  assert.equal(futureAaVm.briefing.weather.clockLabel, 'SCHED');
  assert.equal(futureAaVm.briefing.weather.available, false);
  assert.equal(futureAaVm.briefing.weather.tempDisplay, '—');
  assert.equal(futureAaVm.briefing.weather.cond, 'Forecast pending');

  // 2. UA2180 saved for 2027-01-15 must ignore climbing SFO UA2180 (9,175 ft) and global United Wi-Fi telemetry
  const futureUa2180Vm = buildFlightDetailViewModel(
    {
      id: 'flt_UA2180_2027-01-15',
      flightCode: 'UA2180',
      icaoCode: 'UAL2180',
      airlineName: 'United Airlines',
      isUnited: true,
      date: '2027-01-15',
      origin: sfo,
      destination: mia,
    },
    {
      airportActivity: liveSfoActivity,
      airportUpdatedAt: new Date(nowMs).toISOString(),
      lastUnitedTelemetry: {
        flightCode: 'UA2180',
        lat: 39.2,
        lon: -110.4,
        altFt: 35000,
        capturedAt: new Date(nowMs).toISOString(),
      },
    },
    nowMs
  );
  assert.equal(futureUa2180Vm.position, null);
  assert.equal(futureUa2180Vm.displayStatus, 'Tracked');
  assert.equal(futureUa2180Vm.briefing.airframe.regLabel, 'SCHED');

  // Verify per-flight unitedTelemetryByFlight on today's ID never bleeds onto a future date's ID
  const futureUaCrossDateVm = buildFlightDetailViewModel(
    {
      id: 'flt_UA2180_2027-01-15',
      flightCode: 'UA2180',
      isUnited: true,
      date: '2027-01-15',
      origin: sfo,
      destination: mia,
    },
    {
      unitedTelemetryByFlight: {
        'flt_UA2180_2026-12-25': {
          flightCode: 'UA2180',
          lat: 39.2,
          lon: -110.4,
          altFt: 35000,
          capturedAt: new Date(nowMs).toISOString(),
        },
      },
    },
    nowMs
  );
  assert.equal(futureUaCrossDateVm.position, null);

  // 3. DL400 saved for 2026-12-28 (2-3 days away) must NOT render LIVE badge or NOW 32°F current weather
  const freezingTodayWx = {
    current: { time: '2026-12-25T22:00', tempC: 0, weatherCode: 3, windKt: 8, gustKt: 10, windDirDeg: 350 },
    hourly: [],
    sunsets: ['2026-12-25T17:34'],
  };
  const dl400Vm = buildFlightDetailViewModel(
    {
      id: 'flt_DL400_2026-12-28',
      flightCode: 'DL400',
      icaoCode: 'DAL400',
      date: '2026-12-28',
      origin: sfo,
      destination: atl,
    },
    {
      destinationWeatherByIata: { ATL: { data: freezingTodayWx, loading: false } },
    },
    nowMs
  );
  assert.equal(dl400Vm.briefing.airframe.regLabel, 'SCHED');
  assert.equal(dl400Vm.briefing.weather.clockLabel, 'SCHED');
  assert.equal(dl400Vm.briefing.weather.tempDisplay, '—');
  assert.equal(dl400Vm.briefing.weather.cond, 'Forecast pending');
  assert.equal(dl400Vm.briefing.weather.available, false);
  assert.equal(
    interpretArrivalWeather(freezingTodayWx, null, 'America/New_York', 'F', { allowCurrentFallback: false }),
    null
  );

  // 4. Future date-scoped AviationStack schedule with matching arrival hourly forecast is preserved cleanly
  const forecastWx = {
    current: { time: '2026-12-25T22:00', tempC: 0, weatherCode: 3 },
    hourly: [
      { time: '2026-12-28T16:00', tempC: 12, precipProb: 15, weatherCode: 0, windKt: 7, gustKt: 10, windDirDeg: 220, visibilityM: 16000 },
    ],
    sunsets: ['2026-12-28T17:36'],
  };
  const schedFutureVm = buildFlightDetailViewModel(
    {
      id: 'flt_DL400_2026-12-28',
      flightCode: 'DL400',
      date: '2026-12-28',
      origin: sfo,
      destination: atl,
      departureIso: '2026-12-28T16:00:00Z',
      arrivalIso: '2026-12-28T21:10:00Z', // 16:10 EST
      schedule: { provider: 'aviationstack', status: 'scheduled', aircraftType: 'B752' },
    },
    { destinationWeatherByIata: { ATL: { data: forecastWx, loading: false } } },
    nowMs
  );
  assert.equal(schedFutureVm.schedule.provider, 'aviationstack');
  assert.equal(schedFutureVm.displayStatus, 'scheduled');
  assert.equal(schedFutureVm.position.source, 'ESTIMATED');
  assert.equal(schedFutureVm.position.sourceLabel, 'Scheduled');
  assert.equal(schedFutureVm.briefing.airframe.regLabel, 'B752');
  assert.equal(schedFutureVm.briefing.weather.clockLabel, '16:10');
  assert.equal(schedFutureVm.briefing.weather.tempDisplay, '54°F');

  // 5. Future flight with unknown destination uses STANDBY / SCHED (never LIVE)
  const futureNoDestVm = buildFlightDetailViewModel(
    {
      id: 'flt_ZZ999_2027-01-15',
      flightCode: 'ZZ999',
      date: '2027-01-15',
      origin: null,
      destination: null,
    },
    { airportActivity: liveSfoActivity },
    nowMs
  );
  assert.equal(futureNoDestVm.simplifiedRoute.originIata, 'SCHED');
  assert.equal(futureNoDestVm.simplifiedRoute.anchorLabel, 'SCHEDULED');
  assert.equal(futureNoDestVm.simplifiedRoute.statusPillLabel, 'STANDBY');
  assert.equal(futureNoDestVm.simplifiedRoute.isScheduled, true);
  assert.equal(futureNoDestVm.simplifiedRoute.airframeReg, 'SCHED');
  assert.equal(futureNoDestVm.simplifiedRoute.telemetryLine, 'Scheduled · Standby');

  // 6. Control: same-day AA1430 (2026-12-25) STILL matches live SFO ADS-B radar
  const todayAaVm = buildFlightDetailViewModel(
    {
      id: 'flt_AA1430_2026-12-25',
      flightCode: 'AA1430',
      icaoCode: 'AAL1430',
      date: '2026-12-25',
      origin: sfo,
      destination: mia,
    },
    { airportActivity: liveSfoActivity, airportUpdatedAt: new Date(nowMs).toISOString() },
    nowMs
  );
  assert.equal(todayAaVm.position.source, 'LIVE_ADSB');
  assert.equal(todayAaVm.displayStatus, 'Taxiing');
  assert.equal(todayAaVm.briefing.airframe.clockLabel, 'TAXI');
  assert.equal(todayAaVm.briefing.airframe.regLabel, 'N172US');
});

test('QA-005 regression: handed-off SFO departures dequeue from DEP bay but stay preserved in overflight for Quick Watch, map, and selection', () => {
  const sfo = findAirportByCode('SFO');
  const airborneSeenMap = new Map();
  const baseNow = Date.parse('2026-12-25T22:00:00Z');

  // UA2180 already climbing past tower limits (9,175 ft, 14.8 NM) inside SFO 25 NM feed;
  // UA1947 just lifted off (900 ft, 1.1 NM) still inside tower retention window;
  // DL1421 taxiing for departure.
  const airportActivity = {
    takingOff: [
      {
        hex: 'a1c9f0',
        callsign: 'UAL2180',
        iataCode: 'UA2180',
        icaoCode: 'UAL2180',
        airlineName: 'United Airlines',
        isUnited: true,
        isCommercial: true,
        phase: 'taking_off',
        onGround: false,
        altFt: 9175,
        groundSpeedKt: 286,
        verticalRateFpm: 2400,
        headingDeg: 284,
        distanceNm: 14.8,
        lat: 37.672,
        lon: -122.681,
      },
      {
        hex: 'b2d8e1',
        callsign: 'UAL1947',
        iataCode: 'UA1947',
        icaoCode: 'UAL1947',
        airlineName: 'United Airlines',
        isUnited: true,
        isCommercial: true,
        phase: 'taking_off',
        onGround: false,
        altFt: 900,
        groundSpeedKt: 162,
        verticalRateFpm: 2100,
        headingDeg: 283,
        distanceNm: 1.1,
        lat: 37.624,
        lon: -122.401,
      },
    ],
    taxiing: [
      {
        hex: 'c3e7d2',
        callsign: 'DAL1421',
        iataCode: 'DL1421',
        icaoCode: 'DAL1421',
        airlineName: 'Delta Air Lines',
        isCommercial: true,
        phase: 'taxiing',
        onGround: true,
        altFt: 0,
        groundSpeedKt: 9,
        headingDeg: 282,
        distanceNm: 0.4,
        lat: 37.616,
        lon: -122.382,
      },
    ],
    approaching: [],
    ground: [],
    overflight: [
      // Duplicate copy already present in overflight must be deduplicated cleanly
      {
        hex: 'a1c9f0',
        callsign: 'UAL2180',
        iataCode: 'UA2180',
        icaoCode: 'UAL2180',
        isCommercial: true,
        phase: 'taking_off',
        altFt: 9175,
        distanceNm: 14.8,
      },
    ],
    counts: { takingOff: 2, taxiing: 1, approaching: 0, ground: 0, overflight: 1, active: 3, total: 4 },
  };

  // t=0: UA2180 immediately hands off from DEP Queue bay, UA1947 stays in DEP Queue for 10s
  const vmT0 = buildAirportViewModel(
    {
      primaryAirport: sfo,
      airportActivity,
      activityFilter: 'queue_dep',
      watchedFlightCode: 'UA2180',
      selectedStripCallsign: 'UA2180',
      airborneSeenMap,
      settings: { commercialOnly: true },
    },
    baseNow
  );

  // DEP Queue strip bay MUST dequeue UA2180 and keep only UA1947 + DL1421
  assert.deepEqual(
    vmT0.rows.map((r) => r.callsign),
    ['UA1947', 'DL1421']
  );
  assert.equal(vmT0.enrichedActivity.counts.takingOff, 1);

  // Handed-off UA2180 MUST be preserved once (deduplicated) in enrichedActivity.overflight with taking_off phase intact
  const overflightUa2180 = vmT0.enrichedActivity.overflight.filter((a) => a.hex === 'a1c9f0');
  assert.equal(overflightUa2180.length, 1);
  assert.equal(overflightUa2180[0].phase, 'taking_off');
  assert.equal(overflightUa2180[0].altFt, 9175);
  assert.equal(vmT0.enrichedActivity.counts.overflight, 1);
  assert.equal(vmT0.enrichedActivity.counts.total, 3);

  // Selection resolution keeps UA2180 selected (does not return null or wipe previewFlight / disable Route tab)
  const resolvedT0 = resolveSelectedAirportAircraft(vmT0.enrichedActivity, 'UA2180');
  assert.equal(resolvedT0?.hex, 'a1c9f0');
  assert.equal(resolvedT0?.altFt, 9175);

  // Map radar keeps UA2180 visible when watched or selected (even across a different runway filter),
  // while hiding handed-off departures that are neither watched nor selected
  const visiblePinned = getVisibleRadarAircraft(vmT0.enrichedActivity, {
    includeParked: false,
    watchedCodes: ['UA2180', 'UAL2180'],
    selectedCodes: ['UA2180'],
    selectedRunway: '28L',
  });
  assert.equal(visiblePinned.some((a) => a.hex === 'a1c9f0'), true);

  const visibleUnpinned = getVisibleRadarAircraft(vmT0.enrichedActivity, {
    includeParked: false,
    watchedCodes: [],
    selectedCodes: [],
  });
  assert.equal(visibleUnpinned.some((a) => a.hex === 'a1c9f0'), false);

  // t=+11s: UA1947 expires past 10s tower window — leaves DEP Queue bay, moves into overflight, remains trackable!
  const vmT11 = buildAirportViewModel(
    {
      primaryAirport: sfo,
      airportActivity: { ...airportActivity, overflight: [] },
      activityFilter: 'queue_dep',
      watchedFlightCode: 'UA1947',
      selectedStripCallsign: 'UA1947',
      airborneSeenMap,
      settings: { commercialOnly: true },
    },
    baseNow + 11_000
  );
  assert.deepEqual(
    vmT11.rows.map((r) => r.callsign),
    ['DL1421']
  );
  assert.equal(vmT11.enrichedActivity.counts.takingOff, 0);
  assert.equal(vmT11.enrichedActivity.counts.overflight, 2);
  assert.equal(vmT11.enrichedActivity.counts.total, 3);
  assert.equal(resolveSelectedAirportAircraft(vmT11.enrichedActivity, 'UA1947')?.hex, 'b2d8e1');
  assert.equal(resolveSelectedAirportAircraft(vmT11.enrichedActivity, 'UA2180')?.hex, 'a1c9f0');
  assert.equal(
    getVisibleRadarAircraft(vmT11.enrichedActivity, {
      includeParked: false,
      watchedCodes: ['UA1947'],
      selectedCodes: ['UA1947'],
    }).some((a) => a.hex === 'b2d8e1'),
    true
  );

  // Once the flight actually leaves the 25 NM feed completely, selection resolves to null cleanly
  const goneActivity = {
    ...airportActivity,
    takingOff: [],
    overflight: [],
    counts: { takingOff: 0, taxiing: 1, approaching: 0, ground: 0, overflight: 0, active: 1, total: 1 },
  };
  const vmGone = buildAirportViewModel(
    {
      primaryAirport: sfo,
      airportActivity: goneActivity,
      activityFilter: 'queue_dep',
      watchedFlightCode: 'UA2180',
      selectedStripCallsign: 'UA2180',
      airborneSeenMap,
      settings: { commercialOnly: true },
    },
    baseNow + 12_000
  );
  assert.equal(resolveSelectedAirportAircraft(vmGone.enrichedActivity, 'UA2180'), null);
});

test('QA-006: preview flights on Route tab refresh live ADS-B telemetry past 5m and prefer fresher fixes over frozen Airport snapshots', () => {
  const sfo = findAirportByCode('SFO');
  const ewr = findAirportByCode('EWR');
  const t0 = Date.parse('2026-12-25T20:00:00Z');
  const isoAt = (offsetSec) => new Date(t0 + offsetSec * 1000).toISOString();

  // 1. Initial tap-time preview snapshot at SFO (taxiing)
  const tapSnapshot = {
    hex: 'a1b2c3',
    callsign: 'UAL1947',
    iataCode: 'UA1947',
    icaoCode: 'UAL1947',
    lat: 37.618,
    lon: -122.382,
    altFt: 0,
    groundSpeedKt: 12,
    verticalRateFpm: 0,
    headingDeg: 284,
    onGround: true,
    phase: 'taxiing',
    updatedAt: isoAt(0),
  };

  const initialPreview = {
    id: 'preview_UA1947_2026-12-25',
    isTemporaryPreview: true,
    source: 'airport_preview',
    flightCode: 'UA1947',
    icaoCode: 'UAL1947',
    airlineName: 'United Airlines',
    isUnited: true,
    date: '2026-12-25',
    origin: sfo,
    destination: null,
    liveAdsb: tapSnapshot,
  };

  // Fresh right after tap -> skip redundant lookup
  assert.equal(
    shouldRefreshRouteTelemetry(initialPreview, { nowMs: t0 + 15_000 }),
    false
  );
  // Skip if initial preview lookup for the same flight is still in flight
  assert.equal(
    shouldRefreshRouteTelemetry(initialPreview, {
      routeLookupInFlight: true,
      routeLookupFlightId: initialPreview.id,
      nowMs: t0 + ROUTE_LIVE_REFRESH_MS + 1000,
    }),
    false
  );
  // Skip offline, throttled, or outside ±1 day live window
  assert.equal(
    shouldRefreshRouteTelemetry(initialPreview, {
      isOnline: false,
      nowMs: t0 + ROUTE_LIVE_REFRESH_MS + 1000,
    }),
    false
  );
  assert.equal(
    shouldRefreshRouteTelemetry(initialPreview, {
      routeRefreshAtByFlightId: { [initialPreview.id]: t0 + 60_000 },
      nowMs: t0 + ROUTE_LIVE_REFRESH_MS + 1000,
    }),
    false
  );
  assert.equal(
    shouldRefreshRouteTelemetry(
      { ...initialPreview, date: '2027-01-15', liveAdsb: null },
      { nowMs: t0 + ROUTE_LIVE_REFRESH_MS + 1000 }
    ),
    false
  );
  // At >=90s, temporary preview MUST qualify for live refresh (exact QA-006 fix!)
  assert.equal(
    shouldRefreshRouteTelemetry(initialPreview, {
      nowMs: t0 + ROUTE_LIVE_REFRESH_MS,
    }),
    true
  );

  // 2. Frozen Airport activity stays stuck at t=0s taxiing while Route tab refreshes live ADS-B
  const frozenAirportActivity = {
    airport: sfo,
    takingOff: [],
    taxiing: [tapSnapshot],
    approaching: [],
    ground: [],
    overflight: [],
    counts: { takingOff: 0, taxiing: 1, approaching: 0, ground: 0, overflight: 0, active: 1, total: 1 },
  };

  // Refresh #1 at t=+95s: aircraft still taxiing (raw /api/flight-lookup response omits phase)
  const freshTaxiRaw = {
    hex: 'a1b2c3',
    callsign: 'UAL1947',
    lat: 37.615,
    lon: -122.362,
    altFt: 0,
    groundSpeedKt: 18,
    verticalRateFpm: 0,
    headingDeg: 284,
    onGround: true,
    updatedAt: isoAt(95),
  };
  const refreshedAt95 = mergeRefreshedRouteFlight(initialPreview, {
    flightCode: 'UA1947',
    origin: null,
    destination: ewr,
    liveAdsb: freshTaxiRaw,
  });
  assert.equal(freshTaxiRaw.phase, undefined, 'mergeRefreshedRouteFlight must not mutate freshFlight.liveAdsb');
  assert.equal(refreshedAt95.id, initialPreview.id);
  assert.equal(refreshedAt95.isTemporaryPreview, true);
  assert.equal(refreshedAt95.source, 'airport_preview');
  assert.equal(refreshedAt95.origin.iata, 'SFO', 'Inferred origin SFO must be preserved when lookup returns null origin');
  assert.equal(refreshedAt95.destination.iata, 'EWR');
  assert.equal(refreshedAt95.liveAdsb.phase, 'taxiing');

  // Refresh #2 at t=+190s: aircraft took off and is climbing past 2,400 ft out of SFO
  const freshClimbRaw = {
    hex: 'a1b2c3',
    callsign: 'UAL1947',
    lat: 37.655,
    lon: -122.445,
    altFt: 2400,
    groundSpeedKt: 215,
    verticalRateFpm: 2100,
    headingDeg: 285,
    onGround: false,
    updatedAt: isoAt(190),
  };
  const refreshedAt190 = mergeRefreshedRouteFlight(refreshedAt95, {
    flightCode: 'UA1947',
    origin: sfo,
    destination: ewr,
    liveAdsb: freshClimbRaw,
  });
  assert.equal(refreshedAt190.liveAdsb.phase, 'taking_off');

  // View model at t=+360s (6 min — PAST FRESH_LIVE_MS=5m from initial t=0s tap!)
  // MUST keep plane live on map with climbing telemetry instead of dropping to Standby
  const vmAt360 = buildFlightDetailViewModel(
    refreshedAt190,
    {
      airportActivity: frozenAirportActivity,
      airportUpdatedAt: isoAt(0),
      localTimeZone: 'America/Los_Angeles',
    },
    t0 + 360_000
  );
  assert.equal(vmAt360.isTemporaryPreview, true);
  assert.equal(vmAt360.position?.source, 'LIVE_ADSB');
  assert.equal(vmAt360.position?.altFt, 2400);
  assert.equal(vmAt360.position?.groundSpeedKt, 215);
  assert.equal(vmAt360.displayStatus, 'Departing');
  assert.equal(vmAt360.briefing?.airframe.clockLabel, 'DEP');

  // 3. Control: when Airport polling IS newer than flight.liveAdsb, Airport snapshot still wins
  const vmNewerAirport = buildFlightDetailViewModel(
    initialPreview,
    {
      airportActivity: {
        ...frozenAirportActivity,
        taxiing: [],
        takingOff: [
          {
            ...freshClimbRaw,
            iataCode: 'UA1947',
            icaoCode: 'UAL1947',
            altFt: 3200,
            phase: 'taking_off',
            updatedAt: isoAt(200),
          },
        ],
      },
      airportUpdatedAt: isoAt(200),
      localTimeZone: 'America/Los_Angeles',
    },
    t0 + 210_000
  );
  assert.equal(vmNewerAirport.position?.altFt, 3200);
  assert.equal(vmNewerAirport.displayStatus, 'Departing');

  // 4. Authoritative empty Route refresh clears stale liveAdsb and suppresses pre-refresh frozen Airport fix
  const clearedPreview = mergeRefreshedRouteFlight(refreshedAt190, {
    flightCode: 'UA1947',
    origin: sfo,
    destination: ewr,
    liveAdsb: null,
  });
  assert.equal(clearedPreview.liveAdsb, null);
  const vmCleared = buildFlightDetailViewModel(
    clearedPreview,
    {
      airportActivity: frozenAirportActivity,
      airportUpdatedAt: isoAt(0),
      routeAdsbClearedAtByFlightId: { [clearedPreview.id]: t0 + 280_000 },
      localTimeZone: 'America/Los_Angeles',
    },
    t0 + 285_000
  );
  assert.equal(vmCleared.position, null);

  // 5. resolveLiveAdsbPhase handles cruise, approach, and no-airport surface fallbacks cleanly
  assert.equal(
    resolveLiveAdsbPhase(
      { lat: 40.2, lon: -105.0, altFt: 35000, groundSpeedKt: 465, verticalRateFpm: 0, onGround: false },
      sfo,
      ewr
    ),
    'overflight'
  );
  assert.equal(
    resolveLiveAdsbPhase(
      { lat: ewr.lat - 0.08, lon: ewr.lon - 0.08, altFt: 2500, groundSpeedKt: 165, verticalRateFpm: -750, headingDeg: 45, onGround: false },
      sfo,
      ewr
    ),
    'approaching'
  );
  assert.equal(resolveLiveAdsbPhase({ onGround: true, groundSpeedKt: 11 }, null, null), 'taxiing');
  assert.equal(resolveLiveAdsbPhase({ onGround: true, groundSpeedKt: 0 }, null, null), 'ground');
  assert.equal(resolveLiveAdsbPhase({ phase: 'taking_off', onGround: false }, sfo, ewr), 'taking_off');
});

test('QA-007: taxiing/ground SFO flight with rejected stale route (WN3296 BWI->PVD) anchors SFO origin and never shows Airborne radar track', () => {
  const bwi = findAirportByCode('BWI') || {
    iata: 'BWI',
    icao: 'KBWI',
    name: 'Baltimore/Washington',
    city: 'Baltimore',
    country: 'US',
    lat: 39.1754,
    lon: -76.6683,
  };
  const pvd = findAirportByCode('PVD') || {
    iata: 'PVD',
    icao: 'KPVD',
    name: 'Rhode Island T. F. Green',
    city: 'Providence',
    country: 'US',
    lat: 41.724,
    lon: -71.4282,
  };
  const nowMs = Date.parse('2026-12-25T22:00:00Z');

  // 1. preview=1 sets liveAdsb=null; taxiing and ground contexts at SFO must still anchor origin=SFO
  for (const phase of ['taxiing', 'ground']) {
    const resolved = resolveAuthoritativeRoute({
      staticRoute: { provider: 'adsbdb.com', origin: bwi, destination: pvd },
      schedule: null,
      liveAdsb: null,
      context: { airportIata: 'SFO', phase },
    });
    assert.equal(resolved.routeStatus, 'stale_rejected', `Expected stale_rejected for phase=${phase}`);
    assert.equal(resolved.rejectedRoute, 'BWI → PVD');
    assert.equal(resolved.origin?.iata, 'SFO', `Expected origin SFO anchored for phase=${phase} with liveAdsb=null`);
    assert.equal(resolved.destination, null);
  }

  // 2. Partial liveAdsb without coords (onGround: true) still anchors SFO when context is empty
  const partialGround = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: bwi, destination: pvd },
    schedule: null,
    liveAdsb: { onGround: true },
    context: { airportIata: 'SFO' },
  });
  assert.equal(partialGround.routeStatus, 'stale_rejected');
  assert.equal(partialGround.origin?.iata, 'SFO');
  assert.equal(partialGround.destination, null);

  // 3. End-to-end WN3296 Route view model after stale BWI->PVD rejection
  const resolvedWn3296 = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: bwi, destination: pvd },
    schedule: null,
    liveAdsb: null,
    context: { airportIata: 'SFO', phase: 'taxiing' },
  });
  const wn3296Vm = buildFlightDetailViewModel(
    {
      id: 'preview_WN3296_2026-12-25',
      flightCode: 'WN3296',
      icaoCode: 'SWA3296',
      airlineName: 'Southwest Airlines',
      date: '2026-12-25',
      origin: resolvedWn3296.origin,
      destination: resolvedWn3296.destination,
      routeStatus: resolvedWn3296.routeStatus,
      routeNote: resolvedWn3296.routeNote,
      rejectedRoute: resolvedWn3296.rejectedRoute,
      isTemporaryPreview: true,
      liveAdsb: {
        hex: 'a32960',
        callsign: 'SWA3296',
        lat: 37.618,
        lon: -122.382,
        altFt: 0,
        groundSpeedKt: 12,
        headingDeg: 208,
        aircraftType: 'B738',
        phase: 'taxiing',
        onGround: true,
        updatedAt: new Date(nowMs).toISOString(),
      },
    },
    { settings: { airlabsKey: '' }, runtimeConfig: { hasServerScheduleKeys: false } },
    nowMs
  );
  assert.equal(wn3296Vm.hasKnownDestination, false);
  assert.equal(wn3296Vm.displayStatus, 'Taxiing');
  assert.equal(wn3296Vm.simplifiedRoute.originIata, 'SFO');
  assert.equal(wn3296Vm.simplifiedRoute.originCity, 'San Francisco');
  assert.equal(wn3296Vm.simplifiedRoute.anchorLabel, 'DEPARTING');
  assert.equal(wn3296Vm.simplifiedRoute.telemetryLine, 'HDG 208° SW · At airfield');
  assert.equal(wn3296Vm.simplifiedRoute.reasonNote, 'Ignored stale inbound route (BWI → PVD).');
  assert.equal(formatRouteHeaderLabel(wn3296Vm), 'from SFO');

  // 4. Defense-in-depth: even if origin is null on the ground, never emit "Airborne radar track"
  const noOriginTaxi = buildSimplifiedRouteViewModel({
    flight: {
      flightCode: 'WN3296',
      date: '2026-12-25',
      origin: null,
      destination: null,
      liveAdsb: { phase: 'taxiing', onGround: true, headingDeg: 208 },
    },
    position: { source: 'LIVE_ADSB', headingDeg: 208 },
    nowMs,
  });
  assert.equal(noOriginTaxi.originIata, 'LIVE');
  assert.equal(noOriginTaxi.originCity, 'Ground taxi track');
  assert.equal(noOriginTaxi.anchorLabel, 'DEPARTING');

  const noOriginParked = buildSimplifiedRouteViewModel({
    flight: {
      flightCode: 'WN3296',
      date: '2026-12-25',
      origin: null,
      destination: null,
      liveAdsb: { phase: 'ground', onGround: true, headingDeg: 90 },
    },
    position: { source: 'LIVE_ADSB', headingDeg: 90 },
    nowMs,
  });
  assert.equal(noOriginParked.originCity, 'On-ground radar track');
  assert.equal(noOriginParked.anchorLabel, 'ON GROUND');

  const noOriginAirborne = buildSimplifiedRouteViewModel({
    flight: {
      flightCode: 'WN3296',
      date: '2026-12-25',
      origin: null,
      destination: null,
      liveAdsb: { phase: 'overflight', onGround: false, headingDeg: 180 },
    },
    position: { source: 'LIVE_ADSB', headingDeg: 180 },
    nowMs,
  });
  assert.equal(noOriginAirborne.originCity, 'Airborne radar track');
  assert.equal(noOriginAirborne.anchorLabel, 'LIVE TRACK');

  // 5. Shared route header label helper matches every route mode
  assert.equal(formatRouteHeaderLabel(null), '');
  assert.equal(
    formatRouteHeaderLabel({ hasKnownDestination: false, simplifiedRoute: { originIata: 'LIVE', isScheduled: false } }),
    'Live Radar'
  );
  assert.equal(
    formatRouteHeaderLabel({ hasKnownDestination: false, simplifiedRoute: { originIata: 'SCHED', isScheduled: true } }),
    'Scheduled'
  );
  assert.equal(
    formatRouteHeaderLabel({ hasKnownDestination: true, route: { originIata: 'SFO', destIata: 'EWR' } }),
    'SFO → EWR'
  );
});

test('QA-008: Parked (ground) tab ignores active runway filter pills and never shows misleading "active on other runways" message', () => {
  const sfo = findAirportByCode('SFO');
  const parkedAircraft = Array.from({ length: 16 }, (_, idx) => {
    const num = 100 + idx;
    return {
      hex: `p${idx.toString(16).padStart(4, '0')}`,
      flight: `UAL${num} `,
      lat: 37.616 + (idx % 4) * 0.0005,
      lon: -122.386 + Math.floor(idx / 4) * 0.0005,
      alt_baro: 'ground',
      baro_rate: 0,
      gs: 0,
      track: 180,
      t: 'B739',
      category: 'A3',
    };
  });
  const activeRunwayTraffic = [
    { hex: 'd1', flight: 'DAL405  ', lat: 37.638, lon: -122.361, alt_baro: 1200, baro_rate: 2200, gs: 175, track: 15, t: 'A321', category: 'A3' },
    { hex: 'a1', flight: 'JAL1    ', lat: 37.565, lon: -122.230, alt_baro: 2600, baro_rate: -800, gs: 170, track: 284, t: 'B77W', category: 'A5' },
  ];
  const activity = classifyAirportAircraft([...parkedAircraft, ...activeRunwayTraffic], sfo);
  assert.equal(activity.counts.ground, 16);

  // 1. Exact SFO repro: RWY 28L or RWY 01L selected, user switches to Parked (ground)
  for (const rwy of ['28L', '01L']) {
    const parkedVm = buildAirportViewModel({
      primaryAirport: sfo,
      airportActivity: activity,
      activityFilter: 'ground',
      selectedRunway: rwy,
      settings: { commercialOnly: true },
    });
    assert.equal(parkedVm.rows.length, 16, `Expected all 16 parked aircraft visible with selectedRunway=${rwy}`);
    assert.equal(parkedVm.runwaySummary.selectedRunway, 'ALL');
    assert.notEqual(parkedVm.emptyState.kind, 'runway_empty');
    assert.equal(parkedVm.emptyMessage.includes('active on other runways'), false);
  }

  // 2. Arriving taxi / rollout aircraft merged into ground (even with a runwayId) stay visible on Parked
  const activityWithArrivingTaxi = {
    ...activity,
    taxiing: [
      {
        hex: 'arrtaxi1',
        callsign: 'ASA222',
        iataCode: 'AS222',
        icaoCode: 'ASA222',
        phase: 'taxiing',
        isCommercial: true,
        isArrivingTaxi: true,
        runwayId: '28R',
        onGround: true,
        groundSpeedKt: 14,
        distanceNm: 0.3,
        lat: 37.619,
        lon: -122.375,
      },
    ],
  };
  const parkedWithTaxiVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: activityWithArrivingTaxi,
    activityFilter: 'ground',
    selectedRunway: '28L',
    settings: { commercialOnly: true },
  });
  assert.equal(parkedWithTaxiVm.rows.length, 17);
  assert.equal(parkedWithTaxiVm.rows.some((r) => r.callsign === 'AS222'), true);
  assert.equal(parkedWithTaxiVm.runwaySummary.selectedRunway, 'ALL');

  // 3. Parked with only private/GA aircraft and commercialOnly=true reports filtered_commercial, not runway_empty
  const gaOnlyParkedActivity = {
    airport: sfo,
    takingOff: activity.takingOff,
    taxiing: [],
    approaching: activity.approaching,
    overflight: [],
    ground: [
      {
        hex: 'ga01',
        callsign: 'N172SP',
        isCommercial: false,
        phase: 'ground',
        onGround: true,
        groundSpeedKt: 0,
        distanceNm: 0.2,
        lat: 37.617,
        lon: -122.385,
      },
    ],
    counts: { takingOff: activity.takingOff.length, taxiing: 0, approaching: activity.approaching.length, ground: 1, overflight: 0, active: activity.takingOff.length + activity.approaching.length, total: activity.takingOff.length + activity.approaching.length + 1 },
  };
  const gaParkedVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: gaOnlyParkedActivity,
    activityFilter: 'ground',
    selectedRunway: '28L',
    settings: { commercialOnly: true },
  });
  assert.equal(gaParkedVm.rows.length, 0);
  assert.equal(gaParkedVm.emptyState.kind, 'filtered_commercial');
  assert.match(gaParkedVm.emptyMessage, /1 private\/GA hidden/i);

  // 4. Control: DEP and ARR tabs STILL filter strictly by selectedRunway and report runway_empty honestly
  const depFilteredVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: activity,
    activityFilter: 'queue_dep',
    selectedRunway: '28L',
    settings: { commercialOnly: true },
  });
  assert.equal(depFilteredVm.rows.length, 0);
  assert.equal(depFilteredVm.runwaySummary.selectedRunway, '28L');
  assert.equal(depFilteredVm.emptyState.kind, 'runway_empty');
  assert.match(depFilteredVm.emptyMessage, /No flights on RWY 28L right now · 1 active on other runways\./);
});

test('QA-009: calendar paste imports all legs with individual dates/routes, multi-flight events extract all codes, and .ics TZID offsets are preserved', () => {
  // 1. Exact SFO repro (step_30): UA1947 + JL01 on separate lines
  const pasteUaJl = extractFlightsFromPastedText(
    'UA1947 SFO -> EWR 2026-12-28\nJL01 SFO -> HND 2026-12-30'
  );
  assert.equal(pasteUaJl.length, 2);
  assert.deepEqual(
    pasteUaJl.map((f) => ({
      code: f.flightCode,
      origin: f.originIata,
      dest: f.destIata,
      date: f.date,
      source: f.source,
    })),
    [
      { code: 'UA1947', origin: 'SFO', dest: 'EWR', date: '2026-12-28', source: 'calendar_paste' },
      { code: 'JL1', origin: 'SFO', dest: 'HND', date: '2026-12-30', source: 'calendar_paste' },
    ]
  );

  // 2. Exact SFO repro (step_32): DL400 + NH7 on separate lines
  const pasteDlNh = extractFlightsFromPastedText(
    'DL400 SFO -> JFK 2026-12-28\nNH7 SFO -> NRT 2026-12-30'
  );
  assert.deepEqual(
    pasteDlNh.map((f) => ({ code: f.flightCode, origin: f.originIata, dest: f.destIata, date: f.date })),
    [
      { code: 'DL400', origin: 'SFO', dest: 'JFK', date: '2026-12-28' },
      { code: 'NH7', origin: 'SFO', dest: 'NRT', date: '2026-12-30' },
    ]
  );

  // 3. Single-line multi-leg paste + multi-line confirmation with shared preamble PNR
  const pasteSingleLine = extractFlightsFromPastedText(
    'UA1947 SFO -> EWR 2026-12-28; JL01 SFO -> HND 2026-12-30'
  );
  assert.deepEqual(
    pasteSingleLine.map((f) => [f.flightCode, f.originIata, f.destIata, f.date]),
    [
      ['UA1947', 'SFO', 'EWR', '2026-12-28'],
      ['JL1', 'SFO', 'HND', '2026-12-30'],
    ]
  );

  const pasteSharedPnr = extractFlightsFromPastedText(
    [
      'Confirmation: ABC123',
      'Flight UA1947',
      'SFO -> EWR',
      '2026-12-28',
      'Flight JL01',
      'SFO -> HND',
      '2026-12-30',
    ].join('\n')
  );
  assert.deepEqual(
    pasteSharedPnr.map((f) => [f.flightCode, f.originIata, f.destIata, f.date, f.confirmationCode]),
    [
      ['UA1947', 'SFO', 'EWR', '2026-12-28', 'ABC123'],
      ['JL1', 'SFO', 'HND', '2026-12-30', 'ABC123'],
    ]
  );

  // Same flight code on two different dates in a single line stays distinct
  const pasteRoundTripSameCode = extractFlightsFromPastedText(
    'UA1947 SFO -> EWR 2026-12-28, UA1947 EWR -> SFO 2027-01-03'
  );
  assert.deepEqual(
    pasteRoundTripSameCode.map((f) => [f.flightCode, f.originIata, f.destIata, f.date]),
    [
      ['UA1947', 'SFO', 'EWR', '2026-12-28'],
      ['UA1947', 'EWR', 'SFO', '2027-01-03'],
    ]
  );

  // Repeated mention of the same flight code on one line still yields 1 leg
  const pasteRepeatedCode = extractFlightsFromPastedText(
    'UA1947 (UA 1947) SFO -> EWR 2026-12-28'
  );
  assert.equal(pasteRepeatedCode.length, 1);
  assert.equal(pasteRepeatedCode[0].flightCode, 'UA1947');
  assert.equal(pasteRepeatedCode[0].originIata, 'SFO');
  assert.equal(pasteRepeatedCode[0].destIata, 'EWR');

  // 4. Multi-flight single calendar event extracts all legs with per-leg routes (no cross-contamination)
  const multiEvent = extractFlightsFromCalendarEvents([
    {
      id: 'ev_multi_1',
      summary: 'UA1947 & JL01',
      description: 'UA1947 SFO -> EWR\nJL01 SFO -> HND\nConfirmation: ZZZ999',
      start: { dateTime: '2026-12-28T13:00:00-08:00' },
      end: { dateTime: '2026-12-29T17:00:00+09:00' },
    },
  ]);
  assert.deepEqual(
    multiEvent.map((f) => [f.flightCode, f.originIata, f.destIata, f.confirmationCode]),
    [
      ['UA1947', 'SFO', 'EWR', 'ZZZ999'],
      ['JL1', 'SFO', 'HND', 'ZZZ999'],
    ]
  );

  // 5. Exact SFO↔HND .ics TZID regression (eliminates 17h floating timestamp shift)
  const tzidIcs = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:sfo-hnd-tzid',
    'SUMMARY:Flight JL01 SFO -> HND',
    'DTSTART;TZID=America/Los_Angeles:20261228T130000',
    'DTEND;TZID=Asia/Tokyo:20261229T170000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:summer-dst-quoted',
    'SUMMARY:Flight UA1947 SFO -> EWR',
    'DTSTART;VALUE=DATE-TIME;TZID="America/Los_Angeles":20260715T080000',
    'DTEND;TZID="America/New_York":20260715T163000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:dst-fallback-boundary',
    'SUMMARY:Flight DL400 LAX -> JFK',
    'DTSTART;TZID=America/Los_Angeles:20261101T023000',
    'DTEND;TZID=America/New_York:20261101T110000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:unknown-tzid',
    'SUMMARY:Flight NH7 SFO -> NRT',
    'DTSTART;TZID=Invalid/Zone:20261230T110000',
    'DTEND;TZID=Asia/Tokyo:20261231T150000',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const rawEvents = parseIcsToCalendarEvents(tzidIcs);
  assert.equal(rawEvents[0].start.dateTime, '2026-12-28T13:00:00-08:00');
  assert.equal(rawEvents[0].start.timeZone, 'America/Los_Angeles');
  assert.equal(rawEvents[0].end.dateTime, '2026-12-29T17:00:00+09:00');
  assert.equal(rawEvents[0].end.timeZone, 'Asia/Tokyo');

  // Duration must be exactly 11 hours (not 28 hours from floating timestamps!)
  const durationHours =
    (Date.parse(rawEvents[0].end.dateTime) - Date.parse(rawEvents[0].start.dateTime)) / 3600000;
  assert.equal(durationHours, 11);

  // Dead-reckoning midpoint at 2026-12-29T02:30:00Z (5.5h after 21:00Z dep) must be exactly 50%
  const [jlIcs] = extractFlightsFromIcs(tzidIcs, {
    includePast: true,
  }).filter((f) => f.flightCode === 'JL1');
  assert.equal(jlIcs.departureIso, '2026-12-28T13:00:00-08:00');
  assert.equal(jlIcs.arrivalIso, '2026-12-29T17:00:00+09:00');
  assert.equal(jlIcs.date, '2026-12-28');
  const midPos = resolveFlightPosition(
    {
      ...jlIcs,
      origin: findAirportByCode('SFO'),
      destination: findAirportByCode('HND'),
    },
    {},
    Date.parse('2026-12-29T02:30:00Z')
  );
  assert.equal(midPos.progressPct, 50);

  // Quoted + VALUE=DATE-TIME + Summer DST (-07:00 / -04:00)
  assert.equal(rawEvents[1].start.dateTime, '2026-07-15T08:00:00-07:00');
  assert.equal(rawEvents[1].end.dateTime, '2026-07-15T16:30:00-04:00');

  // DST fall-back boundary (2026-11-01 02:30 LA is PST -08:00, not PDT -07:00)
  assert.equal(rawEvents[2].start.dateTime, '2026-11-01T02:30:00-08:00');
  assert.equal(rawEvents[2].end.dateTime, '2026-11-01T11:00:00-05:00');

  // Unknown TZID degrades gracefully to floating timestamp without throwing
  assert.equal(rawEvents[3].start.dateTime, '2026-12-30T11:00:00');
  assert.equal(rawEvents[3].end.dateTime, '2026-12-31T15:00:00+09:00');
});

test('QA-016: calendar paste parses US slash and month-name confirmation dates instead of manual fallback', () => {
  // 1. Exact SFO browser repro: Dec 28, 2026 + 12/30/2026 with stale manual fallback 2027-01-15
  const sfoBrowserRepro = extractFlightsFromPastedText(
    'Dec 28, 2026: UA1947 SFO -> EWR\n12/30/2026 JL01 SFO -> HND',
    '2027-01-15'
  );
  assert.deepEqual(
    sfoBrowserRepro.map((f) => [f.flightCode, f.originIata, f.destIata, f.date]),
    [
      ['UA1947', 'SFO', 'EWR', '2026-12-28'],
      ['JL1', 'SFO', 'HND', '2026-12-30'],
    ]
  );

  // 2. Exact Node R2 Check 5 cases (slash + month-name across year boundary)
  const slashPair = extractFlightsFromPastedText(
    'UA1947 SFO -> EWR 12/28/2026\nJL01 SFO -> HND 12/30/2026',
    '2026-12-25'
  );
  assert.deepEqual(
    slashPair.map((f) => [f.flightCode, f.date]),
    [
      ['UA1947', '2026-12-28'],
      ['JL1', '2026-12-30'],
    ]
  );

  const monthNamePair = extractFlightsFromPastedText(
    'UA1947 SFO -> EWR Dec 28, 2026\nJL01 SFO -> HND Jan 4, 2027',
    '2026-12-25'
  );
  assert.deepEqual(
    monthNamePair.map((f) => [f.flightCode, f.date]),
    [
      ['UA1947', '2026-12-28'],
      ['JL1', '2027-01-04'],
    ]
  );

  // 3. Day-first, full month name, dotted/hyphenated/ordinal, single-digit M/D, and ISO together
  const variantFormats = extractFlightsFromPastedText(
    [
      '28 Dec 2026: UA1947 SFO -> EWR',
      'December 29, 2026: DL400 SFO -> JFK',
      '30-Dec-2026 NH7 SFO -> NRT',
      'Sept. 5th, 2027 AA100 SFO -> LAX',
      '1/4/2027 AS12 SFO -> SEA',
      '2027-02-14 B6615 SFO -> JFK',
    ].join('\n'),
    '2027-01-15'
  );
  assert.deepEqual(
    variantFormats.map((f) => [f.flightCode, f.date]),
    [
      ['UA1947', '2026-12-28'],
      ['DL400', '2026-12-29'],
      ['NH7', '2026-12-30'],
      ['AS12', '2027-01-04'],
      ['B6615', '2027-02-14'],
      ['AA100', '2027-09-05'],
    ]
  );

  // 4. Same flight code on single line split by non-ISO dates + reading-order precedence
  const singleLineRoundTrip = extractFlightsFromPastedText(
    'UA1947 SFO -> EWR Dec 28, 2026, UA1947 EWR -> SFO 1/4/2027',
    '2027-01-15'
  );
  assert.deepEqual(
    singleLineRoundTrip.map((f) => [f.flightCode, f.originIata, f.destIata, f.date]),
    [
      ['UA1947', 'SFO', 'EWR', '2026-12-28'],
      ['UA1947', 'EWR', 'SFO', '2027-01-04'],
    ]
  );

  const preambleReadingOrder = extractFlightsFromPastedText(
    'Trip Dec 28, 2026 (booked 2026-12-20)\nUA1947 SFO -> EWR',
    '2027-01-15'
  );
  assert.equal(preambleReadingOrder[0].date, '2026-12-28');

  // 5. Invalid calendar dates fall back cleanly (never produce impossible ISO dates); leap day accepted
  const invalidThenValid = extractFlightsFromPastedText(
    '2026-02-30 Feb 30, 2026 13/30/2026 28/12/2026 2026/12/30/2026 Dec 28, 2026: UA1947 SFO -> EWR',
    '2027-01-15'
  );
  assert.equal(invalidThenValid[0].date, '2026-12-28');

  const onlyInvalid = extractFlightsFromPastedText(
    'Feb 29, 2026: UA1947 SFO -> EWR',
    '2027-01-15'
  );
  assert.equal(onlyInvalid[0].date, '2027-01-15');

  const leapDay = extractFlightsFromPastedText(
    '02/29/2028 UA1947 SFO -> EWR',
    '2027-01-15'
  );
  assert.equal(leapDay[0].date, '2028-02-29');
});

test('QA-010: arriving taxi-in, holding-short, parked, and ground-vehicle states stay consistent across badge, popup, and ATC strip', () => {
  const sfo = findAirportByCode('SFO');

  // 1. Safe null default
  assert.deepEqual(resolveSurfaceStatus(null), {
    isMovingGround: false,
    isArrivingTaxi: false,
    isHoldingShort: false,
    badgePhase: 'ground',
  });

  // 2. AA1430 arriving taxi-in at 11 kt on RWY 01R (both explicit isArrivingTaxi and inferred speed >= 3 kt)
  const aa1430TaxiIn = {
    hex: 'a0aa14',
    callsign: 'AAL1430',
    iataCode: 'AA1430',
    icaoCode: 'AAL1430',
    airlineName: 'American Airlines',
    aircraftType: 'A321',
    isCommercial: true,
    phase: 'ground',
    onGround: true,
    isArrivingTaxi: true,
    runwayId: '01R',
    groundSpeedKt: 11,
    altFt: 0,
    distanceNm: 0.4,
    lat: 37.619,
    lon: -122.378,
  };
  const aa1430SpeedOnly = { ...aa1430TaxiIn, isArrivingTaxi: false };
  for (const ac of [aa1430TaxiIn, aa1430SpeedOnly]) {
    assert.deepEqual(resolveSurfaceStatus(ac), {
      isMovingGround: true,
      isArrivingTaxi: true,
      isHoldingShort: false,
      badgePhase: 'taxiing',
    });
    const meta = getPhaseBadgeMeta(ac.phase, ac);
    assert.equal(meta.label, 'TAXI IN');
    assert.equal(meta.short, 'TAXI');
    assert.equal(meta.iconKey, 'taxi');
    assert.equal(meta.bg, '#B57614');
    assert.ok(renderPhaseIconSvg(ac.phase, 14, ac).includes('data-phase-icon="taxi"'));

    const popup = createAircraftPopupHtml(ac);
    assert.ok(popup.includes('aria-label="TAXI IN"'));
    assert.ok(popup.includes('RWY 01R'));
    assert.ok(popup.includes('Taxiing In'));
    assert.ok(popup.includes('11 kt'));
    assert.equal(popup.includes('Parked'), false);

    const groundVm = buildAirportViewModel({
      primaryAirport: sfo,
      airportActivity: {
        airport: sfo,
        takingOff: [],
        taxiing: [],
        approaching: [],
        overflight: [],
        ground: [ac],
        counts: { takingOff: 0, taxiing: 0, approaching: 0, ground: 1, overflight: 0, active: 0, total: 1 },
      },
      activityFilter: 'ground',
      settings: { commercialOnly: true },
    });
    assert.equal(groundVm.rows.length, 1);
    assert.equal(groundVm.rows[0].phaseLabel, 'TAXI IN');
    assert.equal(groundVm.rows[0].altText, '11 kt');
    assert.equal(groundVm.rows[0].vrateText, 'Taxiing In');
  }

  // 3. AA1430 holding short on RWY 01L (#2 QUEUE, ~4m wait, 7 kt)
  const aa1430HoldShort = {
    hex: 'a0aa14',
    callsign: 'AAL1430',
    iataCode: 'AA1430',
    icaoCode: 'AAL1430',
    airlineName: 'American Airlines',
    aircraftType: 'A321',
    isCommercial: true,
    phase: 'taxiing',
    onGround: true,
    holdingShort: true,
    runwayId: '01L',
    queuePosition: 2,
    queueLabel: '#2 QUEUE',
    estWaitMin: 4,
    groundSpeedKt: 7,
    altFt: 0,
    distanceNm: 0.3,
    lat: 37.614,
    lon: -122.369,
  };
  assert.deepEqual(resolveSurfaceStatus(aa1430HoldShort), {
    isMovingGround: true,
    isArrivingTaxi: false,
    isHoldingShort: true,
    badgePhase: 'taxiing',
  });
  const holdMeta = getPhaseBadgeMeta(aa1430HoldShort.phase, aa1430HoldShort);
  assert.equal(holdMeta.label, 'HOLD SHORT');
  assert.equal(holdMeta.short, 'HOLD');
  assert.equal(holdMeta.iconKey, 'taxi');
  const holdPopup = createAircraftPopupHtml(aa1430HoldShort);
  assert.ok(holdPopup.includes('aria-label="HOLD SHORT"'));
  assert.ok(holdPopup.includes('RWY 01L'));
  assert.ok(holdPopup.includes('#2 QUEUE'));
  assert.ok(holdPopup.includes('7 kt'));
  const holdNoQueuePopup = createAircraftPopupHtml({ ...aa1430HoldShort, queueLabel: null });
  assert.ok(holdNoQueuePopup.includes('Hold Short'));

  // Holding short without holdingShort flag stays TAXIING
  const regularTaxiMeta = getPhaseBadgeMeta('taxiing', { ...aa1430HoldShort, holdingShort: false });
  assert.equal(regularTaxiMeta.label, 'TAXIING');
  assert.equal(regularTaxiMeta.short, 'TAXI');

  // 4. Parked aircraft (0 kt) and ground vehicle (15 kt) remain PARKED
  const parkedAc = {
    ...aa1430TaxiIn,
    isArrivingTaxi: false,
    groundSpeedKt: 0,
    runwayId: null,
  };
  const groundVehicle = {
    ...aa1430TaxiIn,
    isArrivingTaxi: false,
    isGroundVehicle: true,
    groundSpeedKt: 15,
    runwayId: null,
  };
  for (const ac of [parkedAc, groundVehicle]) {
    assert.equal(resolveSurfaceStatus(ac).isMovingGround, false);
    assert.equal(getPhaseBadgeMeta(ac.phase, ac).label, 'PARKED');
    assert.ok(createAircraftPopupHtml(ac).includes('Parked'));
    assert.ok(renderPhaseIconSvg(ac.phase, 14, ac).includes('data-phase-icon="parked"'));
  }

  // 5. Airborne aircraft with stale isArrivingTaxi flag is never treated as taxiing in
  const airborneStale = { ...aa1430TaxiIn, phase: 'taking_off', onGround: false, altFt: 1200, groundSpeedKt: 170 };
  assert.equal(resolveSurfaceStatus(airborneStale).isArrivingTaxi, false);
  assert.equal(getPhaseBadgeMeta('taking_off', airborneStale).label, 'TAKING OFF');
});

test('QA-011: clamp negative barometric QNH altitudes on SFO short final across normalizer, strips, popups, and chronograph', () => {
  const sfo = findAirportByCode('SFO');

  // 1. clampAltitudeFt boundary values
  assert.equal(clampAltitudeFt(-225), 0);
  assert.equal(clampAltitudeFt(-150), 0);
  assert.equal(clampAltitudeFt(-1), 0);
  assert.equal(clampAltitudeFt(-0.4), 0);
  assert.equal(clampAltitudeFt(0), 0);
  assert.equal(clampAltitudeFt(13), 13);
  assert.equal(clampAltitudeFt(574.6), 575);
  assert.equal(clampAltitudeFt(null), null);
  assert.equal(clampAltitudeFt(undefined), null);
  assert.equal(clampAltitudeFt(''), null);
  assert.equal(clampAltitudeFt(NaN), null);

  // 2. normalizeAdsbAircraft clamps negative alt_baro (UA1509 -150, WN2936 -225) and negative alt_geom fallback
  const ua1509 = normalizeAdsbAircraft({
    hex: 'a15090',
    flight: 'UAL1509 ',
    lat: 37.611,
    lon: -122.349,
    alt_baro: -150,
    alt_geom: -120,
    baro_rate: -700,
    gs: 138,
    track: 284,
    t: 'B739',
    category: 'A3',
  });
  const wn2936 = normalizeAdsbAircraft({
    hex: 'a29360',
    flight: 'SWA2936 ',
    lat: 37.606,
    lon: -122.346,
    alt_baro: -225,
    alt_geom: -190,
    baro_rate: -650,
    gs: 132,
    track: 284,
    t: 'B737',
    category: 'A3',
  });
  const geomFallback = normalizeAdsbAircraft({
    hex: 'a00099',
    flight: 'DAL99   ',
    lat: 37.608,
    lon: -122.348,
    alt_baro: null,
    alt_geom: -80,
    baro_rate: -600,
    gs: 130,
    track: 284,
    t: 'A320',
    category: 'A3',
  });
  assert.equal(ua1509.altFt, 0);
  assert.equal(ua1509.onGround, false);
  assert.equal(wn2936.altFt, 0);
  assert.equal(wn2936.onGround, false);
  assert.equal(geomFallback.altFt, 0);

  // 3. End-to-end SFO classification -> ARR queue strips -> map popup -> chronograph parity
  const activity = classifyAirportAircraft([ua1509, wn2936], sfo);
  assert.equal(activity.approaching.length, 2);

  const arrVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: activity,
    activityFilter: 'queue_arr',
    settings: { commercialOnly: true },
  });
  assert.equal(arrVm.rows.length, 2);
  for (const row of arrVm.rows) {
    assert.equal(row.altText, '0 ft');
    assert.equal(row.altText.includes('-'), false);
  }

  for (const ac of activity.approaching) {
    const popup = createAircraftPopupHtml(ac);
    assert.ok(popup.includes('>0 ft<'));
    assert.equal(popup.includes('-150'), false);
    assert.equal(popup.includes('-225'), false);

    const chrono = renderBiCompaxChronographSvg({
      altFt: ac.altFt,
      groundSpeedKt: ac.groundSpeedKt,
      verticalRateFpm: ac.verticalRateFpm,
    });
    assert.ok(chrono.includes('aria-label="Altitude 0 ft'));
    assert.ok(chrono.includes('>0</text>'));
  }

  // 4. Presenter and popup also clamp raw/unnormalized negative altFt defensively
  const rawNegativeActivity = {
    airport: sfo,
    takingOff: [],
    taxiing: [],
    ground: [],
    overflight: [],
    approaching: [
      { ...ua1509, altFt: -150, phase: 'approaching', distanceNm: 0.8 },
      { ...wn2936, altFt: -225, phase: 'approaching', distanceNm: 0.9 },
    ],
    counts: { takingOff: 0, taxiing: 0, ground: 0, approaching: 2, overflight: 0, active: 2, total: 2 },
  };
  const rawArrVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: rawNegativeActivity,
    activityFilter: 'queue_arr',
    settings: { commercialOnly: true },
  });
  assert.deepEqual(
    rawArrVm.rows.map((r) => r.altText),
    ['0 ft', '0 ft']
  );
  assert.ok(createAircraftPopupHtml(rawNegativeActivity.approaching[0]).includes('>0 ft<'));
  assert.ok(createAircraftPopupHtml(rawNegativeActivity.approaching[1]).includes('>0 ft<'));
  assert.equal(createAircraftPopupHtml(rawNegativeActivity.approaching[0]).includes('-150'), false);
  assert.equal(createAircraftPopupHtml(rawNegativeActivity.approaching[1]).includes('-225'), false);
});

test('QA-012: resolve ICAO BCS3/BCS1 A220 specs (AC761), normalize Avianca El Salvador TAI560->TA560, and keep A223/A221 aliases', () => {
  const sfo = findAirportByCode('SFO');
  const yyz = findAirportByCode('YYZ');
  const nowMs = Date.parse('2026-12-25T20:00:00Z');

  // 1. Official ICAO BCS3/BCS1 designators resolve to A220-300/A220-100 specs
  const bcs3 = lookupAircraftSpecs('bcs3');
  assert.equal(bcs3.code, 'BCS3');
  assert.equal(bcs3.model, 'A220-300');
  assert.equal(bcs3.bodyClass, 'NARROWBODY');
  assert.equal(bcs3.isWidebody, false);
  assert.equal(bcs3.cabinAlt, '7.2k ft cabin');
  assert.equal(bcs3.cruise, 'M0.80');

  const bcs1 = lookupAircraftSpecs('BCS1');
  assert.equal(bcs1.code, 'BCS1');
  assert.equal(bcs1.model, 'A220-100');
  assert.equal(bcs1.bodyClass, 'NARROWBODY');
  assert.equal(bcs1.isWidebody, false);

  // Legacy IATA-style aliases remain intact
  assert.equal(lookupAircraftSpecs('A223').model, 'A220-300');
  assert.equal(lookupAircraftSpecs('A221').model, 'A220-100');

  // AC761 (Air Canada A220-300, type BCS3) route briefing resolves model instead of "Aircraft BCS3"
  const ac761Briefing = buildRouteBriefingViewModel({
    flight: {
      id: 'preview_AC761_2026-12-25',
      flightCode: 'AC761',
      icaoCode: 'ACA761',
      airlineName: 'Air Canada',
      date: '2026-12-25',
      origin: yyz,
      destination: sfo,
      liveAdsb: { aircraftType: 'BCS3', registration: 'C-GJXE' },
    },
    position: { source: 'LIVE_ADSB', progressPct: 80 },
    nowMs,
  });
  assert.equal(ac761Briefing.airframe.model, 'A220-300');
  assert.equal(ac761Briefing.airframe.model.includes('Aircraft BCS3'), false);

  // 2. Avianca El Salvador ICAO TAI560 normalizes cleanly to IATA TA560
  const parsedTai = parseFlightCode('TAI560');
  assert.equal(parsedTai?.iataCode, 'TA560');
  assert.equal(parsedTai?.icaoCode, 'TAI560');
  assert.equal(parsedTai?.airlineIata, 'TA');
  assert.equal(parsedTai?.airlineIcao, 'TAI');
  assert.equal(parsedTai?.airlineName, 'Avianca El Salvador');
  assert.ok(parsedTai?.callsignCandidates.includes('TAI560'));

  const parsedTa = parseFlightCode('TA560');
  assert.equal(parsedTa?.iataCode, 'TA560');
  assert.equal(parsedTa?.icaoCode, 'TAI560');
  assert.equal(parsedTa?.airlineName, 'Avianca El Salvador');

  // Live SFO ADS-B classification treats TAI560 as commercial Avianca El Salvador flight TA560
  const tai560 = normalizeAdsbAircraft({
    hex: '0a1234',
    flight: 'TAI560  ',
    lat: 37.55,
    lon: -122.25,
    alt_baro: 2500,
    baro_rate: -750,
    gs: 155,
    track: 284,
    t: 'A20N',
    category: 'A3',
  });
  assert.equal(tai560.iataCode, 'TA560');
  assert.equal(tai560.icaoCode, 'TAI560');
  assert.equal(tai560.airlineName, 'Avianca El Salvador');
  assert.equal(tai560.isCommercial, true);

  const taiIcon = renderAirlineIconSvg('TAI560');
  assert.ok(taiIcon.includes('>TA<'));
  assert.ok(taiIcon.includes('Avianca El Salvador'));
});

test('QA-013: SFO 10L/10R takeoff rolls classify as DEP, empty-DEP/ARR fallbacks exclude opposing headings across hubs, and taxiing avoids active arrival-only runways', () => {
  const sfo = findAirportByCode('SFO');
  const hnd = findAirportByCode('HND');
  const jfk = findAirportByCode('JFK');
  const ewr = findAirportByCode('EWR');
  const ord = findAirportByCode('ORD');
  const sea = findAirportByCode('SEA');
  const sjc = findAirportByCode('SJC');
  const cdg = findAirportByCode('CDG');

  const assertCoherentRunwayIds = (airport, depIds, arrIds, label) => {
    const rwys = AIRPORT_RUNWAYS[airport.iata] || [];
    const byId = new Map(rwys.map((r) => [r.id, r]));
    const allIds = [...depIds, ...arrIds];
    const headings = allIds
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((r) => ({ id: r.id, hdg: initialBearingDeg(r.threshLat, r.threshLon, r.endLat, r.endLon) }));
    for (let i = 0; i < headings.length; i += 1) {
      for (let j = i + 1; j < headings.length; j += 1) {
        const diff = angularDiffDeg(headings[i].hdg, headings[j].hdg);
        assert.ok(
          diff < 135,
          `${label}: opposing runways ${headings[i].id} (${Math.round(headings[i].hdg)}°) and ${headings[j].id} (${Math.round(headings[j].hdg)}°) diff=${Math.round(diff)}°`
        );
      }
    }
  };

  // 1. Live SFO Southeast Plan repro: DL335 accelerating past 75 kt on RWY 10L (0 ft, 0.1 nm, heading toward SFO center)
  //    plus a second departure rolling on RWY 10R (120 ft, 130 kt, 0 fpm), and AS634 on genuine 19L short final.
  const seRollClassified = classifyAirportAircraft(
    [
      { hex: 'dl335', flight: 'DAL335  ', lat: 37.6213, lon: -122.3755, alt_baro: 0, baro_rate: 0, gs: 95, track: 118, t: 'B739', category: 'A3' },
      { hex: 'ua10r', flight: 'UAL1010 ', lat: 37.6210, lon: -122.3806, alt_baro: 120, baro_rate: 0, gs: 130, track: 118, t: 'B738', category: 'A3' },
      { hex: 'as634', flight: 'ASA634  ', lat: 37.665, lon: -122.345, alt_baro: 375, baro_rate: -700, gs: 138, track: 204, t: 'B39M', category: 'A3' },
      // Taxiing UA999 near 19L/19R threshold must NOT be assigned arrival-only 19L or 19R
      { hex: 'ua999', flight: 'UAL999  ', lat: 37.6305, lon: -122.3680, alt_baro: 'ground', baro_rate: 0, gs: 9, true_heading: 204, t: 'B739', category: 'A3' },
    ],
    sfo
  );
  assert.deepEqual(
    seRollClassified.takingOff.map((a) => a.hex).sort(),
    ['dl335', 'ua10r']
  );
  assert.deepEqual(
    seRollClassified.approaching.map((a) => a.hex),
    ['as634']
  );

  const seRollQ = buildRunwayQueues(seRollClassified, sfo);
  assert.deepEqual(seRollQ.activeRunways.arrivals, ['19L']);
  assert.ok(seRollQ.activeRunways.departures.includes('10L'));
  assert.ok(seRollQ.activeRunways.departures.includes('10R'));
  assert.equal(seRollQ.activeRunways.departures.includes('01R'), false);
  assert.equal(seRollQ.activeRunways.departures.includes('01L'), false);
  assert.equal(seRollQ.arrivalQueue.length, 1);
  assert.equal(seRollQ.arrivalQueue[0].hex, 'as634');
  assert.equal(seRollQ.arrivalQueue[0].queueLabel, 'FINAL #1');
  assert.equal(seRollQ.arrivalQueue[0].runwayId, '19L');

  const ua999 = seRollQ.departureQueue.find((a) => a.hex === 'ua999');
  assert.ok(
    ['10L', '10R'].includes(ua999?.runwayId),
    `Expected taxiing UA999 on 10L/10R under SE Plan, got ${ua999?.runwayId}`
  );
  assertCoherentRunwayIds(sfo, seRollQ.activeRunways.departures, seRollQ.activeRunways.arrivals, 'SFO SE Plan');

  // 2. Boundary checks for high-speed surface roll (<=150 ft, >=75 kt):
  //    - Known arrival rollout (0 fpm) -> ground (isArrivingTaxi: true), never takingOff/approaching
  //    - Short final arrival (-700 fpm) -> approaching
  //    - Climbing turnaround with stale arrIata (+300 fpm) -> takingOff
  //    - Ground vehicle / TIS-B synthetic track -> never takingOff
  //    - Takeoff roll at exact 75 kt boundary, 150 ft, 0 fpm -> takingOff
  const boundaryClassified = classifyAirportAircraft(
    [
      { hex: 'arrRoll', flight: 'UAL200  ', lat: 37.6213, lon: -122.3755, alt_baro: 0, baro_rate: 0, gs: 105, track: 118, arrIata: 'SFO', depIata: 'LAX', category: 'A3' },
      { hex: 'shortFin', flight: 'SWA2936 ', lat: 37.611, lon: -122.349, alt_baro: -150, baro_rate: -700, gs: 138, track: 284, category: 'A3' },
      { hex: 'climbTurn', flight: 'DAL400  ', lat: 37.6213, lon: -122.3755, alt_baro: 100, baro_rate: 300, gs: 140, track: 118, arrIata: 'SFO', category: 'A3' },
      { hex: 'vehFast', flight: 'R92     ', lat: 37.6213, lon: -122.3755, alt_baro: 0, baro_rate: 0, gs: 90, track: 118, category: 'C1' },
      { hex: 'roll75', flight: 'ASA335  ', lat: 37.6245, lon: -122.3830, alt_baro: 150, baro_rate: 0, gs: 75, track: 118, category: 'A3' },
    ],
    sfo
  );
  assert.deepEqual(boundaryClassified.takingOff.map((a) => a.hex).sort(), ['climbturn', 'roll75']);
  assert.deepEqual(boundaryClassified.approaching.map((a) => a.hex), ['shortfin']);
  const arrRoll = boundaryClassified.ground.find((a) => a.hex === 'arrroll');
  assert.equal(arrRoll?.isArrivingTaxi, true);
  assert.equal(boundaryClassified.takingOff.some((a) => a.hex === 'vehfast'), false);

  // 3. Empty activeDepIds on SFO SE Plan (ARR 19L only): NEVER falls back to opposing 01R/01L,
  //    and taxiing UA999 near 19L threshold still avoids arrival-only 19L/19R and opposing 01L/01R.
  const sfoSeEmptyDep = classifyAirportAircraft(
    [
      { hex: 'as634', flight: 'ASA634  ', lat: 37.665, lon: -122.345, alt_baro: 375, baro_rate: -700, gs: 138, track: 204, t: 'B39M', category: 'A3' },
      { hex: 'ua999', flight: 'UAL999  ', lat: 37.6305, lon: -122.3680, alt_baro: 'ground', baro_rate: 0, gs: 9, true_heading: 204, t: 'B739', category: 'A3' },
    ],
    sfo
  );
  const sfoSeEmptyDepQ = buildRunwayQueues(sfoSeEmptyDep, sfo);
  assert.deepEqual(sfoSeEmptyDepQ.activeRunways.arrivals, ['19L']);
  const emptyDepUa999Rwy = sfoSeEmptyDepQ.departureQueue[0]?.runwayId;
  assert.ok(emptyDepUa999Rwy);
  assert.equal(['19L', '19R', '01L', '01R'].includes(emptyDepUa999Rwy), false);
  assert.deepEqual(sfoSeEmptyDepQ.activeRunways.departures, [emptyDepUa999Rwy]);
  assertCoherentRunwayIds(sfo, sfoSeEmptyDepQ.activeRunways.departures, sfoSeEmptyDepQ.activeRunways.arrivals, 'SFO SE EmptyDep Taxiing');

  // 4. Reviewer note: HND empty activeDepIds while ARR 34R active must NOT fall back to opposing 16R
  const hndNorthArrOnly = classifyAirportAircraft(
    [
      { hex: 'nh34r', flight: 'ANA200  ', lat: 35.515, lon: 139.810, alt_baro: 900, baro_rate: -700, gs: 145, track: 341, t: 'B789', category: 'A5' },
    ],
    hnd
  );
  const hndNorthQ = buildRunwayQueues(hndNorthArrOnly, hnd);
  assert.deepEqual(hndNorthQ.activeRunways.arrivals, ['34R']);
  assert.deepEqual(hndNorthQ.activeRunways.departures, ['05']);
  assert.equal(hndNorthQ.activeRunways.departures.includes('16R'), false);
  assertCoherentRunwayIds(hnd, hndNorthQ.activeRunways.departures, hndNorthQ.activeRunways.arrivals, 'HND North ArrOnly');

  // 5. JFK opposing fallback checks (empty DEP with ARR 04R excludes 22R; empty ARR with DEP 22R excludes 04R)
  const jfkArr04R = classifyAirportAircraft(
    [{ hex: 'jfka', flight: 'JBU100  ', lat: 40.600, lon: -73.799, alt_baro: 1000, baro_rate: -700, gs: 145, track: 32, t: 'A321', category: 'A3' }],
    jfk
  );
  const jfkArrQ = buildRunwayQueues(jfkArr04R, jfk);
  assert.deepEqual(jfkArrQ.activeRunways.arrivals, ['04R']);
  assert.equal(jfkArrQ.activeRunways.departures.includes('22R'), false);
  assertCoherentRunwayIds(jfk, jfkArrQ.activeRunways.departures, jfkArrQ.activeRunways.arrivals, 'JFK ARR 04R');

  const jfkDep22R = classifyAirportAircraft(
    [{ hex: 'jfkd', flight: 'DAL200  ', lat: 40.618, lon: -73.808, alt_baro: 1200, baro_rate: 2200, gs: 180, track: 212, t: 'B763', category: 'A5' }],
    jfk
  );
  const jfkDepQ = buildRunwayQueues(jfkDep22R, jfk);
  assert.deepEqual(jfkDepQ.activeRunways.departures, ['22R']);
  assert.equal(jfkDepQ.activeRunways.arrivals.includes('04R'), false);
  assertCoherentRunwayIds(jfk, jfkDepQ.activeRunways.departures, jfkDepQ.activeRunways.arrivals, 'JFK DEP 22R');

  // 6. Completely empty traffic across mapped hubs never emits mutually opposing fallback pairs; unmapped airport returns []
  const emptyActivity = { takingOff: [], taxiing: [], ground: [], approaching: [], overflight: [] };
  for (const hub of [sfo, hnd, jfk, ewr, ord, sea, cdg]) {
    const emptyQ = buildRunwayQueues(emptyActivity, hub);
    assertCoherentRunwayIds(hub, emptyQ.activeRunways.departures, emptyQ.activeRunways.arrivals, `${hub.iata} empty`);
  }
  const cdgQ = buildRunwayQueues(emptyActivity, cdg);
  assert.deepEqual(cdgQ.activeRunways, { departures: ['08L', '09R'], arrivals: ['08R', '09L'] });
  const unmappedEmptyQ = buildRunwayQueues(emptyActivity, findAirportByCode('AUS'));
  assert.deepEqual(unmappedEmptyQ.activeRunways, { departures: [], arrivals: [] });

  // 7. Single-axis parallel airport (SJC) still assigns taxiing departures when only 30L is active for arrivals
  const sjcArrOnly = classifyAirportAircraft(
    [
      { hex: 'sjca', flight: 'SWA10   ', lat: 37.330, lon: -121.890, alt_baro: 900, baro_rate: -700, gs: 140, track: 316, t: 'B738', category: 'A3' },
      { hex: 'sjct', flight: 'SWA20   ', lat: 37.352, lon: -121.916, alt_baro: 'ground', baro_rate: 0, gs: 10, true_heading: 316, t: 'B738', category: 'A3' },
    ],
    sjc
  );
  const sjcQ = buildRunwayQueues(sjcArrOnly, sjc);
  assert.ok(['30L', '30R'].includes(sjcQ.departureQueue[0]?.runwayId));

  // 8. SFO 19L/19R have role 'arrival' so taxiing departures never get routed onto them while 28R/28L remain 'both'
  const sfoById = new Map(AIRPORT_RUNWAYS.SFO.map((r) => [r.id, r]));
  assert.equal(sfoById.get('19L')?.role, 'arrival');
  assert.equal(sfoById.get('19R')?.role, 'arrival');
  assert.equal(sfoById.get('28R')?.role, 'both');
  assert.equal(sfoById.get('28L')?.role, 'both');
  assert.equal(sfoById.get('10L')?.role, 'both');
  assert.equal(sfoById.get('10R')?.role, 'both');
});

test('QA-014: departure lineup / hold-short / early takeoff rolls reject stale inbound routes and never pollute knownArrivalMap', () => {
  const sfo = findAirportByCode('SFO');
  const ord = findAirportByCode('ORD');
  const nrt = findAirportByCode('NRT');

  // 1. Physical lineup / hold-short / early takeoff roll detection across SFO and other major hubs
  const ua2837HoldShort = {
    lat: 37.6285,
    lon: -122.3958,
    headingDeg: 90,
    groundSpeedKt: 4,
    altFt: 0,
    onGround: true,
    verticalRateFpm: 0,
  };
  const ua2080Roll10L = {
    lat: 37.6264,
    lon: -122.3879,
    headingDeg: 118,
    groundSpeedKt: 52,
    altFt: 0,
    onGround: true,
    verticalRateFpm: 0,
  };
  assert.equal(isDepartureLineupOrRoll(ua2837HoldShort, 'SFO'), true, 'UA2837 hold-short at 10L must detect departure lineup');
  assert.equal(isDepartureLineupOrRoll(ua2080Roll10L, 'SFO'), true, 'UA2080 rolling 52 kt on 10L must detect departure roll');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6266, lon: -122.3938, headingDeg: 118, groundSpeedKt: 0, onGround: true }, 'SFO'), true, '10R threshold');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6097, lon: -122.3765, headingDeg: 24, groundSpeedKt: 65, onGround: true }, 'SFO'), true, '01R departure-only');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6122, lon: -122.3788, headingDeg: 24, groundSpeedKt: 10, onGround: true }, 'SFO'), true, '01L departure-only');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6135, lon: -122.3571, headingDeg: 298, groundSpeedKt: 12, onGround: true }, 'SFO'), true, '28R threshold');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6215, lon: -122.3699, headingDeg: 24, groundSpeedKt: 72, onGround: true }, 'SFO'), true, '01R mid-field roll');

  // Other hubs (departure-only thresholds)
  assert.equal(isDepartureLineupOrRoll({ lat: 33.9502, lon: -118.3976, headingDeg: 259, groundSpeedKt: 5, onGround: true }, 'LAX'), true, 'LAX 24L');
  assert.equal(isDepartureLineupOrRoll({ lat: 40.6253, lon: -73.7623, headingDeg: 306, groundSpeedKt: 10, onGround: true }, 'JFK'), true, 'JFK 31L');
  assert.equal(isDepartureLineupOrRoll({ lat: 41.9690, lon: -87.8783, headingDeg: 270, groundSpeedKt: 15, onGround: true }, 'ORD'), true, 'ORD 28R');
  assert.equal(isDepartureLineupOrRoll({ lat: 35.5180, lon: 139.7798, headingDeg: 47, groundSpeedKt: 8, onGround: true }, 'HND'), true, 'HND 05');

  // Negative guards: arrival-only runways, opposing exits, high-speed touchdowns, midfield rollouts, descending final, QA-002 taxi-in
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6311, lon: -122.3646, headingDeg: 204, groundSpeedKt: 20, onGround: true }, 'SFO'), false, 'SFO 19L arrival-only');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6312, lon: -122.3682, headingDeg: 204, groundSpeedKt: 20, onGround: true }, 'SFO'), false, 'SFO 19R arrival-only');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6288, lon: -122.3934, headingDeg: 298, groundSpeedKt: 25, onGround: true }, 'SFO'), false, '28R far-end rollout exit');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6156, lon: -122.3620, headingDeg: 298, groundSpeedKt: 130, onGround: true }, 'SFO'), false, '28R touchdown at 130 kt');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6212, lon: -122.3752, headingDeg: 298, groundSpeedKt: 45, onGround: true }, 'SFO'), false, '28R midfield rollout');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6288, lon: -122.3934, headingDeg: 118, groundSpeedKt: 135, altFt: 100, onGround: false, verticalRateFpm: -700 }, 'SFO'), false, 'Descending short final');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.6207, lon: -122.3928, headingDeg: null, groundSpeedKt: 8, onGround: true }, 'SFO'), false, 'QA-002 taxiingAtSfo');
  assert.equal(isDepartureLineupOrRoll({ lat: 37.620679, lon: -122.392785, headingDeg: 160, groundSpeedKt: 9, onGround: true }, 'SFO'), false, 'QA-002 UA1755');

  // 2. routeValidator rejects stale static NRT->SFO / ORD->SFO when lined up or rolling on 10L
  const checkUa2837 = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: nrt, destination: sfo },
    liveAdsb: ua2837HoldShort,
    context: { airportIata: 'SFO', phase: 'taxiing' },
  });
  assert.equal(checkUa2837.routeStatus, 'stale_rejected');
  assert.equal(checkUa2837.rejectedRoute, 'NRT → SFO');
  assert.equal(checkUa2837.origin?.iata, 'SFO');
  assert.equal(checkUa2837.destination, null);

  // Even without airportIata context, findPrimaryAirport infers SFO and rejects stale NRT->SFO
  const checkUa2837NoCtx = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: nrt, destination: sfo },
    liveAdsb: ua2837HoldShort,
    context: {},
  });
  assert.equal(checkUa2837NoCtx.routeStatus, 'stale_rejected');
  assert.equal(checkUa2837NoCtx.origin?.iata, 'SFO');
  assert.equal(checkUa2837NoCtx.destination, null);

  const checkUa2080 = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: ord, destination: sfo },
    liveAdsb: ua2080Roll10L,
    context: { airportIata: 'SFO', phase: 'taxiing' },
  });
  assert.equal(checkUa2080.routeStatus, 'stale_rejected');
  assert.equal(checkUa2080.rejectedRoute, 'ORD → SFO');
  assert.equal(checkUa2080.origin?.iata, 'SFO');
  assert.equal(checkUa2080.destination, null);

  // 3. preview=1 (liveAdsb: null) with holdingShort=true rejects stale static & stale landed AirLabs inbound leg
  const checkHoldingShortPreview = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: nrt, destination: sfo },
    schedule: { provider: 'airlabs', status: 'landed', originIata: 'ORD', destIata: 'SFO' },
    liveAdsb: null,
    context: { airportIata: 'SFO', phase: 'taxiing', holdingShort: true },
  });
  assert.equal(checkHoldingShortPreview.routeStatus, 'stale_rejected');
  assert.equal(checkHoldingShortPreview.scheduleValid, false);
  assert.equal(checkHoldingShortPreview.origin?.iata, 'SFO');
  assert.equal(checkHoldingShortPreview.destination, null);

  // 4. shouldRecordArrivingFromLookup blocks unverified static routes & departure lineups while allowing confirmed live arrivals
  assert.equal(
    shouldRecordArrivingFromLookup({ routeStatus: 'verified_static', origin: ord, destination: sfo }, 'SFO'),
    false,
    'Static adsbdb inbound route must NEVER record into knownArrivalMap'
  );
  assert.equal(
    shouldRecordArrivingFromLookup({ routeStatus: 'stale_rejected', origin: sfo, destination: null }, 'SFO'),
    false
  );
  assert.equal(
    shouldRecordArrivingFromLookup(
      { routeStatus: 'live_schedule', origin: nrt, destination: sfo },
      'SFO',
      { isDepartureLineup: true }
    ),
    false,
    'Holding-short / lined-up departure must NEVER record into knownArrivalMap'
  );
  assert.equal(
    shouldRecordArrivingFromLookup(
      { routeStatus: 'live_schedule', origin: ord, destination: sfo },
      'SFO',
      { isDepartureLineup: false }
    ),
    true,
    'Confirmed live-schedule arrival taxiing to gate may record into knownArrivalMap'
  );
  assert.equal(
    shouldRecordArrivingFromLookup({ routeStatus: 'live_schedule', origin: sfo, destination: ord }, 'SFO'),
    false
  );
});

test('QA-015: extended-centerline corridor filtering (5-12 NM) excludes peer metro traffic across SFO/OAK/SJC, JFK/LGA/EWR, CDG/ORY/LBG, and HND/NRT', () => {
  const destPoint = (lat, lon, brgDeg, distNm) => {
    const earthNm = 3440.065;
    const b = toRadians(brgDeg);
    const d = distNm / earthNm;
    const la1 = toRadians(lat);
    const lo1 = toRadians(lon);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: toDegrees(la2), lon: toDegrees(lo2) };
  };

  const sfo = findAirportByCode('SFO');
  const oak = findAirportByCode('OAK');
  const sjc = findAirportByCode('SJC');
  const jfk = findAirportByCode('JFK');
  const ewr = findAirportByCode('EWR');

  // 1. Live SFO QA-015 reproduction cases (magnetic-heading aligned 6.5 NM off OAK/SJC)
  const oak30FinalPt = destPoint(oak.lat, oak.lon, 118, 6.5);
  const wn1234 = { hex: 'wn1234', flight: 'WN1234  ', lat: oak30FinalPt.lat, lon: oak30FinalPt.lon, alt_baro: 2000, baro_rate: -800, gs: 145, track: 298, category: 'A3' };
  const oak30ClimbPt = destPoint(oak.lat, oak.lon, 298, 6.5);
  const wn5678 = { hex: 'wn5678', flight: 'WN5678  ', lat: oak30ClimbPt.lat, lon: oak30ClimbPt.lon, alt_baro: 3000, baro_rate: 1800, gs: 195, track: 298, category: 'A3' };
  const sjc30LClimbPt = destPoint(sjc.lat, sjc.lon, 306, 6.5);
  const wn9012 = { hex: 'wn9012', flight: 'WN9012  ', lat: sjc30LClimbPt.lat, lon: sjc30LClimbPt.lon, alt_baro: 2800, baro_rate: 1600, gs: 190, track: 306, category: 'A3' };

  const sfoFiltered = classifyAirportAircraft([wn1234, wn5678, wn9012], sfo);
  assert.equal(sfoFiltered.approaching.length, 0, 'OAK 30 final and SJC 30L climb must not leak into SFO approaching');
  assert.equal(sfoFiltered.takingOff.length, 0, 'OAK 30 and SJC 30L climbs must not leak into SFO takingOff');
  assert.deepEqual(sfoFiltered.overflight.map((a) => a.hex).sort(), ['wn1234', 'wn5678', 'wn9012']);

  // Still classified properly when viewing their own airport
  assert.equal(classifyAirportAircraft([wn1234], oak).approaching.length, 1);
  assert.equal(classifyAirportAircraft([wn5678], oak).takingOff.length, 1);
  assert.equal(classifyAirportAircraft([wn9012], sjc).takingOff.length, 1);

  // 2. Reviewer note: UA2215 climbing off EWR 22R at ~20.8 NM from JFK (both true 206° and mag 208°)
  for (const hdg of [206, 208]) {
    const ewr22RPt = destPoint(ewr.lat, ewr.lon, hdg, 6.0);
    const ua2215 = { hex: `ua22${hdg}`, flight: 'UA2215  ', lat: ewr22RPt.lat, lon: ewr22RPt.lon, alt_baro: 3200, baro_rate: 2100, gs: 210, track: hdg, category: 'A3' };
    const jfkRes = classifyAirportAircraft([ua2215], jfk);
    assert.equal(jfkRes.takingOff.length, 0, `EWR 22R climb (${hdg}°) must not leak into JFK takingOff`);
    assert.equal(jfkRes.approaching.length, 0);
    assert.equal(classifyAirportAircraft([ua2215], ewr).takingOff.length, 1);
  }

  // 3. Exhaustive 5-12 NM corridor sweep across all 4 multi-airport metros
  const lbg = { iata: 'LBG', icao: 'LFPB', name: 'Paris-Le Bourget', city: 'Paris', country: 'FR', lat: 48.9694, lon: 2.4414 };
  const byIata = (code) => (code === 'LBG' ? lbg : findAirportByCode(code));
  const metros = [
    ['SFO', 'OAK', 'SJC'],
    ['JFK', 'LGA', 'EWR'],
    ['CDG', 'ORY', 'LBG'],
    ['HND', 'NRT'],
  ];
  for (const metro of metros) {
    for (const primaryCode of metro) {
      if (primaryCode === 'LBG') continue;
      const primary = byIata(primaryCode);
      for (const rwy of getCorridorRunways(primaryCode)) {
        const th = initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
        for (const d of [2, 6, 10]) {
          const depPt = destPoint(rwy.endLat, rwy.endLon, th, d);
          assert.equal(
            classifyAirportAircraft([{ hex: 'pd', flight: 'UAL1', lat: depPt.lat, lon: depPt.lon, alt_baro: 2500, baro_rate: 1800, gs: 190, track: th, category: 'A3' }], primary).takingOff.length,
            1,
            `Primary ${primaryCode} ${rwy.id} +${d}nm departure must stay in takingOff`
          );
          const arrPt = destPoint(rwy.threshLat, rwy.threshLon, (th + 180) % 360, d);
          assert.equal(
            classifyAirportAircraft([{ hex: 'pa', flight: 'UAL2', lat: arrPt.lat, lon: arrPt.lon, alt_baro: 2000, baro_rate: -800, gs: 145, track: th, category: 'A3' }], primary).approaching.length,
            1,
            `Primary ${primaryCode} ${rwy.id} -${d}nm arrival must stay in approaching`
          );
        }
      }
      for (const peerCode of metro) {
        if (peerCode === primaryCode) continue;
        for (const rwy of getCorridorRunways(peerCode)) {
          const th = initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
          for (const d of [6.5, 9, 11]) {
            const depPt = destPoint(rwy.endLat, rwy.endLon, th, d);
            assert.equal(
              classifyAirportAircraft([{ hex: 'xd', flight: 'SWA1', lat: depPt.lat, lon: depPt.lon, alt_baro: 3000, baro_rate: 1800, gs: 200, track: th, category: 'A3' }], primary).takingOff.length,
              0,
              `Peer ${peerCode} ${rwy.id} +${d}nm departure must not leak into ${primaryCode}`
            );
            const arrPt = destPoint(rwy.threshLat, rwy.threshLon, (th + 180) % 360, d);
            assert.equal(
              classifyAirportAircraft([{ hex: 'xa', flight: 'SWA2', lat: arrPt.lat, lon: arrPt.lon, alt_baro: 2000, baro_rate: -800, gs: 145, track: th, category: 'A3' }], primary).approaching.length,
              0,
              `Peer ${peerCode} ${rwy.id} -${d}nm arrival must not leak into ${primaryCode}`
            );
          }
        }
      }
    }
  }

  // 4. Boundary guards: >12 NM, >1.5 NM cross-track, >6500 ft altitude, reciprocal end (OAK 10L), and SFO 28R arrival near SJC
  const oak30 = AIRPORT_RUNWAYS.OAK[0];
  const oak30True = initialBearingDeg(oak30.threshLat, oak30.threshLon, oak30.endLat, oak30.endLon);
  const beyond12Pt = destPoint(oak30.endLat, oak30.endLon, oak30True, 14.5);
  assert.equal(
    classifyAirportAircraft([{ hex: 'b14', flight: 'SWA3', lat: beyond12Pt.lat, lon: beyond12Pt.lon, alt_baro: 3000, baro_rate: 1500, gs: 210, track: oak30True, category: 'A3' }], sfo).takingOff.length,
    1,
    'Aircraft >12 NM past peer runway end is outside the corridor capture cap'
  );
  const crossBase = destPoint(oak30.endLat, oak30.endLon, oak30True, 7.0);
  const offAxisPt = destPoint(crossBase.lat, crossBase.lon, (oak30True + 90) % 360, 2.5);
  assert.equal(
    classifyAirportAircraft([{ hex: 'x25', flight: 'SWA4', lat: offAxisPt.lat, lon: offAxisPt.lon, alt_baro: 3000, baro_rate: 1500, gs: 210, track: oak30True, category: 'A3' }], sfo).takingOff.length,
    1,
    'Aircraft >1.5 NM cross-track from peer centerline must not be suppressed'
  );
  const highPt = destPoint(oak30.endLat, oak30.endLon, oak30True, 6.5);
  assert.equal(
    classifyAirportAircraft([{ hex: 'h75', flight: 'SWA5', lat: highPt.lat, lon: highPt.lon, alt_baro: 7500, baro_rate: 1800, gs: 250, track: oak30True, category: 'A3' }], sfo).takingOff.length,
    1,
    'Aircraft above 6500 ft ceiling must not be suppressed by peer takeoff corridor'
  );
  // Reciprocal end OAK 10L (not explicitly listed in AIRPORT_RUNWAYS.OAK) climbing at 110° true
  const oak28R = AIRPORT_RUNWAYS.OAK[2];
  const oak10LTrue = (initialBearingDeg(oak28R.threshLat, oak28R.threshLon, oak28R.endLat, oak28R.endLon) + 180) % 360;
  const oak10LPt = destPoint(oak28R.threshLat, oak28R.threshLon, oak10LTrue, 7.0);
  assert.equal(
    classifyAirportAircraft([{ hex: 'r10l', flight: 'SWA6', lat: oak10LPt.lat, lon: oak10LPt.lon, alt_baro: 3000, baro_rate: 1700, gs: 200, track: oak10LTrue, category: 'A3' }], sfo).takingOff.length,
    0,
    'Reciprocal OAK 10L departure corridor must also be filtered from SFO'
  );
  // SFO 28R arrival descending -800 fpm at 18 NM SE (near NW of SJC) stays in SFO approaching
  const sfo28R = AIRPORT_RUNWAYS.SFO[0];
  const sfo28RTrue = initialBearingDeg(sfo28R.threshLat, sfo28R.threshLon, sfo28R.endLat, sfo28R.endLon);
  const sfo18ArrPt = destPoint(sfo28R.threshLat, sfo28R.threshLon, (sfo28RTrue + 180) % 360, 18.0);
  assert.equal(
    classifyAirportAircraft([{ hex: 'sfo18', flight: 'UAL90', lat: sfo18ArrPt.lat, lon: sfo18ArrPt.lon, alt_baro: 4500, baro_rate: -900, gs: 210, track: sfo28RTrue, category: 'A3' }], sfo).approaching.length,
    1,
    'Descending SFO 28R arrival passing NW of SJC must stay in SFO approaching'
  );

  // 5. AIRPORT_RUNWAYS promotes CDG/ORY/LGA while PEER_CORRIDOR_RUNWAYS retains non-catalog LBG
  assert.equal(AIRPORTS.some((a) => a.iata === 'LBG'), false);
  assert.equal(AIRPORT_RUNWAYS.CDG?.length, 8);
  assert.equal(AIRPORT_RUNWAYS.ORY?.length, 6);
  assert.equal(AIRPORT_RUNWAYS.LGA?.length, 4);
  assert.ok(PEER_CORRIDOR_RUNWAYS.LBG?.length >= 4, 'Expected >=4 corridor runways for LBG');
  for (const code of ['LGA', 'CDG', 'ORY', 'LBG']) {
    assert.ok(getCorridorRunways(code)?.length >= 4, `Expected >=4 corridor runways for ${code}`);
  }
});

test('QA-018: ARRIVAL TIMETABLE reflects live active arrival runways for primaryAirport and AIRPORTS includes Central America/global SFO spokes', () => {
  const sfo = findAirportByCode('SFO');
  const lax = findAirportByCode('LAX');
  const sal = findAirportByCode('SAL');
  const gua = findAirportByCode('GUA');
  const nowMs = Date.parse('2026-12-26T19:00:00Z');

  // 1. Central America & global SFO nonstop spokes resolve cleanly with IANA timezones
  const expectedSpokes = [
    ['SAL', 'MSLP', 'America/El_Salvador'],
    ['GUA', 'MGGT', 'America/Guatemala'],
    ['BZE', 'MZBZ', 'America/Belize'],
    ['MGA', 'MNMG', 'America/Managua'],
    ['SAP', 'MHLM', 'America/Tegucigalpa'],
    ['MTY', 'MMMY', 'America/Monterrey'],
    ['NAN', 'NFFN', 'Pacific/Fiji'],
    ['TLV', 'LLBG', 'Asia/Jerusalem'],
    ['CHC', 'NZCH', 'Pacific/Auckland'],
  ];
  for (const [iata, icao, tz] of expectedSpokes) {
    const byIata = findAirportByCode(iata);
    assert.equal(byIata?.icao, icao, `Expected ${iata} -> ${icao}`);
    assert.equal(resolveAirportTimeZone(byIata), tz, `Expected timezone ${tz} for ${iata}`);
  }

  // 2. lookupAirportArrivalGuide honors live activeArrivalRunways and omits static guesswork when []
  assert.equal(lookupAirportArrivalGuide('SFO', { activeArrivalRunways: ['19L'] }).defaultRunway, 'RWY 19L');
  assert.equal(
    lookupAirportArrivalGuide('SFO', { activeArrivalRunways: ['19L', '19R', '19L'] }).defaultRunway,
    'RWY 19L/19R'
  );
  assert.equal(lookupAirportArrivalGuide('SFO', { activeArrivalRunways: [] }).defaultRunway, null);

  // 3. SFO Southeast Plan (ARR 19L): AA1430 arriving SFO displays RWY 19L instead of hardcoded RWY 28R
  const aa1430 = {
    hex: 'a0b1c2',
    iataCode: 'AA1430',
    icaoCode: 'AAL1430',
    callsign: 'AAL1430',
    airlineName: 'American Airlines',
    isCommercial: true,
    onGround: false,
    phase: 'approaching',
    lat: 37.685,
    lon: -122.336,
    altFt: 1600,
    groundSpeedKt: 145,
    verticalRateFpm: -720,
    headingDeg: 204,
    distanceNm: 3.4,
    updatedAt: '2026-12-26T18:59:55Z',
  };
  const f91447 = {
    hex: 'd3e4f5',
    iataCode: 'F91447',
    icaoCode: 'FFT1447',
    callsign: 'FFT1447',
    airlineName: 'Frontier Airlines',
    isCommercial: true,
    onGround: false,
    phase: 'approaching',
    lat: 37.698,
    lon: -122.329,
    altFt: 1950,
    groundSpeedKt: 150,
    verticalRateFpm: -750,
    headingDeg: 204,
    distanceNm: 4.1,
    updatedAt: '2026-12-26T18:59:55Z',
  };
  const sePlanState = {
    primaryAirport: sfo,
    airportUpdatedAt: '2026-12-26T18:59:55Z',
    settings: { commercialOnly: true },
    airportActivity: {
      takingOff: [],
      taxiing: [],
      approaching: [aa1430, f91447],
      ground: [],
      overflight: [],
    },
  };
  const seVm = buildFlightDetailViewModel(
    {
      id: 'preview_AA1430_2026-12-26',
      flightCode: 'AA1430',
      icaoCode: 'AAL1430',
      date: '2026-12-26',
      origin: lax,
      destination: sfo,
      liveAdsb: aa1430,
    },
    sePlanState,
    nowMs
  );
  assert.equal(seVm.briefing.headerMeta, 'RWY 19L · NORMAL OPS');

  // Dual SE Plan approaches (19L & 19R): non-matched saved SFO arrival shows RWY 19L/19R (never 28R),
  // and F91447 specifically assigned to 19R shows RWY 19R
  const f91447On19R = {
    ...f91447,
    lat: 37.685,
    lon: -122.341,
  };
  const dualState = {
    ...sePlanState,
    airportActivity: {
      takingOff: [],
      taxiing: [],
      approaching: [aa1430, f91447On19R],
      ground: [],
      overflight: [],
    },
  };
  const dualSeVm = buildFlightDetailViewModel(
    {
      id: 'flt_UA200_2026-12-26',
      flightCode: 'UA200',
      icaoCode: 'UAL200',
      date: '2026-12-26',
      origin: lax,
      destination: sfo,
    },
    dualState,
    nowMs
  );
  assert.equal(dualSeVm.briefing.headerMeta.includes('28R'), false);
  assert.equal(dualSeVm.briefing.headerMeta, 'RWY 19L/19R · NORMAL OPS');

  const f91447Vm = buildFlightDetailViewModel(
    {
      id: 'preview_F91447_2026-12-26',
      flightCode: 'F91447',
      icaoCode: 'FFT1447',
      date: '2026-12-26',
      origin: lax,
      destination: sfo,
      liveAdsb: f91447On19R,
    },
    dualState,
    nowMs
  );
  assert.equal(f91447Vm.briefing.headerMeta, 'RWY 19R · NORMAL OPS');

  // When primaryAirport matches SFO but no live radar arrivals are present, omit static RWY 28R guesswork
  const noRadarVm = buildFlightDetailViewModel(
    {
      id: 'flt_AA1430_2026-12-26',
      flightCode: 'AA1430',
      date: '2026-12-26',
      origin: lax,
      destination: sfo,
    },
    { primaryAirport: sfo, airportActivity: null, settings: {} },
    nowMs
  );
  assert.equal(noRadarVm.briefing.headerMeta, 'NORMAL OPS');

  // Empty live radar arrivals also omits static RWY 28R guesswork
  const emptyRadarVm = buildFlightDetailViewModel(
    {
      id: 'flt_AA1430_2026-12-26',
      flightCode: 'AA1430',
      date: '2026-12-26',
      origin: lax,
      destination: sfo,
    },
    {
      primaryAirport: sfo,
      airportActivity: { takingOff: [], taxiing: [], approaching: [], ground: [], overflight: [] },
      settings: {},
    },
    nowMs
  );
  assert.equal(emptyRadarVm.briefing.headerMeta, 'NORMAL OPS');

  // International departure TA561 (SFO -> SAL) resolves SAL timezone and does not display SFO runway
  const ta561Vm = buildFlightDetailViewModel(
    {
      id: 'preview_TA561_2026-12-26',
      flightCode: 'TA561',
      icaoCode: 'TAI561',
      date: '2026-12-26',
      origin: sfo,
      destination: sal,
    },
    sePlanState,
    nowMs
  );
  assert.equal(ta561Vm.route.destIata, 'SAL');
  assert.equal(ta561Vm.route.destTimeZone, 'America/El_Salvador');
  assert.equal(ta561Vm.briefing.headerMeta, 'NORMAL OPS');

  // GUA airport record resolves cleanly for TA504 (SFO -> GUA)
  const ta504Vm = buildFlightDetailViewModel(
    {
      id: 'preview_TA504_2026-12-26',
      flightCode: 'TA504',
      icaoCode: 'TAI504',
      date: '2026-12-26',
      origin: sfo,
      destination: gua,
    },
    sePlanState,
    nowMs
  );
  assert.equal(ta504Vm.route.destIata, 'GUA');
  assert.equal(ta504Vm.route.destTimeZone, 'America/Guatemala');
});

test('QA-020: parses Eurocontrol alphanumeric ATC callsigns, preserves commercial CDG traffic, registers EJU/SJO, and excludes registrations', () => {
  const cases = [
    ['AFR23QF', 'AF23QF', 'AFR23QF', 'AF', 'AFR', 'Air France'],
    ['AFR72QZ', 'AF72QZ', 'AFR72QZ', 'AF', 'AFR', 'Air France'],
    ['AFR91PA', 'AF91PA', 'AFR91PA', 'AF', 'AFR', 'Air France'],
    ['EZY61TK', 'U261TK', 'EZY61TK', 'U2', 'EZY', 'easyJet'],
    ['EJU72TJ', 'EC72TJ', 'EJU72TJ', 'EC', 'EJU', 'easyJet Europe'],
    ['BAW83LM', 'BA83LM', 'BAW83LM', 'BA', 'BAW', 'British Airways'],
    ['DLH4XY', 'LH4XY', 'DLH4XY', 'LH', 'DLH', 'Lufthansa'],
  ];

  for (const [raw, iataCode, icaoCode, airlineIata, airlineIcao, airlineName] of cases) {
    const parsed = parseFlightCode(raw);
    assert.ok(parsed, `Expected ${raw} to parse`);
    assert.equal(parsed.iataCode, iataCode);
    assert.equal(parsed.icaoCode, icaoCode);
    assert.equal(parsed.airlineIata, airlineIata);
    assert.equal(parsed.airlineIcao, airlineIcao);
    assert.equal(parsed.airlineName, airlineName);
    assert.ok(parsed.callsignCandidates.includes(icaoCode));
    assert.equal(isCommercialAircraft(raw, parsed, { category: 'A3' }), true, `${raw} must be commercial`);

    // 2-char IATA round-trip used by client lookupFlight(parsed.iataCode)
    const roundTrip = parseFlightCode(iataCode);
    assert.ok(roundTrip, `Expected ${iataCode} round-trip to parse`);
    assert.equal(roundTrip.icaoCode, icaoCode);
    assert.ok(roundTrip.callsignCandidates.includes(icaoCode));
  }

  // Leading-zero Eurocontrol suffix preserves padded ICAO candidate for adsbdb/live lookup
  const padded = parseFlightCode('AFR03QF');
  assert.equal(padded?.icaoCode, 'AFR3QF');
  assert.ok(padded?.callsignCandidates.includes('AFR3QF'));
  assert.ok(padded?.callsignCandidates.includes('AFR03QF'));

  // 3 digits + 2 letters & unknown A3 Eurocontrol airline pass; 4 digits + 2 letters rejected
  const unknownEuro = parseFlightCode('ZZQ45CD');
  assert.equal(unknownEuro?.icaoCode, 'ZZQ45CD');
  assert.equal(isCommercialAircraft('ZZQ45CD', unknownEuro, { category: 'A3' }), true);
  assert.equal(isCommercialAircraft('ZZQ45CD', unknownEuro, { category: 'A1' }), false);
  assert.equal(parseFlightCode('BAW123AB')?.icaoCode, 'BAW123AB');
  assert.equal(parseFlightCode('BAW1234AB'), null);

  // SJO (Spring Airlines Japan, IATA IJ) observed live at HND resolves airline name and icon monogram
  const sjo445 = parseFlightCode('SJO445');
  assert.equal(sjo445?.iataCode, 'IJ445');
  assert.equal(sjo445?.icaoCode, 'SJO445');
  assert.equal(sjo445?.airlineName, 'Spring Airlines Japan');
  assert.ok(renderAirlineIconSvg('SJO445', 'Spring Airlines Japan').includes('>IJ<'));
  assert.ok(renderAirlineIconSvg('EJU72TJ', 'easyJet Europe').includes('>EC<'));

  // Aircraft registrations remain strictly excluded from parseFlightCode & commercial classification
  for (const reg of ['N172SP', 'N412QS', 'C172SP', 'G-EUUX', 'GEUUX', 'F-HZUA', 'FHZUA', 'EI-EBA', 'EIEBA', 'ZZ23AB']) {
    assert.equal(parseFlightCode(reg), null, `${reg} must not parse as flight code`);
    assert.equal(isCommercialAircraft(reg, null, { category: 'A3' }), false, `${reg} must not classify as commercial`);
  }
  assert.equal(isCommercialAircraft('JA801A', parseFlightCode('JA801A'), { category: 'A3' }), false);
  assert.equal(isCommercialAircraft('AFR23QF', parseFlightCode('AFR23QF'), { r: 'AFR23QF', category: 'A3' }), false);

  // End-to-end CDG Commercial-only filter keeps all 5 live European alphanumeric flights
  const cdg = findAirportByCode('CDG');
  const cdgActivity = filterAirportActivity(
    classifyAirportAircraft(
      [
        { hex: '390001', flight: 'AFR23QF ', lat: 49.02, lon: 2.58, alt_baro: 2200, baro_rate: 1800, gs: 185, track: 266, t: 'A320', category: 'A3' },
        { hex: '390002', flight: 'AFR72QZ ', lat: 49.00, lon: 2.66, alt_baro: 1800, baro_rate: -750, gs: 145, track: 266, t: 'A320', category: 'A3' },
        { hex: '390003', flight: 'AFR91PA ', lat: 49.03, lon: 2.49, alt_baro: 3100, baro_rate: 2100, gs: 205, track: 266, t: 'BCS3', category: 'A3' },
        { hex: '400001', flight: 'EZY61TK ', lat: 49.00, lon: 2.43, alt_baro: 2800, baro_rate: 1600, gs: 190, track: 266, t: 'A319', category: 'A3' },
        { hex: '440001', flight: 'EJU72TJ ', lat: 49.01, lon: 2.69, alt_baro: 2400, baro_rate: -800, gs: 148, track: 266, t: 'A320', category: 'A3' },
        { hex: '400099', flight: 'G-EZTA  ', r: 'G-EZTA', lat: 49.01, lon: 2.54, alt_baro: 'ground', gs: 12, track: 266, t: 'A320', category: 'A3' },
        { hex: '4ca001', flight: 'EI-EBA  ', r: 'EI-EBA', lat: 49.01, lon: 2.56, alt_baro: 'ground', gs: 10, track: 266, t: 'B738', category: 'A3' },
      ],
      cdg
    ),
    { commercialOnly: true }
  );
  const keptCodes = [
    ...cdgActivity.takingOff,
    ...cdgActivity.approaching,
    ...cdgActivity.taxiing,
    ...cdgActivity.ground,
    ...cdgActivity.overflight,
  ].map((a) => a.icaoCode);
  for (const cs of ['AFR23QF', 'AFR72QZ', 'AFR91PA', 'EZY61TK', 'EJU72TJ']) {
    assert.ok(keptCodes.includes(cs), `Expected ${cs} to remain visible under Commercial-only filter at CDG`);
  }
  assert.equal(keptCodes.includes('G-EZTA'), false);
  assert.equal(keptCodes.includes('EI-EBA'), false);
});

test('QA-021: maps CDG/JFK/HND/ORY/LGA runway catalogs accurately and enforces coherent non-opposing flow on unmapped virtual runways', () => {
  const assertCoherentIds = (headingsById, depIds, arrIds, label) => {
    const entries = [...depIds, ...arrIds]
      .filter((id) => headingsById.has(id))
      .map((id) => ({ id, hdg: headingsById.get(id) }));
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        const diff = angularDiffDeg(entries[i].hdg, entries[j].hdg);
        assert.ok(
          diff < 135,
          `${label}: opposing runways ${entries[i].id} (${Math.round(entries[i].hdg)}°) and ${entries[j].id} (${Math.round(entries[j].hdg)}°) diff=${Math.round(diff)}°`
        );
      }
    }
  };

  // 1. Global hub runway catalogs present with complete runway ends
  const expectedEnds = {
    CDG: ['08L', '26R', '08R', '26L', '09L', '27R', '09R', '27L'],
    JFK: ['31L', '13R', '31R', '13L', '22L', '22R', '04L', '04R'],
    HND: ['34L', '34R', '05', '23', '16R', '16L', '22', '04'],
    ORY: ['06', '24', '07', '25', '02', '20'],
    LGA: ['04', '22', '13', '31'],
  };
  for (const [iata, ids] of Object.entries(expectedEnds)) {
    const rwys = AIRPORT_RUNWAYS[iata];
    assert.ok(Array.isArray(rwys), `Expected AIRPORT_RUNWAYS.${iata}`);
    assert.deepEqual(
      rwys.map((r) => r.id).sort(),
      [...ids].sort(),
      `Mismatch for ${iata} runway ends`
    );
  }

  // 2. CDG West-flow and East-flow assign real runways (never virtual 10/28) and keep inner DEP / outer ARR
  const cdg = findAirportByCode('CDG');
  const cdgHeadings = new Map(
    AIRPORT_RUNWAYS.CDG.map((r) => [r.id, initialBearingDeg(r.threshLat, r.threshLon, r.endLat, r.endLon)])
  );
  const cdgWest = classifyAirportAircraft(
    [
      { hex: 'cdg_d1', flight: 'AFR23QF ', lat: 48.9942, lon: 2.5250, alt_baro: 1800, baro_rate: 2000, gs: 185, track: 265, t: 'A320', category: 'A3' },
      { hex: 'cdg_d2', flight: 'AFR91PA ', lat: 49.0195, lon: 2.4950, alt_baro: 1900, baro_rate: 2100, gs: 190, track: 265, t: 'BCS3', category: 'A3' },
      { hex: 'cdg_a1', flight: 'AFR72QZ ', lat: 48.9970, lon: 2.6550, alt_baro: 1400, baro_rate: -750, gs: 145, track: 265, t: 'A320', category: 'A3' },
      { hex: 'cdg_a2', flight: 'EJU72TJ ', lat: 49.0290, lon: 2.6200, alt_baro: 1600, baro_rate: -780, gs: 148, track: 265, t: 'A320', category: 'A3' },
      // Opposing East-flow stray climb must be excluded from active flow
      { hex: 'cdg_opp', flight: 'BAW100  ', lat: 49.0000, lon: 2.6300, alt_baro: 2500, baro_rate: 1700, gs: 190, track: 85, t: 'A319', category: 'A3' },
    ],
    cdg
  );
  const cdgWestQ = buildRunwayQueues(cdgWest, cdg);
  assert.equal(cdgWestQ.runways.length, 8);
  assert.deepEqual([...cdgWestQ.activeRunways.departures].sort(), ['26R', '27L']);
  assert.deepEqual([...cdgWestQ.activeRunways.arrivals].sort(), ['26L', '27R']);
  assert.equal(cdgWestQ.activeRunways.departures.includes('10'), false);
  assert.equal(cdgWestQ.activeRunways.arrivals.includes('28'), false);
  assertCoherentIds(cdgHeadings, cdgWestQ.activeRunways.departures, cdgWestQ.activeRunways.arrivals, 'CDG West');
  assert.equal(cdgWestQ.departureQueue.find((a) => a.hex === 'cdg_opp')?.runwayId, null);

  const cdgEast = classifyAirportAircraft(
    [
      { hex: 'cdg_ed', flight: 'AFR100  ', lat: 48.9998, lon: 2.6200, alt_baro: 1800, baro_rate: 2000, gs: 185, track: 85, t: 'A320', category: 'A3' },
      { hex: 'cdg_ea', flight: 'AFR200  ', lat: 49.0220, lon: 2.4700, alt_baro: 1400, baro_rate: -750, gs: 145, track: 85, t: 'A320', category: 'A3' },
    ],
    cdg
  );
  const cdgEastQ = buildRunwayQueues(cdgEast, cdg);
  assert.deepEqual(cdgEastQ.activeRunways.departures, ['08L']);
  assert.deepEqual(cdgEastQ.activeRunways.arrivals, ['09L']);

  // 3. JFK Southeast Plan assigns 13L arrival and 13R departure cleanly
  const jfk = findAirportByCode('JFK');
  const jfk13 = classifyAirportAircraft(
    [
      { hex: 'jfk_a13l', flight: 'DAL400  ', lat: 40.677, lon: -73.822, alt_baro: 1200, baro_rate: -720, gs: 145, track: 126, t: 'A321', category: 'A3' },
      { hex: 'jfk_d13r', flight: 'JBU500  ', lat: 40.614, lon: -73.742, alt_baro: 1600, baro_rate: 2100, gs: 185, track: 126, t: 'A21N', category: 'A3' },
    ],
    jfk
  );
  const jfk13Q = buildRunwayQueues(jfk13, jfk);
  assert.deepEqual(jfk13Q.activeRunways.arrivals, ['13L']);
  assert.deepEqual(jfk13Q.activeRunways.departures, ['13R']);

  // 4. HND South/West wind assigns 23 and 04 accurately
  const hnd = findAirportByCode('HND');
  const hnd23 = classifyAirportAircraft(
    [
      { hex: 'hnd_a23', flight: 'ANA300  ', lat: 35.560, lon: 139.836, alt_baro: 1200, baro_rate: -700, gs: 142, track: 228, t: 'B789', category: 'A5' },
    ],
    hnd
  );
  const hnd23Q = buildRunwayQueues(hnd23, hnd);
  assert.deepEqual(hnd23Q.activeRunways.arrivals, ['23']);

  const hnd04 = classifyAirportAircraft(
    [
      { hex: 'hnd_d04', flight: 'JAL400  ', lat: 35.570, lon: 139.803, alt_baro: 1500, baro_rate: 2200, gs: 180, track: 48, t: 'B763', category: 'A5' },
    ],
    hnd
  );
  const hnd04Q = buildRunwayQueues(hnd04, hnd);
  assert.deepEqual(hnd04Q.activeRunways.departures, ['04']);

  // 5. Unmapped airport virtual runway fallback enforces coherent non-opposing active flow (exact live DEP 10·09 / ARR 28 repro)
  const unmapped = findAirportByCode('AUS');
  assert.equal(AIRPORT_RUNWAYS.AUS, undefined);
  const virtualHeadings = new Map(
    Array.from({ length: 36 }, (_, i) => [String(i + 1).padStart(2, '0'), ((i + 1) % 36) * 10])
  );
  const opposingVirtual = classifyAirportAircraft(
    [
      { hex: 'v_d10', flight: 'SWA10   ', lat: unmapped.lat, lon: unmapped.lon + 0.02, alt_baro: 1800, baro_rate: 1900, gs: 185, track: 100, category: 'A3' },
      { hex: 'v_d09', flight: 'SWA09   ', lat: unmapped.lat + 0.01, lon: unmapped.lon + 0.02, alt_baro: 1800, baro_rate: 1900, gs: 185, track: 90, category: 'A3' },
      { hex: 'v_a28', flight: 'DAL28   ', lat: unmapped.lat, lon: unmapped.lon + 0.05, alt_baro: 1500, baro_rate: -750, gs: 145, track: 280, category: 'A3' },
    ],
    unmapped
  );
  const virtualQ = buildRunwayQueues(opposingVirtual, unmapped);
  assert.deepEqual([...virtualQ.activeRunways.departures].sort(), ['09', '10']);
  assert.deepEqual(virtualQ.activeRunways.arrivals, []);
  assertCoherentIds(virtualHeadings, virtualQ.activeRunways.departures, virtualQ.activeRunways.arrivals, 'AUS opposing virtual');
  const rejectedArr = virtualQ.arrivalQueue.find((a) => a.hex === 'v_a28');
  assert.equal(rejectedArr?.runwayId, null);
  assert.equal(rejectedArr?.queueLabel, 'INBOUND');

  // Wrap-around 36/01 cluster defeats opposing 18; orthogonal 09/18 allowed together; 1:1 tie never emits both
  const wrapVirtual = classifyAirportAircraft(
    [
      { hex: 'v_36', flight: 'SWA36   ', lat: unmapped.lat + 0.02, lon: unmapped.lon, alt_baro: 1800, baro_rate: 1900, gs: 185, track: 359, category: 'A3' },
      { hex: 'v_01', flight: 'SWA01   ', lat: unmapped.lat + 0.02, lon: unmapped.lon + 0.01, alt_baro: 1800, baro_rate: 1900, gs: 185, track: 10, category: 'A3' },
      { hex: 'v_18', flight: 'DAL18   ', lat: unmapped.lat + 0.05, lon: unmapped.lon, alt_baro: 1500, baro_rate: -750, gs: 145, track: 180, category: 'A3' },
    ],
    unmapped
  );
  const wrapQ = buildRunwayQueues(wrapVirtual, unmapped);
  assert.deepEqual([...wrapQ.activeRunways.departures].sort(), ['01', '36']);
  assert.deepEqual(wrapQ.activeRunways.arrivals, []);

  const orthoQ = buildRunwayQueues(
    {
      takingOff: [{ hex: 'o_09', headingDeg: 90, distanceNm: 2, phase: 'taking_off' }],
      approaching: [{ hex: 'o_18', headingDeg: 180, distanceNm: 3, phase: 'approaching' }],
      taxiing: [],
      ground: [],
      overflight: [],
    },
    unmapped
  );
  assert.deepEqual(orthoQ.activeRunways, { departures: ['09'], arrivals: ['18'] });

  const tieQ = buildRunwayQueues(
    {
      takingOff: [{ hex: 't_10', headingDeg: 100, distanceNm: 2, phase: 'taking_off' }],
      approaching: [{ hex: 't_28', headingDeg: 280, distanceNm: 3, phase: 'approaching' }],
      taxiing: [],
      ground: [],
      overflight: [],
    },
    unmapped
  );
  assert.equal(tieQ.activeRunways.departures.length + tieQ.activeRunways.arrivals.length, 1);
  assertCoherentIds(virtualHeadings, tieQ.activeRunways.departures, tieQ.activeRunways.arrivals, 'AUS 1:1 tie');

  const noHeadingQ = buildRunwayQueues(
    {
      takingOff: [{ hex: 'nh_1', headingDeg: null, distanceNm: 2, phase: 'taking_off' }],
      approaching: [],
      taxiing: [],
      ground: [],
      overflight: [],
    },
    unmapped
  );
  assert.deepEqual(noHeadingQ.activeRunways, { departures: ['RWY'], arrivals: [] });
});

test('QA-022: HPN/TEB/ISP and LBG peer metro filtering blocks JFK/CDG queue leaks and validates routes accurately', () => {
  const destPoint = (lat, lon, brgDeg, distNm) => {
    const earthNm = 3440.065;
    const b = toRadians(brgDeg);
    const d = distNm / earthNm;
    const la1 = toRadians(lat);
    const lo1 = toRadians(lon);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: toDegrees(la2), lon: toDegrees(lo2) };
  };

  // 1. Metadata & timezone integrity: HPN/TEB/ISP in AIRPORTS; LBG remains in PEER_ONLY_AIRPORTS
  const jfk = findAirportByCode('JFK');
  const lga = findAirportByCode('LGA');
  const ewr = findAirportByCode('EWR');
  const hpn = findAirportByCode('HPN');
  const teb = findAirportByCode('TEB');
  const isp = findAirportByCode('ISP');
  const chs = findAirportByCode('CHS');
  const pbi = findAirportByCode('PBI');
  const mco = findAirportByCode('MCO');
  const lhr = findAirportByCode('LHR');
  const cdg = findAirportByCode('CDG');
  const lbg = PEER_ONLY_AIRPORTS.find((ap) => ap.iata === 'LBG');

  assert.ok(hpn && hpn.icao === 'KHPN' && resolveAirportTimeZone(hpn) === 'America/New_York');
  assert.ok(teb && teb.icao === 'KTEB' && resolveAirportTimeZone(teb) === 'America/New_York');
  assert.ok(isp && isp.icao === 'KISP' && resolveAirportTimeZone(isp) === 'America/New_York');
  assert.equal(AIRPORTS.some((ap) => ap.iata === 'LBG'), false);
  assert.ok(lbg && lbg.icao === 'LFPB' && resolveAirportTimeZone(lbg) === 'Europe/Paris');
  for (const code of ['HPN', 'TEB', 'ISP', 'LBG']) {
    assert.ok(PEER_CORRIDOR_RUNWAYS[code]?.length >= 4, `Expected >=4 peer corridor runways for ${code}`);
  }

  // 2. Live JFK QA-022 probe: MX1366 climbing out of HPN (18.6 nm from JFK, ~7.2 nm from HPN, alt 10,600 ft, hdg 190°)
  const brgJfkToHpn = initialBearingDeg(jfk.lat, jfk.lon, hpn.lat, hpn.lon);
  const mxPt = destPoint(jfk.lat, jfk.lon, brgJfkToHpn, 18.6);
  const mx1366 = {
    hex: 'a13660',
    flight: 'MXY1366 ',
    lat: mxPt.lat,
    lon: mxPt.lon,
    alt_baro: 10600,
    baro_rate: 1800,
    gs: 290,
    track: 190,
    t: 'BCS3',
    category: 'A3',
  };
  const jfkMxRes = classifyAirportAircraft([mx1366], jfk);
  assert.equal(jfkMxRes.takingOff.length, 0, 'MX1366 departing HPN at 10,600 ft must not leak into JFK takingOff');
  assert.equal(jfkMxRes.overflight.length, 1);
  assert.equal(classifyAirportAircraft([mx1366], hpn).takingOff.length, 1, 'MX1366 remains takingOff when viewing HPN');

  // Real JFK northbound departure climbing past HPN (heading away from JFK) must NOT be suppressed
  const jfkNorthClimb = {
    hex: 'a99001',
    flight: 'JBU123  ',
    lat: mxPt.lat,
    lon: mxPt.lon,
    alt_baro: 10600,
    baro_rate: 1900,
    gs: 295,
    track: Math.round(brgJfkToHpn),
    t: 'A320',
    category: 'A3',
  };
  assert.equal(
    classifyAirportAircraft([jfkNorthClimb], jfk).takingOff.length,
    1,
    'Real JFK departure climbing northbound over HPN must stay in JFK takingOff'
  );

  // 3. Low-altitude HPN/TEB/ISP ground, takeoff, and approach corridor flights excluded from JFK
  const hpnGround = { hex: 'hpngnd', flight: 'MXY101  ', lat: hpn.lat, lon: hpn.lon, alt_baro: 'ground', gs: 12, track: 160, category: 'A3' };
  const tebGround = { hex: 'tebgnd', flight: 'N450GA  ', lat: teb.lat, lon: teb.lon, alt_baro: 'ground', gs: 8, track: 190, category: 'A2' };
  const ispGround = { hex: 'ispgnd', flight: 'SWA801  ', lat: isp.lat, lon: isp.lon, alt_baro: 'ground', gs: 15, track: 240, category: 'A3' };
  assert.equal(classifyAirportAircraft([hpnGround, tebGround, ispGround], jfk).taxiing.length, 0);
  assert.equal(classifyAirportAircraft([hpnGround, tebGround, ispGround], jfk).ground.length, 0);

  for (const [peer, rwyId] of [[hpn, '16'], [teb, '19'], [isp, '24']]) {
    const rwy = getCorridorRunways(peer.iata).find((r) => r.id === rwyId);
    const th = initialBearingDeg(rwy.threshLat, rwy.threshLon, rwy.endLat, rwy.endLon);
    const depPt = destPoint(rwy.endLat, rwy.endLon, th, 6.0);
    const arrPt = destPoint(rwy.threshLat, rwy.threshLon, (th + 180) % 360, 6.0);
    const depAc = { hex: `${peer.iata}d`, flight: 'MXY200  ', lat: depPt.lat, lon: depPt.lon, alt_baro: 3200, baro_rate: 1800, gs: 200, track: th, category: 'A3' };
    const arrAc = { hex: `${peer.iata}a`, flight: 'MXY201  ', lat: arrPt.lat, lon: arrPt.lon, alt_baro: 2200, baro_rate: -750, gs: 150, track: th, category: 'A3' };
    assert.equal(classifyAirportAircraft([depAc], jfk).takingOff.length, 0, `${peer.iata} ${rwyId} climb must not enter JFK takingOff`);
    assert.equal(classifyAirportAircraft([arrAc], jfk).approaching.length, 0, `${peer.iata} ${rwyId} final must not enter JFK approaching`);
  }

  // 4. Live CDG QA-022 probe: VJT946 approaching LBG (4.5 nm SW of CDG, 0.34 nm from LBG)
  const brgCdgToLbg = initialBearingDeg(cdg.lat, cdg.lon, lbg.lat, lbg.lon);
  const vjtPt = destPoint(cdg.lat, cdg.lon, brgCdgToLbg, 4.5);
  const vjt946 = {
    hex: '4d2946',
    flight: 'VJT946  ',
    lat: vjtPt.lat,
    lon: vjtPt.lon,
    alt_baro: 900,
    baro_rate: -650,
    gs: 128,
    track: 248,
    t: 'GL6T',
    category: 'A2',
  };
  const cdgVjtRes = classifyAirportAircraft([vjt946], cdg);
  assert.equal(cdgVjtRes.approaching.length, 0, 'VJT946 approaching LBG (4.5 nm from CDG) must not appear as CDG ARR');
  assert.equal(cdgVjtRes.overflight.length, 1);

  // 5. Route validation: peer origins/destinations rejected at hub, LBG recognized, real hub finals preserved
  const jfkClimb = { lat: 40.66, lon: -73.79, altFt: 1500, verticalRateFpm: 2000, groundSpeedKt: 185, onGround: false };
  for (const [peerOrig, peerDest] of [[hpn, chs], [teb, pbi], [isp, mco]]) {
    const res = resolveAuthoritativeRoute({
      staticRoute: { provider: 'adsbdb.com', origin: peerOrig, destination: peerDest },
      liveAdsb: jfkClimb,
      context: { airportIata: 'JFK', phase: 'taking_off' },
    });
    assert.equal(res.routeStatus, 'stale_rejected', `Expected ${peerOrig.iata}->${peerDest.iata} rejected for JFK departure`);
    assert.equal(res.origin.iata, 'JFK');
  }
  assert.equal(
    isRouteConsistentWithPosition(hpn, chs, null, { airportIata: 'JFK', phase: 'taking_off' }),
    false
  );
  // Genuine MX1366 physically closer to HPN validates under HPN/contextless lookups, never as a JFK departure (QA-025)
  const mxLive = { lat: mxPt.lat, lon: mxPt.lon, altFt: 10600, verticalRateFpm: 1800, groundSpeedKt: 290, onGround: false };
  assert.equal(isRouteConsistentWithPosition(hpn, chs, mxLive, { airportIata: 'HPN', phase: 'taking_off' }), true);
  assert.equal(isRouteConsistentWithPosition(hpn, chs, mxLive, {}), true);
  assert.equal(isRouteConsistentWithPosition(hpn, chs, mxLive, { airportIata: 'JFK', phase: 'taking_off' }), false);

  // LBG is recognized as nearest peer airport in routeValidator (contextless ground lookup)
  const parkedLbg = { lat: lbg.lat, lon: lbg.lon, altFt: 0, verticalRateFpm: 0, groundSpeedKt: 0, onGround: true };
  const lbgStaleRes = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: cdg, destination: lhr },
    liveAdsb: parkedLbg,
    context: {},
  });
  assert.equal(lbgStaleRes.routeStatus, 'stale_rejected', 'Parked aircraft at LBG must reject stale CDG->LHR');
  assert.equal(lbgStaleRes.origin.iata, 'LBG');

  const cdgArr = { lat: 49.00, lon: 2.61, altFt: 1200, verticalRateFpm: -700, groundSpeedKt: 140, onGround: false };
  assert.equal(isRouteConsistentWithPosition(lhr, lbg, cdgArr, { airportIata: 'CDG', phase: 'approaching' }), false);

  // Real hub finals passing near peer airfields (CDG 08R -5nm near LBG, EWR 22R -9nm & LGA 13 -7nm near TEB) stay valid
  const cdg08R = AIRPORT_RUNWAYS.CDG.find((r) => r.id === '08R');
  const cdg08RTh = initialBearingDeg(cdg08R.threshLat, cdg08R.threshLon, cdg08R.endLat, cdg08R.endLon);
  const cdgFinalPt = destPoint(cdg08R.threshLat, cdg08R.threshLon, (cdg08RTh + 180) % 360, 5.0);
  assert.equal(
    isRouteConsistentWithPosition(lhr, cdg, { lat: cdgFinalPt.lat, lon: cdgFinalPt.lon, altFt: 1500, verticalRateFpm: -750, groundSpeedKt: 155, onGround: false }, { airportIata: 'CDG', phase: 'approaching' }),
    true,
    'Legitimate CDG 08R 5nm final passing near LBG must stay valid'
  );
  const ewr22R = AIRPORT_RUNWAYS.EWR.find((r) => r.id === '22R');
  const ewr22RTh = initialBearingDeg(ewr22R.threshLat, ewr22R.threshLon, ewr22R.endLat, ewr22R.endLon);
  const ewrFinalPt = destPoint(ewr22R.threshLat, ewr22R.threshLon, (ewr22RTh + 180) % 360, 9.0);
  assert.equal(
    isRouteConsistentWithPosition(mco, ewr, { lat: ewrFinalPt.lat, lon: ewrFinalPt.lon, altFt: 2800, verticalRateFpm: -800, groundSpeedKt: 170, onGround: false }, { airportIata: 'EWR', phase: 'approaching' }),
    true,
    'Legitimate EWR 22R 9nm final passing near TEB must stay valid'
  );
  const lga13 = AIRPORT_RUNWAYS.LGA.find((r) => r.id === '13');
  const lga13Th = initialBearingDeg(lga13.threshLat, lga13.threshLon, lga13.endLat, lga13.endLon);
  const lgaFinalPt = destPoint(lga13.threshLat, lga13.threshLon, (lga13Th + 180) % 360, 7.0);
  assert.equal(
    isRouteConsistentWithPosition(chs, lga, { lat: lgaFinalPt.lat, lon: lgaFinalPt.lon, altFt: 2200, verticalRateFpm: -750, groundSpeedKt: 165, onGround: false }, { airportIata: 'LGA', phase: 'approaching' }),
    true,
    'Legitimate LGA 13 7nm final passing near TEB must stay valid'
  );
});

test('QA-023: enforces snapshot-wide non-opposing runway coherence across JFK/HND queues & fallbacks and locks fast takeoff rolls', () => {
  const jfk = findAirportByCode('JFK');
  const hnd = findAirportByCode('HND');

  const destPoint = (lat, lon, brgDeg, distNm) => {
    const earthNm = 3440.065;
    const b = toRadians(brgDeg);
    const d = distNm / earthNm;
    const la1 = toRadians(lat);
    const lo1 = toRadians(lon);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: toDegrees(la2), lon: toDegrees(lo2) };
  };

  const assertSnapshotCoherent = (airport, q, label) => {
    const byId = new Map(AIRPORT_RUNWAYS[airport.iata].map((r) => [r.id, r]));
    const allIds = [
      ...q.activeRunways.departures,
      ...q.activeRunways.arrivals,
      ...q.departureQueue.map((ac) => ac.runwayId),
      ...q.arrivalQueue.map((ac) => ac.runwayId),
    ].filter(Boolean);
    const uniqueEntries = [...new Set(allIds)]
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((r) => ({ id: r.id, hdg: initialBearingDeg(r.threshLat, r.threshLon, r.endLat, r.endLon) }));
    for (let i = 0; i < uniqueEntries.length; i += 1) {
      for (let j = i + 1; j < uniqueEntries.length; j += 1) {
        const diff = angularDiffDeg(uniqueEntries[i].hdg, uniqueEntries[j].hdg);
        assert.ok(
          diff < 135,
          `${label}: opposing runways ${uniqueEntries[i].id} (${Math.round(uniqueEntries[i].hdg)}°) and ${uniqueEntries[j].id} (${Math.round(uniqueEntries[j].hdg)}°) diff=${Math.round(diff)}° (all=${uniqueEntries.map((e) => e.id).join(',')})`
        );
      }
    }
  };

  const jfk22R = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '22R');
  const jfk22L = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '22L');
  const jfk13R = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '13R');
  const jfk13L = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '13L');
  const jfk31L = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '31L');
  const jfk31R = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '31R');
  const hnd34R = AIRPORT_RUNWAYS.HND.find((r) => r.id === '34R');

  const hdg22R = initialBearingDeg(jfk22R.threshLat, jfk22R.threshLon, jfk22R.endLat, jfk22R.endLon);
  const hdg22L = initialBearingDeg(jfk22L.threshLat, jfk22L.threshLon, jfk22L.endLat, jfk22L.endLon);
  const hdg13L = initialBearingDeg(jfk13L.threshLat, jfk13L.threshLon, jfk13L.endLat, jfk13L.endLon);
  const hdg31R = initialBearingDeg(jfk31R.threshLat, jfk31R.threshLon, jfk31R.endLat, jfk31R.endLon);
  const hdg34R = initialBearingDeg(hnd34R.threshLat, hnd34R.threshLon, hnd34R.endLat, hnd34R.endLon);

  // 1. Live JFK Browser R3 repro: DEP 22R · ARR 22L with YX4405 taxiing near 13R and AF6N taxiing near 31L
  //    must NEVER assign both 13R and 31L in the same DEP queue snapshot.
  const jfk22DepPt = destPoint(jfk22R.endLat, jfk22R.endLon, hdg22R, 2.0);
  const jfk22ArrPt = destPoint(jfk22L.threshLat, jfk22L.threshLon, (hdg22L + 180) % 360, 3.0);
  const jfkBrowserQ = buildRunwayQueues(
    {
      takingOff: [
        { hex: 'd22r', callsign: 'JBU100', lat: jfk22DepPt.lat, lon: jfk22DepPt.lon, altFt: 1400, headingDeg: Math.round(hdg22R), groundSpeedKt: 185, phase: 'taking_off', distanceNm: 2.5 },
      ],
      approaching: [
        { hex: 'a22l', callsign: 'DAL200', lat: jfk22ArrPt.lat, lon: jfk22ArrPt.lon, altFt: 1200, headingDeg: Math.round(hdg22L), groundSpeedKt: 145, phase: 'approaching', distanceNm: 3.5 },
      ],
      taxiing: [
        { hex: 'yx4405', callsign: 'YX4405', lat: jfk13R.threshLat, lon: jfk13R.threshLon, altFt: 0, onGround: true, headingDeg: 126, groundSpeedKt: 10, phase: 'taxiing', distanceNm: 1.0 },
        { hex: 'af6n', callsign: 'AF6N', lat: jfk31L.threshLat, lon: jfk31L.threshLon, altFt: 0, onGround: true, headingDeg: 306, groundSpeedKt: 12, phase: 'taxiing', distanceNm: 1.0 },
      ],
      ground: [],
      overflight: [],
    },
    jfk
  );
  assert.deepEqual(jfkBrowserQ.activeRunways, { departures: ['22R'], arrivals: ['22L'] });
  assertSnapshotCoherent(jfk, jfkBrowserQ, 'JFK Browser R3 22R/22L');
  const assignedJfkDepIds = new Set(jfkBrowserQ.departureQueue.map((ac) => ac.runwayId));
  assert.equal(assignedJfkDepIds.has('13R') && assignedJfkDepIds.has('31L'), false);

  // Stronger 13R cluster (2 aircraft lined up/holding on 13R vs 1 distant taxiing near 31L) chooses 13R over 31L
  const jfk13WinsQ = buildRunwayQueues(
    {
      takingOff: [
        { hex: 'd22r', callsign: 'JBU100', lat: jfk22DepPt.lat, lon: jfk22DepPt.lon, altFt: 1400, headingDeg: Math.round(hdg22R), groundSpeedKt: 185, phase: 'taking_off', distanceNm: 2.5 },
      ],
      approaching: [
        { hex: 'a22l', callsign: 'DAL200', lat: jfk22ArrPt.lat, lon: jfk22ArrPt.lon, altFt: 1200, headingDeg: Math.round(hdg22L), groundSpeedKt: 145, phase: 'approaching', distanceNm: 3.5 },
      ],
      taxiing: [
        { hex: 't13a', callsign: 'RPA4405', lat: jfk13R.threshLat, lon: jfk13R.threshLon, altFt: 0, onGround: true, headingDeg: 126, groundSpeedKt: 8, phase: 'taxiing', distanceNm: 1.0 },
        { hex: 't13b', callsign: 'JBU1111', lat: jfk13R.threshLat + 0.001, lon: jfk13R.threshLon - 0.001, altFt: 0, onGround: true, headingDeg: 126, groundSpeedKt: 11, phase: 'taxiing', distanceNm: 1.1 },
        { hex: 't31', callsign: 'AFR6N', lat: jfk31L.threshLat - 0.002, lon: jfk31L.threshLon + 0.002, altFt: 0, onGround: true, headingDeg: 306, groundSpeedKt: 9, phase: 'taxiing', distanceNm: 1.4 },
      ],
      ground: [],
      overflight: [],
    },
    jfk
  );
  assertSnapshotCoherent(jfk, jfk13WinsQ, 'JFK 13R majority cluster');
  assert.equal(jfk13WinsQ.departureQueue.find((ac) => ac.hex === 't13a')?.runwayId, '13R');
  assert.equal(jfk13WinsQ.departureQueue.find((ac) => ac.hex === 't13b')?.runwayId, '13R');
  assert.notEqual(jfk13WinsQ.departureQueue.find((ac) => ac.hex === 't31')?.runwayId, '31L');

  // 2. Live JFK Probe R3 repro: empty activeDepIds with ARR 22L voted, YX3452 unvoted approaching 13L,
  //    B61111 taxiing near 13R, and B620 rolling at 84 kt, hdg 211° down 22R past 0.45 nm.
  const yx3452Pt = destPoint(jfk13L.threshLat, jfk13L.threshLon, (hdg13L + 180) % 360, 12.5);
  const stray31RPt = destPoint(jfk31R.threshLat, jfk31R.threshLon, (hdg31R + 180) % 360, 9.0);
  const b620Pt = destPoint(jfk22R.threshLat, jfk22R.threshLon, hdg22R, 1.85);
  const jfkProbeQ = buildRunwayQueues(
    {
      takingOff: [],
      approaching: [
        { hex: 'a22l', callsign: 'DAL200', lat: jfk22ArrPt.lat, lon: jfk22ArrPt.lon, altFt: 1200, headingDeg: Math.round(hdg22L), groundSpeedKt: 145, phase: 'approaching', distanceNm: 3.5 },
        { hex: 'yx3452', callsign: 'YX3452', lat: yx3452Pt.lat, lon: yx3452Pt.lon, altFt: 3200, headingDeg: 175, groundSpeedKt: 165, phase: 'approaching', distanceNm: 12.5 },
        { hex: 'opp31r', callsign: 'DAL999', lat: stray31RPt.lat, lon: stray31RPt.lon, altFt: 4800, headingDeg: 250, groundSpeedKt: 190, phase: 'approaching', distanceNm: 9.0 },
      ],
      taxiing: [
        { hex: 'b61111', callsign: 'B61111', lat: jfk13R.threshLat, lon: jfk13R.threshLon, altFt: 0, onGround: true, headingDeg: 126, groundSpeedKt: 10, phase: 'taxiing', distanceNm: 1.0 },
        { hex: 'b620', callsign: 'B620', lat: b620Pt.lat, lon: b620Pt.lon, altFt: 0, onGround: true, headingDeg: 211, groundSpeedKt: 84, phase: 'taxiing', distanceNm: 0.8 },
      ],
      ground: [],
      overflight: [],
    },
    jfk
  );
  assertSnapshotCoherent(jfk, jfkProbeQ, 'JFK Probe R3 empty DEP fallback');
  assert.equal(jfkProbeQ.arrivalQueue.find((ac) => ac.hex === 'yx3452')?.runwayId, '13L');
  assert.equal(jfkProbeQ.arrivalQueue.find((ac) => ac.hex === 'opp31r')?.runwayId, null);
  assert.equal(jfkProbeQ.activeRunways.departures.includes('31L'), false);
  assert.equal(jfkProbeQ.departureQueue.find((ac) => ac.hex === 'b61111')?.runwayId, '13R');
  assert.equal(jfkProbeQ.departureQueue.find((ac) => ac.hex === 'b620')?.runwayId, '22R');

  // 3. Direct assignRunwayForAircraft() fast takeoff roll lock along entire runway length (vs slow taxiing <= 0.45 nm)
  assert.deepEqual(
    assignRunwayForAircraft(
      { lat: b620Pt.lat, lon: b620Pt.lon, headingDeg: 211, groundSpeedKt: 84, phase: 'taxiing' },
      jfk,
      AIRPORT_RUNWAYS.JFK,
      ['31L', '22R'],
      ['22L']
    ).runwayId,
    '22R'
  );
  // Exact 30 kt boundary stays locked on 22R past 0.45 nm; far past departure end falls out cleanly
  assert.equal(
    assignRunwayForAircraft(
      { lat: b620Pt.lat, lon: b620Pt.lon, headingDeg: 211, groundSpeedKt: 30, phase: 'taxiing' },
      jfk,
      AIRPORT_RUNWAYS.JFK,
      ['31L', '22R'],
      ['22L']
    ).runwayId,
    '22R'
  );
  const offRunwayPt = destPoint(jfk22R.endLat, jfk22R.endLon, hdg22R, 0.25);
  assert.notEqual(
    assignRunwayForAircraft(
      { lat: offRunwayPt.lat, lon: offRunwayPt.lon, headingDeg: 211, groundSpeedKt: 84, phase: 'taxiing' },
      jfk,
      AIRPORT_RUNWAYS.JFK,
      ['31L', '22R'],
      ['22L']
    ).runwayId,
    '22R'
  );

  // 4. Live HND Probe R3 repro: empty-vote hub with SQ636 approaching 34R (hdg 27°, 2450 ft)
  //    and high-alt TTW217 climbing on opposing 16R (7850 ft) must never emit opposing 16R/16L.
  const sqPt = destPoint(hnd34R.threshLat, hnd34R.threshLon, (hdg34R + 180) % 360, 5.0);
  const ttwPt = destPoint(hnd.lat, hnd.lon, 157, 4.0);
  const hndProbeQ = buildRunwayQueues(
    {
      takingOff: [
        { hex: 'ttw217', callsign: 'TTW217', lat: ttwPt.lat, lon: ttwPt.lon, altFt: 7850, headingDeg: 157, groundSpeedKt: 250, phase: 'taking_off', distanceNm: 4.0 },
      ],
      approaching: [
        { hex: 'sq636', callsign: 'SQ636', lat: sqPt.lat, lon: sqPt.lon, altFt: 2450, headingDeg: 27, groundSpeedKt: 160, phase: 'approaching', distanceNm: 5.0 },
      ],
      taxiing: [],
      ground: [],
      overflight: [],
    },
    hnd
  );
  assertSnapshotCoherent(hnd, hndProbeQ, 'HND Probe R3 empty-vote fallback');
  assert.equal(hndProbeQ.arrivalQueue.find((ac) => ac.hex === 'sq636')?.runwayId, '34R');
  assert.equal(hndProbeQ.departureQueue.find((ac) => ac.hex === 'ttw217')?.runwayId, null);
  assert.deepEqual(hndProbeQ.activeRunways.arrivals, ['34R']);
  assert.deepEqual(hndProbeQ.activeRunways.departures, ['05']);
  assert.equal(hndProbeQ.activeRunways.departures.includes('16R'), false);
  assert.equal(hndProbeQ.activeRunways.arrivals.includes('16L'), false);
});

test('QA-024: Route refresh preserves preview radar context (B6724 JFK FINAL #1 vs STI->BOS) and replaces stale_rejected endpoints/schedule (AF6N CDG->JFK)', () => {
  const jfk = findAirportByCode('JFK');
  const bos = findAirportByCode('BOS');
  const cdg = findAirportByCode('CDG');
  const sti = {
    iata: 'STI',
    icao: 'MDST',
    name: 'Cibao International',
    city: 'Santiago',
    country: 'DO',
    lat: 19.4061,
    lon: -70.6047,
  };
  const nowMs = Date.parse('2026-12-26T20:00:00Z');
  const isoNow = new Date(nowMs).toISOString();

  // 1. buildRouteRefreshContext preserves originating context for preview flights and returns {} for saved trips
  const b6724Preview = {
    id: 'preview_B6724_2026-12-26',
    isTemporaryPreview: true,
    source: 'airport_preview',
    flightCode: 'B6724',
    icaoCode: 'JBU724',
    airlineName: 'JetBlue Airways',
    date: '2026-12-26',
    origin: null,
    destination: jfk,
    previewContext: { airportIata: 'jfk', phase: 'approaching', holdingShort: true, runwayId: '22l' },
  };
  assert.deepEqual(buildRouteRefreshContext(b6724Preview), {
    airportIata: 'JFK',
    phase: 'approaching',
    runwayId: '22L',
  });
  assert.deepEqual(
    buildRouteRefreshContext({
      ...b6724Preview,
      previewContext: { airportIata: 'JFK', phase: 'taxiing', holdingShort: true, runwayId: '31L' },
    }),
    { airportIata: 'JFK', phase: 'taxiing', holdingShort: true, runwayId: '31L' }
  );
  assert.deepEqual(
    buildRouteRefreshContext({
      ...b6724Preview,
      isTemporaryPreview: false,
    }),
    {}
  );

  // 2. Preserving B6724 JFK approaching context rejects STI->BOS corridor even with shallow/null vrate or missing liveAdsb
  const destPoint = (lat, lon, brgDeg, distNm) => {
    const earthNm = 3440.065;
    const b = toRadians(brgDeg);
    const d = distNm / earthNm;
    const la1 = toRadians(lat);
    const lo1 = toRadians(lon);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: toDegrees(la2), lon: toDegrees(lo2) };
  };
  const b6724Ctx = buildRouteRefreshContext(b6724Preview);
  const jfk22L = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '22L');
  const hdg22L = initialBearingDeg(jfk22L.threshLat, jfk22L.threshLon, jfk22L.endLat, jfk22L.endLon);
  const final4nm = destPoint(jfk22L.threshLat, jfk22L.threshLon, (hdg22L + 180) % 360, 4.0);
  const shallowFinalAdsb = {
    hex: 'a99724',
    callsign: 'JBU724',
    lat: final4nm.lat,
    lon: final4nm.lon,
    altFt: 725,
    groundSpeedKt: 142,
    verticalRateFpm: -100,
    headingDeg: Math.round(hdg22L),
    onGround: false,
    updatedAt: isoNow,
  };
  for (const liveAdsb of [shallowFinalAdsb, null]) {
    const resolved = resolveAuthoritativeRoute({
      staticRoute: { provider: 'adsbdb.com', origin: sti, destination: bos },
      schedule: null,
      liveAdsb,
      context: b6724Ctx,
    });
    assert.equal(resolved.routeStatus, 'stale_rejected');
    assert.equal(resolved.origin, null);
    assert.equal(resolved.destination?.iata, 'JFK');
    assert.equal(resolved.rejectedRoute, 'STI → BOS');
  }

  // 3. mergeRefreshedRouteFlight replaces (never keeps via || prev) rejected origin/destination/schedule on AF6N preview
  const af6nStalePreview = {
    id: 'preview_AF6N_2026-12-26',
    isTemporaryPreview: true,
    source: 'airport_preview',
    flightCode: 'AF6N',
    icaoCode: 'AFR6N',
    airlineName: 'Air France',
    date: '2026-12-26',
    origin: cdg,
    destination: jfk,
    departureIso: '2026-12-26T10:00:00Z',
    arrivalIso: '2026-12-26T18:30:00Z',
    schedule: { provider: 'airlabs', status: 'landed', originIata: 'CDG', destIata: 'JFK' },
    routeStatus: 'verified_static',
    routeNote: null,
    rejectedRoute: null,
    previewContext: { airportIata: 'JFK', phase: 'taxiing', runwayId: '31L' },
    liveAdsb: null,
  };
  const af6nRefreshed = mergeRefreshedRouteFlight(af6nStalePreview, {
    flightCode: 'AF6N',
    origin: jfk,
    destination: null,
    departureIso: null,
    arrivalIso: null,
    schedule: null,
    routeStatus: 'stale_rejected',
    rejectedRoute: 'CDG → JFK',
    routeNote: "Ignored stale free route (CDG → JFK) that didn't match this aircraft's live position near JFK.",
    liveAdsb: {
      hex: '396af6',
      callsign: 'AFR6N',
      lat: jfk.lat,
      lon: jfk.lon,
      altFt: 0,
      groundSpeedKt: 7,
      onGround: true,
      updatedAt: isoNow,
    },
  });
  assert.equal(af6nRefreshed.origin?.iata, 'JFK');
  assert.equal(af6nRefreshed.destination, null);
  assert.equal(af6nRefreshed.departureIso, null);
  assert.equal(af6nRefreshed.arrivalIso, null);
  assert.equal(af6nRefreshed.schedule, null);
  assert.equal(af6nRefreshed.routeStatus, 'stale_rejected');
  assert.equal(af6nRefreshed.rejectedRoute, 'CDG → JFK');
  assert.deepEqual(af6nRefreshed.previewContext, af6nStalePreview.previewContext);

  const af6nVm = buildFlightDetailViewModel(
    af6nRefreshed,
    { settings: { airlabsKey: '' }, runtimeConfig: { hasServerScheduleKeys: false } },
    nowMs
  );
  assert.equal(af6nVm.hasKnownDestination, false);
  assert.equal(af6nVm.simplifiedRoute?.originIata, 'JFK');
  assert.equal(af6nVm.simplifiedRoute?.reasonNote, 'Ignored stale inbound route (CDG → JFK).');

  // 4. stale_rejected with null origin AND null destination clears both endpoints instead of retaining CDG -> JFK
  const clearedBoth = mergeRefreshedRouteFlight(af6nStalePreview, {
    flightCode: 'AF6N',
    origin: null,
    destination: null,
    routeStatus: 'stale_rejected',
    rejectedRoute: 'CDG → JFK',
    routeNote: "Ignored stale free route (CDG → JFK) that didn't match this aircraft's live position.",
    liveAdsb: null,
  });
  assert.equal(clearedBoth.origin, null);
  assert.equal(clearedBoth.destination, null);
  assert.equal(clearedBoth.schedule, null);

  // 5. Saved trips also replace stale_rejected endpoints, and subsequent live_schedule clears stale routeNote/rejectedRoute
  const savedStale = { ...af6nStalePreview, id: 'flt_AF6N_2026-12-26', isTemporaryPreview: false };
  const savedRejected = mergeRefreshedRouteFlight(savedStale, {
    flightCode: 'AF6N',
    origin: jfk,
    destination: null,
    routeStatus: 'stale_rejected',
    rejectedRoute: 'CDG → JFK',
    routeNote: 'Ignored stale free route (CDG → JFK).',
    liveAdsb: null,
  });
  assert.equal(savedRejected.origin?.iata, 'JFK');
  assert.equal(savedRejected.destination, null);

  const recoveredLive = mergeRefreshedRouteFlight(savedRejected, {
    flightCode: 'AF6N',
    origin: jfk,
    destination: cdg,
    routeStatus: 'live_schedule',
    routeNote: null,
    rejectedRoute: null,
    liveAdsb: null,
  });
  assert.equal(recoveredLive.origin?.iata, 'JFK');
  assert.equal(recoveredLive.destination?.iata, 'CDG');
  assert.equal(recoveredLive.routeStatus, 'live_schedule');
  assert.equal(recoveredLive.routeNote, null);
  assert.equal(recoveredLive.rejectedRoute, null);
});

test('QA-025: filters distant/off-centerline LGA and ORY traffic from JFK/CDG queues and anchors explicit hub route lookups', () => {
  const destPoint = (lat, lon, brgDeg, distNm) => {
    const earthNm = 3440.065;
    const b = toRadians(brgDeg);
    const d = distNm / earthNm;
    const la1 = toRadians(lat);
    const lo1 = toRadians(lon);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: toDegrees(la2), lon: toDegrees(lo2) };
  };

  const jfk = findAirportByCode('JFK');
  const lga = findAirportByCode('LGA');
  const atl = findAirportByCode('ATL');
  const cdg = findAirportByCode('CDG');
  const ory = findAirportByCode('ORY');
  const lhr = findAirportByCode('LHR');
  const mla = { iata: 'MLA', icao: 'LMML', name: 'Malta International', city: 'Valletta', country: 'MT', lat: 35.8575, lon: 14.4775 };
  const orn = { iata: 'ORN', icao: 'DAOO', name: 'Oran Es Senia', city: 'Oran', country: 'DZ', lat: 35.6239, lon: -0.6212 };

  // 1. Live JFK browser repro: DL1407 (3,675 ft, ~15.0 nm from JFK / 6.9 nm from LGA, 2 nm off LGA 22 centerline)
  //    and YX4437 (1,800 ft, ~14.1 nm from JFK / 5.3 nm from LGA) descending toward LGA.
  const lga22 = AIRPORT_RUNWAYS.LGA.find((r) => r.id === '22');
  const lga22Th = initialBearingDeg(lga22.threshLat, lga22.threshLon, lga22.endLat, lga22.endLon);
  const dl1407Base = destPoint(lga22.threshLat, lga22.threshLon, (lga22Th + 180) % 360, 6.0);
  const dl1407Pt = destPoint(dl1407Base.lat, dl1407Base.lon, (lga22Th + 90) % 360, 2.0);
  const dl1407 = {
    hex: 'a14070',
    flight: 'DAL1407 ',
    lat: dl1407Pt.lat,
    lon: dl1407Pt.lon,
    alt_baro: 3675,
    baro_rate: -750,
    gs: 175,
    track: Math.round(lga22Th),
    t: 'A321',
    category: 'A3',
  };
  const yx4437Pt = destPoint(lga.lat, lga.lon, 350, 5.8);
  const yx4437 = {
    hex: 'a44370',
    flight: 'RPA4437 ',
    lat: yx4437Pt.lat,
    lon: yx4437Pt.lon,
    alt_baro: 1800,
    baro_rate: -650,
    gs: 155,
    track: 212,
    t: 'E75L',
    category: 'A3',
  };
  const jfkArrRes = classifyAirportAircraft([dl1407, yx4437], jfk);
  assert.equal(jfkArrRes.approaching.length, 0, 'LGA-bound DL1407/YX4437 must not leak into JFK ARR');
  assert.deepEqual(jfkArrRes.overflight.map((a) => a.hex).sort(), ['a14070', 'a44370']);
  assert.equal(classifyAirportAircraft([dl1407, yx4437], lga).approaching.length, 2, 'DL1407/YX4437 stay approaching when viewing LGA');

  // 2. Live JFK probe repro: DL846 (8,200 ft, ~20.3 nm from JFK / ~12 nm from LGA) climbing off LGA toward ATL
  const dl846Pt = destPoint(lga.lat, lga.lon, 290, 12.0);
  const dl846 = {
    hex: 'a08460',
    flight: 'DAL846  ',
    lat: dl846Pt.lat,
    lon: dl846Pt.lon,
    alt_baro: 8200,
    baro_rate: 1900,
    gs: 280,
    track: 265,
    t: 'A321',
    category: 'A3',
  };
  const dl846CenterlinePt = destPoint(lga.lat, lga.lon, 302, 11.5);
  const dl846Centerline = { ...dl846, hex: 'a08461', lat: dl846CenterlinePt.lat, lon: dl846CenterlinePt.lon, track: 302 };
  const jfkDepRes = classifyAirportAircraft([dl846, dl846Centerline], jfk);
  assert.equal(jfkDepRes.takingOff.length, 0, 'DL846 climbing off LGA at 8,200 ft must not leak into JFK DEP');
  assert.equal(classifyAirportAircraft([dl846], lga).takingOff.length, 1, 'DL846 remains takingOff when viewing LGA');

  // Real JFK 31L +16nm climb and 13L -12nm arrival (passing near LGA/TEB) stay protected in JFK queues
  const jfk31L = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '31L');
  const jfk31LTh = initialBearingDeg(jfk31L.threshLat, jfk31L.threshLon, jfk31L.endLat, jfk31L.endLon);
  const jfk31LPt = destPoint(jfk31L.endLat, jfk31L.endLon, jfk31LTh, 16.0);
  const jfk13L = AIRPORT_RUNWAYS.JFK.find((r) => r.id === '13L');
  const jfk13LTh = initialBearingDeg(jfk13L.threshLat, jfk13L.threshLon, jfk13L.endLat, jfk13L.endLon);
  const jfk13LPt = destPoint(jfk13L.threshLat, jfk13L.threshLon, (jfk13LTh + 180) % 360, 12.0);
  assert.equal(
    classifyAirportAircraft(
      [{ hex: 'jfk31p', flight: 'JBU100  ', lat: jfk31LPt.lat, lon: jfk31LPt.lon, alt_baro: 8200, baro_rate: 1900, gs: 280, track: Math.round(jfk31LTh), category: 'A3' }],
      jfk
    ).takingOff.length,
    1,
    'Real JFK 31L +16nm departure must remain in JFK takingOff'
  );
  assert.equal(
    classifyAirportAircraft(
      [{ hex: 'jfk13p', flight: 'DAL200  ', lat: jfk13LPt.lat, lon: jfk13LPt.lon, alt_baro: 3800, baro_rate: -800, gs: 180, track: Math.round(jfk13LTh), category: 'A3' }],
      jfk
    ).approaching.length,
    1,
    'Real JFK 13L -12nm arrival passing near LGA must remain in JFK approaching'
  );

  // 3. Live CDG probe repro: TVF32PG (5,275 ft, ~15.7 nm from CDG) and TVF33UV (8,125 ft, ~21.2 nm from CDG) descending into ORY
  const ory24 = AIRPORT_RUNWAYS.ORY.find((r) => r.id === '24');
  const ory24Th = initialBearingDeg(ory24.threshLat, ory24.threshLon, ory24.endLat, ory24.endLon);
  const tvf32Base = destPoint(ory24.threshLat, ory24.threshLon, (ory24Th + 180) % 360, 5.0);
  const tvf32Pt = destPoint(tvf32Base.lat, tvf32Base.lon, (ory24Th + 90) % 360, 2.0);
  const tvf32pg = {
    hex: '393200',
    flight: 'TVF32PG ',
    lat: tvf32Pt.lat,
    lon: tvf32Pt.lon,
    alt_baro: 5275,
    baro_rate: -900,
    gs: 210,
    track: Math.round(ory24Th),
    t: 'B738',
    category: 'A3',
  };
  const tvf33Pt = destPoint(ory.lat, ory.lon, 250, 4.0);
  const tvf33uv = {
    hex: '393300',
    flight: 'TVF33UV ',
    lat: tvf33Pt.lat,
    lon: tvf33Pt.lon,
    alt_baro: 8125,
    baro_rate: -1100,
    gs: 240,
    track: 62,
    t: 'B738',
    category: 'A3',
  };
  const ory02 = AIRPORT_RUNWAYS.ORY.find((r) => r.id === '02');
  const ory02Th = initialBearingDeg(ory02.threshLat, ory02.threshLon, ory02.endLat, ory02.endLon);
  const ory02Pt = destPoint(ory02.threshLat, ory02.threshLon, (ory02Th + 180) % 360, 5.0);
  const ory02High = {
    hex: '390200',
    flight: 'TVF99AB ',
    lat: ory02Pt.lat,
    lon: ory02Pt.lon,
    alt_baro: 6800,
    baro_rate: -950,
    gs: 220,
    track: Math.round(ory02Th),
    t: 'B738',
    category: 'A3',
  };
  const cdgArrRes = classifyAirportAircraft([tvf32pg, tvf33uv, ory02High], cdg);
  assert.equal(cdgArrRes.approaching.length, 0, 'ORY-bound TVF32PG/TVF33UV/TVF99AB must not leak into CDG ARR');
  assert.equal(classifyAirportAircraft([tvf32pg, tvf33uv, ory02High], ory).approaching.length, 3, 'ORY arrivals remain approaching when viewing ORY');

  // 4. routeValidator: tapping any flight in JFK ARR/DEP queue never resolves TBD -> LGA or LGA -> ATL
  const dl1407Live = { lat: dl1407Pt.lat, lon: dl1407Pt.lon, altFt: 3675, verticalRateFpm: -750, groundSpeedKt: 175, onGround: false };
  const dl1407Inferred = resolveAuthoritativeRoute({
    staticRoute: null,
    schedule: null,
    liveAdsb: dl1407Live,
    context: { airportIata: 'JFK', phase: 'approaching' },
  });
  assert.equal(dl1407Inferred.origin, null);
  assert.equal(dl1407Inferred.destination?.iata, 'JFK', 'JFK radar tap must anchor inferred arrival to JFK, never LGA');

  const dl846Live = { lat: dl846Pt.lat, lon: dl846Pt.lon, altFt: 8200, verticalRateFpm: 1900, groundSpeedKt: 280, onGround: false };
  const dl846JfkRes = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: lga, destination: atl },
    schedule: null,
    liveAdsb: dl846Live,
    context: { airportIata: 'JFK', phase: 'taking_off' },
  });
  assert.equal(dl846JfkRes.routeStatus, 'stale_rejected', 'LGA->ATL must never validate as a JFK departure');
  assert.equal(dl846JfkRes.rejectedRoute, 'LGA → ATL');
  assert.equal(dl846JfkRes.origin?.iata, 'JFK');
  assert.equal(dl846JfkRes.destination, null);

  // Direct lookup and LGA radar lookup still resolve LGA->ATL cleanly
  const dl846LgaRes = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: lga, destination: atl },
    schedule: null,
    liveAdsb: dl846Live,
    context: { airportIata: 'LGA', phase: 'taking_off' },
  });
  assert.equal(dl846LgaRes.routeStatus, 'verified_static');
  assert.equal(dl846LgaRes.origin?.iata, 'LGA');
  assert.equal(dl846LgaRes.destination?.iata, 'ATL');

  const dl846DirectRes = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: lga, destination: atl },
    schedule: null,
    liveAdsb: dl846Live,
    context: {},
  });
  assert.equal(dl846DirectRes.routeStatus, 'verified_static');
  assert.equal(dl846DirectRes.origin?.iata, 'LGA');

  // CDG radar tap rejects MLA->ORY / ORN->ORY schedule/static routes
  const tvf33Live = { lat: tvf33Pt.lat, lon: tvf33Pt.lon, altFt: 8125, verticalRateFpm: -1100, groundSpeedKt: 240, onGround: false };
  const tvf33CdgRes = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: orn, destination: ory },
    schedule: null,
    liveAdsb: tvf33Live,
    context: { airportIata: 'CDG', phase: 'approaching' },
  });
  assert.equal(tvf33CdgRes.routeStatus, 'stale_rejected');
  assert.equal(tvf33CdgRes.destination?.iata, 'CDG');
  assert.equal(
    isRouteConsistentWithPosition(mla, ory, { lat: tvf32Pt.lat, lon: tvf32Pt.lon, altFt: 5275, verticalRateFpm: -900, groundSpeedKt: 210, onGround: false }, { airportIata: 'CDG', phase: 'approaching' }),
    false
  );
  // Real LHR->CDG arrival stays valid under CDG context
  assert.equal(
    isRouteConsistentWithPosition(lhr, cdg, { lat: 49.00, lon: 2.61, altFt: 1200, verticalRateFpm: -700, groundSpeedKt: 140, onGround: false }, { airportIata: 'CDG', phase: 'approaching' }),
    true
  );
});

test('QA-026: omits Domestic/Intl tag when origin country is unknown and registers major hub carriers for OpenSky null-category fallback', () => {
  const sfo = findAirportByCode('SFO');
  const lax = findAirportByCode('LAX');
  const jfk = findAirportByCode('JFK');
  const cdg = findAirportByCode('CDG');
  const ory = findAirportByCode('ORY');
  const icn = findAirportByCode('ICN');
  const nowMs = Date.parse('2026-12-26T18:00:00Z');

  // 1. Live CDG repro: KE504 (HL8077, B777-200LR, origin null -> CDG) must NOT display "Domestic"
  const ke504Vm = buildRouteBriefingViewModel({
    flight: {
      flightCode: 'KE504',
      icaoCode: 'KAL504',
      airlineName: 'Korean Air',
      origin: null,
      destination: cdg,
      arrivalIso: '2026-12-26T19:00:00Z',
      liveAdsb: { aircraftType: 'B77L', registration: 'HL8077' },
    },
    position: { source: 'LIVE_ADSB', progressPct: 50 },
    destTimeZone: 'Europe/Paris',
    nowMs,
  });
  assert.equal(ke504Vm.arrival.airportName, 'Paris Charles de Gaulle');
  assert.equal(ke504Vm.arrival.metaLine, '~13m taxi');
  assert.equal(ke504Vm.arrival.metaLine.includes('Domestic'), false);
  assert.equal(ke504Vm.arrival.metaLine.includes('Intl Entry'), false);

  // Missing/blank origin.country or dest.country also omits Domestic/Intl Entry
  const missingOriginCountry = buildRouteBriefingViewModel({
    flight: {
      origin: { iata: 'XXX', country: '   ' },
      destination: cdg,
      schedule: { arrBaggage: '12' },
    },
    position: { progressPct: 50 },
    nowMs,
  });
  assert.equal(missingOriginCountry.arrival.metaLine, 'Belt 12 · ~13m taxi');

  const missingDestCountry = buildRouteBriefingViewModel({
    flight: {
      origin: icn,
      destination: { iata: 'CDG', name: 'Paris Charles de Gaulle', country: null },
    },
    position: { progressPct: 50 },
    nowMs,
  });
  assert.equal(missingDestCountry.arrival.metaLine, '~13m taxi');

  // Known domestic & international routes preserve accurate tags
  const domesticCdg = buildRouteBriefingViewModel({
    flight: { origin: ory, destination: cdg },
    position: { progressPct: 50 },
    nowMs,
  });
  assert.equal(domesticCdg.arrival.metaLine, '~13m taxi · Domestic');

  const domesticSfo = buildRouteBriefingViewModel({
    flight: { origin: sfo, destination: lax },
    position: { progressPct: 50 },
    nowMs,
  });
  assert.equal(domesticSfo.arrival.metaLine, '~13m taxi · Domestic');

  const intlCdg = buildRouteBriefingViewModel({
    flight: { origin: icn, destination: cdg },
    position: { progressPct: 50 },
    nowMs,
  });
  assert.equal(intlCdg.arrival.metaLine, '~13m taxi · Intl Entry');

  // 2. Major hub carriers remain commercial under OpenSky fallback (category: null)
  const carriers = [
    ['FJI870', 'FJ870', 'FJI870', 'FJ', 'FJI', 'Fiji Airways'],
    ['KQA003', 'KQ3', 'KQA3', 'KQ', 'KQA', 'Kenya Airways'],
    ['ETH500', 'ET500', 'ETH500', 'ET', 'ETH', 'Ethiopian Airlines'],
    ['TVF45CD', 'TO45CD', 'TVF45CD', 'TO', 'TVF', 'Transavia France'],
    ['DAH1002', 'AH1002', 'DAH1002', 'AH', 'DAH', 'Air Algérie'],
    ['TTW217', 'IT217', 'TTW217', 'IT', 'TTW', 'Tigerair Taiwan'],
  ];
  for (const [raw, iataCode, icaoCode, airlineIata, airlineIcao, airlineName] of carriers) {
    const parsed = parseFlightCode(raw);
    assert.ok(parsed, `Expected ${raw} to parse`);
    assert.equal(parsed.iataCode, iataCode);
    assert.equal(parsed.icaoCode, icaoCode);
    assert.equal(parsed.airlineIata, airlineIata);
    assert.equal(parsed.airlineIcao, airlineIcao);
    assert.equal(parsed.airlineName, airlineName);
    assert.equal(isCommercialAircraft(raw, parsed, { category: null }), true, `${raw} must stay commercial with category: null`);
    assert.ok(renderAirlineIconSvg(raw, airlineName).includes(`>${airlineIata}<`));
  }

  // End-to-end Commercial only filter keeps OpenSky category: null flights visible at SFO and JFK
  const sfoOpenSky = filterAirportActivity(
    classifyAirportAircraft(
      [
        { hex: 'c80001', flight: 'FJI870  ', lat: 37.618, lon: -122.382, alt_baro: 'ground', baro_rate: 0, gs: 12, track: 280, t: 'A359', category: null },
        { hex: 'a00001', flight: 'N172SP  ', r: 'N172SP', lat: 37.64, lon: -122.41, alt_baro: 1800, baro_rate: 600, gs: 105, track: 280, t: 'C172', category: null },
      ],
      sfo
    ),
    { commercialOnly: true }
  );
  assert.deepEqual(sfoOpenSky.taxiing.map((a) => a.iataCode), ['FJ870']);
  assert.equal(sfoOpenSky.counts.total, 1);

  const jfkOpenSky = filterAirportActivity(
    classifyAirportAircraft(
      [
        { hex: '04c001', flight: 'KQA003  ', lat: 40.66, lon: -73.81, alt_baro: 2400, baro_rate: 2100, gs: 195, track: 310, t: 'B788', category: null },
        { hex: 'a00002', flight: 'EJA412  ', r: 'N412QS', lat: 40.67, lon: -73.82, alt_baro: 3000, baro_rate: 1700, gs: 210, track: 300, t: 'CL35', category: null },
      ],
      jfk
    ),
    { commercialOnly: true }
  );
  assert.deepEqual(jfkOpenSky.takingOff.map((a) => a.iataCode), ['KQ3']);
  assert.equal(jfkOpenSky.counts.total, 1);
});

test('QA-029: populates activeRunways.departures from non-opposing queued taxiing departures when no airborne departures exist', () => {
  const destPoint = (lat, lon, brgDeg, distNm) => {
    const earthNm = 3440.065;
    const b = toRadians(brgDeg);
    const d = distNm / earthNm;
    const la1 = toRadians(lat);
    const lo1 = toRadians(lon);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: toDegrees(la2), lon: toDegrees(lo2) };
  };

  const assertCoherent = (airport, q, label) => {
    const runways = AIRPORT_RUNWAYS[airport.iata];
    const byId = new Map(runways.map((r) => [r.id, r]));
    const ids = [
      ...q.activeRunways.departures,
      ...q.activeRunways.arrivals,
      ...q.departureQueue.map((ac) => ac.runwayId).filter(Boolean),
      ...q.arrivalQueue.map((ac) => ac.runwayId).filter(Boolean),
    ];
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = byId.get(ids[i]);
        const b = byId.get(ids[j]);
        const ha = initialBearingDeg(a.threshLat, a.threshLon, a.endLat, a.endLon);
        const hb = initialBearingDeg(b.threshLat, b.threshLon, b.endLat, b.endLon);
        assert.ok(angularDiffDeg(ha, hb) < 135, `${label}: opposing runways ${ids[i]} vs ${ids[j]}`);
      }
    }
  };

  const hnd = findAirportByCode('HND');
  const hnd34R = AIRPORT_RUNWAYS.HND.find((r) => r.id === '34R');
  const hnd23 = AIRPORT_RUNWAYS.HND.find((r) => r.id === '23');
  const hnd05 = AIRPORT_RUNWAYS.HND.find((r) => r.id === '05');
  const hdg34R = initialBearingDeg(hnd34R.threshLat, hnd34R.threshLon, hnd34R.endLat, hnd34R.endLon);
  const hdg23 = initialBearingDeg(hnd23.threshLat, hnd23.threshLon, hnd23.endLat, hnd23.endLon);
  const hdg05 = initialBearingDeg(hnd05.threshLat, hnd05.threshLon, hnd05.endLat, hnd05.endLon);

  // 1. Live HND v81 repro: 0 airborne departures, ARR 34R, IJ411 & NH850 queued on 34R, MM859 queued on 23
  const arr34RPt = destPoint(hnd34R.threshLat, hnd34R.threshLon, (hdg34R + 180) % 360, 4.0);
  const nh850Pt = destPoint(hnd34R.threshLat, hnd34R.threshLon, (hdg34R + 180) % 360, 0.12);
  const hndActivity = {
    takingOff: [],
    approaching: [
      { hex: 'arr34r', callsign: 'ANA200', iataCode: 'NH200', lat: arr34RPt.lat, lon: arr34RPt.lon, altFt: 1400, headingDeg: Math.round(hdg34R), groundSpeedKt: 145, phase: 'approaching', distanceNm: 4.0 },
    ],
    taxiing: [
      { hex: 'ij4110', callsign: 'SJO411', iataCode: 'IJ411', lat: hnd34R.threshLat, lon: hnd34R.threshLon, altFt: 0, onGround: true, headingDeg: Math.round(hdg34R), groundSpeedKt: 8, phase: 'taxiing', distanceNm: 1.1 },
      { hex: 'mm8590', callsign: 'APJ859', iataCode: 'MM859', lat: hnd23.threshLat, lon: hnd23.threshLon, altFt: 0, onGround: true, headingDeg: Math.round(hdg23), groundSpeedKt: 10, phase: 'taxiing', distanceNm: 1.4 },
      { hex: 'nh8500', callsign: 'ANA850', iataCode: 'NH850', lat: nh850Pt.lat, lon: nh850Pt.lon, altFt: 0, onGround: true, headingDeg: Math.round(hdg34R), groundSpeedKt: 6, phase: 'taxiing', distanceNm: 1.2 },
    ],
    ground: [],
    overflight: [],
    counts: { takingOff: 0, approaching: 1, taxiing: 3, ground: 0, overflight: 0, active: 4, total: 4 },
  };
  const hndQ = buildRunwayQueues(hndActivity, hnd);
  assert.equal(hndQ.departureQueue.length, 3);
  assert.equal(hndQ.departureQueue.find((ac) => ac.hex === 'ij4110')?.runwayId, '34R');
  assert.equal(hndQ.departureQueue.find((ac) => ac.hex === 'nh8500')?.runwayId, '34R');
  assert.equal(hndQ.departureQueue.find((ac) => ac.hex === 'mm8590')?.runwayId, '23');
  assert.deepEqual(hndQ.activeRunways, { departures: ['34R', '23'], arrivals: ['34R'] });
  assertCoherent(hnd, hndQ, 'HND QA-029 repro');

  const hndVm = buildAirportViewModel({
    primaryAirport: hnd,
    airportActivity: hndActivity,
    activityFilter: 'queue_dep',
  });
  assert.deepEqual(hndVm.runwaySummary.departures, ['34R', '23']);
  assert.deepEqual(hndVm.runwaySummary.arrivals, ['34R']);

  // 2. Count-priority ordering: 2 departures on 23 and 1 on 34R yields ['23', '34R']
  const mm860Pt = destPoint(hnd23.threshLat, hnd23.threshLon, (hdg23 + 180) % 360, 0.12);
  const hnd23MajorQ = buildRunwayQueues(
    {
      ...hndActivity,
      taxiing: [
        hndActivity.taxiing[0],
        hndActivity.taxiing[1],
        { hex: 'mm8600', callsign: 'APJ860', iataCode: 'MM860', lat: mm860Pt.lat, lon: mm860Pt.lon, altFt: 0, onGround: true, headingDeg: Math.round(hdg23), groundSpeedKt: 5, phase: 'taxiing', distanceNm: 1.5 },
      ],
    },
    hnd
  );
  assert.deepEqual(hnd23MajorQ.activeRunways, { departures: ['23', '34R'], arrivals: ['34R'] });
  assertCoherent(hnd, hnd23MajorQ, 'HND 23 majority');

  // 3. Single queued runway on HND (34R only or 23 only) reflects that runway without opposing 05/16R
  const hnd34ROnlyQ = buildRunwayQueues(
    { ...hndActivity, taxiing: [hndActivity.taxiing[0]] },
    hnd
  );
  assert.deepEqual(hnd34ROnlyQ.activeRunways, { departures: ['34R'], arrivals: ['34R'] });
  const hnd23OnlyQ = buildRunwayQueues(
    { ...hndActivity, taxiing: [hndActivity.taxiing[1]] },
    hnd
  );
  assert.deepEqual(hnd23OnlyQ.activeRunways, { departures: ['23'], arrivals: ['34R'] });

  // 4. Empty airborne sky (0 takingOff AND 0 approaching) with taxiing on 34R & 23 stays coherent
  const hndTaxiOnlyQ = buildRunwayQueues(
    { ...hndActivity, approaching: [] },
    hnd
  );
  assert.deepEqual(hndTaxiOnlyQ.activeRunways.departures, ['34R', '23']);
  assert.deepEqual(hndTaxiOnlyQ.activeRunways.arrivals, ['34L', '22']);
  assertCoherent(hnd, hndTaxiOnlyQ, 'HND taxi-only');

  // 5. When an airborne departure exists, activeDepIds still takes precedence over taxiing seed
  const dep05Pt = destPoint(hnd05.endLat, hnd05.endLon, hdg05, 1.5);
  const hndAirborneWinsQ = buildRunwayQueues(
    {
      ...hndActivity,
      takingOff: [
        { hex: 'dep050', callsign: 'JAL10', iataCode: 'JL10', lat: dep05Pt.lat, lon: dep05Pt.lon, altFt: 1200, headingDeg: Math.round(hdg05), groundSpeedKt: 175, phase: 'taking_off', distanceNm: 2.0 },
      ],
      taxiing: [hndActivity.taxiing[0]],
    },
    hnd
  );
  assert.deepEqual(hndAirborneWinsQ.activeRunways, { departures: ['05'], arrivals: ['34R'] });
  assertCoherent(hnd, hndAirborneWinsQ, 'HND airborne precedence');
});

test('QA-030: African commercial hub catalog, timezones, arrival guides, and high-elevation AGL gates', () => {
  const destPoint = (lat, lon, brgDeg, distNm) => {
    const earthNm = 3440.065;
    const b = toRadians(brgDeg);
    const d = distNm / earthNm;
    const la1 = toRadians(lat);
    const lo1 = toRadians(lon);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: toDegrees(la2), lon: toDegrees(lo2) };
  };

  // 1. All 14 major African hubs + JNB peer HLA exist in AIRPORTS, IATA_TIMEZONE, and AIRPORT_ARRIVAL_GUIDES
  const africanIatas = [
    'JNB', 'HLA', 'CPT', 'DUR', 'CAI', 'ADD', 'NBO',
    'CMN', 'LOS', 'ALG', 'TUN', 'ACC', 'DSS', 'DAR', 'MRU',
  ];
  for (const code of africanIatas) {
    const ap = findAirportByCode(code);
    assert.ok(ap, `Missing African airport in AIRPORTS: ${code}`);
    assert.ok(searchAirports(code).some((a) => a.iata === code), `searchAirports(${code}) should return ${code}`);
    const tz = resolveAirportTimeZone(ap);
    assert.ok(typeof tz === 'string' && tz.includes('/'), `Missing IANA timezone for ${code}: ${tz}`);
    assert.ok(AIRPORT_ARRIVAL_GUIDES[code], `Missing AIRPORT_ARRIVAL_GUIDES entry for ${code}`);
    assert.ok(Number.isFinite(ap.elevationFt) && ap.elevationFt >= 0, `Missing elevationFt for ${code}`);
  }

  // Exact elevations on key high-elevation hubs
  const jnb = findAirportByCode('JNB');
  const hla = findAirportByCode('HLA');
  const add = findAirportByCode('ADD');
  const nbo = findAirportByCode('NBO');
  const den = findAirportByCode('DEN');
  const mex = findAirportByCode('MEX');
  const bog = findAirportByCode('BOG');
  assert.equal(jnb.elevationFt, 5558);
  assert.equal(hla.elevationFt, 4517);
  assert.equal(add.elevationFt, 7625);
  assert.equal(nbo.elevationFt, 5327);
  assert.equal(den.elevationFt, 5434);
  assert.equal(mex.elevationFt, 7316);
  assert.equal(bog.elevationFt, 8361);
  assert.ok(findAirportByCode('SLC').elevationFt >= 4200);
  assert.ok(findAirportByCode('ABQ').elevationFt >= 5300);

  // 2. getAltitudeAglFt clamps at 0 and handles null/missing elevation cleanly
  assert.equal(getAltitudeAglFt(7225, mex), 0);
  assert.equal(getAltitudeAglFt(8150, mex), 834);
  assert.equal(getAltitudeAglFt(6675, den), 1241);
  assert.equal(getAltitudeAglFt(6675, 5434), 1241);
  assert.equal(getAltitudeAglFt(1200, null), 1200);
  assert.equal(getAltitudeAglFt(null, den), null);

  // 3. Live DEN (5,434 ft) repro: WN853 at 6,675 ft MSL (1,241 ft AGL, 3.1 nm) stays in takingOff and Tower DEP bay
  const wn853Pt = destPoint(den.lat, den.lon, 350, 3.1);
  const denSurfPt = destPoint(den.lat, den.lon, 170, 0.8);
  const denArrPt = destPoint(den.lat, den.lon, 180, 2.0);
  const denHighPt = destPoint(den.lat, den.lon, 90, 10.0);
  const denClassified = classifyAirportAircraft(
    [
      { hex: 'wn853d', flight: 'SWA853', lat: wn853Pt.lat, lon: wn853Pt.lon, alt_baro: 6675, baro_rate: 1600, gs: 195, track: 350, category: 'A3' },
      { hex: 'denhi1', flight: 'UAL999', lat: denHighPt.lat, lon: denHighPt.lon, alt_baro: 7950, baro_rate: 1800, gs: 230, track: 90, category: 'A3' },
      { hex: 'dentax', flight: 'UAL101', lat: denSurfPt.lat, lon: denSurfPt.lon, alt_baro: 5450, baro_rate: 0, gs: 16, track: 350, category: 'A3' },
      { hex: 'denarr', flight: 'DAL222', lat: denArrPt.lat, lon: denArrPt.lon, alt_baro: 6800, baro_rate: 0, gs: 155, track: 0, category: 'A3' },
    ],
    den
  );
  assert.ok(denClassified.takingOff.some((ac) => ac.hex === 'wn853d'));
  assert.ok(denClassified.taxiing.some((ac) => ac.hex === 'dentax'));
  assert.ok(denClassified.approaching.some((ac) => ac.hex === 'denarr'));

  const wn853 = denClassified.takingOff.find((ac) => ac.hex === 'wn853d');
  const denHi = denClassified.takingOff.find((ac) => ac.hex === 'denhi1');
  assert.equal(isHandedOffFromTower(wn853, den), false, 'WN853 at 1,241 ft AGL stays in Tower control');
  assert.equal(isHandedOffFromTower(denHi, den), true, 'Aircraft at 2,516 ft AGL / 10 nm hands off');
  const denSeen = new Map();
  const denTower = filterTowerAirborneAircraft(denClassified.takingOff, denSeen, 500000, undefined, den);
  assert.deepEqual(denTower.kept.map((a) => a.hex), ['wn853d']);
  assert.deepEqual(denTower.handedOff.map((a) => a.hex), ['denhi1']);

  const denVm = buildAirportViewModel(
    {
      primaryAirport: den,
      airportActivity: denClassified,
      activityFilter: 'queue_dep',
      airborneSeenMap: new Map(),
      settings: { commercialOnly: true },
    },
    500000
  );
  assert.ok(
    denVm.queues.departureQueue.some((a) => a.hex === 'wn853d'),
    'DEN buildAirportViewModel must keep WN853 in Tower DEP bay'
  );

  // 4. Live MEX (7,316 ft) repro: AM410 stays in Tower DEP bay; AM145 (7,225 ft MSL, 1.6 nm) gets FINAL #1
  const am410Pt = destPoint(mex.lat, mex.lon, 50, 1.9);
  const am145Pt = destPoint(mex.lat, mex.lon, 230, 1.6);
  const mexClassified = classifyAirportAircraft(
    [
      { hex: 'am410m', flight: 'AMX410', lat: am410Pt.lat, lon: am410Pt.lon, alt_baro: 8150, baro_rate: 1500, gs: 185, track: 50, category: 'A3' },
      { hex: 'am145m', flight: 'AMX145', lat: am145Pt.lat, lon: am145Pt.lon, alt_baro: 7225, baro_rate: -600, gs: 138, track: 50, category: 'A3' },
    ],
    mex
  );
  assert.ok(mexClassified.takingOff.some((a) => a.hex === 'am410m'));
  assert.ok(mexClassified.approaching.some((a) => a.hex === 'am145m'));
  const mexQ = buildRunwayQueues(mexClassified, mex);
  const am145Q = mexQ.arrivalQueue.find((a) => a.hex === 'am145m');
  assert.equal(am145Q?.queueLabel, 'FINAL #1', 'AM145 at ~0 ft AGL / 1.6 nm must receive FINAL #1');
  const mexVm = buildAirportViewModel(
    {
      primaryAirport: mex,
      airportActivity: mexClassified,
      activityFilter: 'queue_dep',
      airborneSeenMap: new Map(),
      settings: { commercialOnly: true },
    },
    600000
  );
  assert.ok(mexVm.queues.departureQueue.some((a) => a.hex === 'am410m'), 'MEX AM410 kept in Tower DEP bay');

  // 5. Mapped runway scoring, corridor voting, FINAL #1, lineup check, and on-runway dimming at 5,558 ft elevation
  const sfoHigh = { ...findAirportByCode('SFO'), elevationFt: 5558 };
  const rwy28R = AIRPORT_RUNWAYS.SFO.find((r) => r.id === '28R');
  const rwy01R = AIRPORT_RUNWAYS.SFO.find((r) => r.id === '01R');
  const hdg28R = initialBearingDeg(rwy28R.threshLat, rwy28R.threshLon, rwy28R.endLat, rwy28R.endLon);
  const hdg01R = initialBearingDeg(rwy01R.threshLat, rwy01R.threshLon, rwy01R.endLat, rwy01R.endLon);
  const highArrPt = destPoint(rwy28R.threshLat, rwy28R.threshLon, (hdg28R + 180) % 360, 2.5);
  const highDepPt = destPoint(rwy01R.endLat, rwy01R.endLon, hdg01R, 1.5);
  const highClassified = classifyAirportAircraft(
    [
      { hex: 'hiarr1', flight: 'SAA203', lat: highArrPt.lat, lon: highArrPt.lon, alt_baro: 6400, baro_rate: -750, gs: 145, track: Math.round(hdg28R), category: 'A3' },
      { hex: 'hidep1', flight: 'SAA204', lat: highDepPt.lat, lon: highDepPt.lon, alt_baro: 6900, baro_rate: 1900, gs: 190, track: Math.round(hdg01R), category: 'A3' },
    ],
    sfoHigh
  );
  const highQ = buildRunwayQueues(highClassified, sfoHigh);
  assert.deepEqual(highQ.activeRunways, { departures: ['01R'], arrivals: ['28R'] });
  assert.equal(highQ.arrivalQueue[0]?.runwayId, '28R');
  assert.equal(highQ.arrivalQueue[0]?.queueLabel, 'FINAL #1');
  assert.equal(highQ.departureQueue[0]?.runwayId, '01R');

  const highOnRunway = resolveDepartureRunwayHighlight(
    {
      phase: 'taxiing',
      runwayId: '01R',
      lat: rwy01R.threshLat,
      lon: rwy01R.threshLon,
      altFt: 5600,
      onGround: false,
      headingDeg: Math.round(hdg01R),
    },
    AIRPORT_RUNWAYS.SFO,
    'ALL',
    sfoHigh
  );
  assert.equal(highOnRunway?.isOnRunway, true, 'On-runway dimming must trigger using AGL at high elevation');

  // 6. JNB (5,558 ft) / ADD (7,625 ft) / NBO (5,327 ft) / BOG (8,361 ft) + JNB-HLA peer filtering
  for (const hub of [jnb, add, nbo, bog]) {
    const depPt = destPoint(hub.lat, hub.lon, 30, 2.0);
    const arrPt = destPoint(hub.lat, hub.lon, 210, 3.0);
    const hubRes = classifyAirportAircraft(
      [
        { hex: `${hub.iata}dep`, flight: 'ETH300', lat: depPt.lat, lon: depPt.lon, alt_baro: hub.elevationFt + 1100, baro_rate: 1700, gs: 185, track: 30, category: 'A3' },
        { hex: `${hub.iata}arr`, flight: 'KQA100', lat: arrPt.lat, lon: arrPt.lon, alt_baro: hub.elevationFt + 900, baro_rate: -700, gs: 145, track: 30, category: 'A3' },
      ],
      hub
    );
    assert.equal(hubRes.takingOff.length, 1, `${hub.iata} departure at +1,100 ft AGL`);
    assert.equal(hubRes.approaching.length, 1, `${hub.iata} arrival at +900 ft AGL`);
    assert.equal(isHandedOffFromTower(hubRes.takingOff[0], hub), false, `${hub.iata} liftoff retained in Tower`);
  }

  // HLA peer traffic near Lanseria (4,517 ft) is filtered from JNB while staying takingOff at HLA
  const hlaDepPt = destPoint(hla.lat, hla.lon, 240, 1.5);
  const hlaDepAc = { hex: 'hladep', flight: 'SFR101', lat: hlaDepPt.lat, lon: hlaDepPt.lon, alt_baro: 5000, baro_rate: 1400, gs: 165, track: 240, category: 'A3' };
  assert.equal(classifyAirportAircraft([hlaDepAc], jnb).takingOff.length, 0, 'HLA climb filtered from JNB');
  assert.equal(classifyAirportAircraft([hlaDepAc], hla).takingOff.length, 1, 'HLA climb kept at HLA');

  // isDepartureLineupOrRoll evaluates AGL for high-elevation airports (DEN 5,434 ft)
  // Note: DEN has no mapped runway geometry so returns false cleanly, while SFO-elevated test is covered above;
  // check DEN high-elevation MSL altitude doesn't break high-altitude rejection on SFO.
  assert.equal(
    isDepartureLineupOrRoll(
      { lat: rwy01R.threshLat, lon: rwy01R.threshLon, altFt: 5600, onGround: false, headingDeg: Math.round(hdg01R), groundSpeedKt: 20 },
      'SFO'
    ),
    false,
    '5,600 ft MSL above sea-level SFO is not a surface lineup'
  );
});

test('QA-031: adds SIN/AMS/SYD/JNB runway catalogs and peer airports, gates virtual runway votes AGL, and disables unmapped holdingShort', () => {
  const destPoint = (lat, lon, brgDeg, distNm) => {
    const earthNm = 3440.065;
    const b = toRadians(brgDeg);
    const d = distNm / earthNm;
    const la1 = toRadians(lat);
    const lo1 = toRadians(lon);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: toDegrees(la2), lon: toDegrees(lo2) };
  };

  // 1. Mapped runway catalog integrity for SIN, AMS, SYD, JNB
  const expectedRunwayIds = {
    SIN: ['02L', '20R', '02C', '20C', '02R', '20L'],
    AMS: ['18R', '36L', '18C', '36C', '18L', '36R', '06', '24', '09', '27', '04', '22'],
    SYD: ['16R', '34L', '16L', '34R', '07', '25'],
    JNB: ['03L', '21R', '03R', '21L'],
  };
  for (const [iata, ids] of Object.entries(expectedRunwayIds)) {
    const rwys = AIRPORT_RUNWAYS[iata];
    assert.ok(Array.isArray(rwys), `Expected AIRPORT_RUNWAYS.${iata}`);
    assert.deepEqual(rwys.map((r) => r.id), ids, `Expected exact runway IDs for ${iata}`);
    for (const r of rwys) {
      const lenNm = haversineKm(r.threshLat, r.threshLon, r.endLat, r.endLon) / 1.852;
      const trueHdg = initialBearingDeg(r.threshLat, r.threshLon, r.endLat, r.endLon);
      assert.ok(lenNm >= 1.0 && lenNm <= 2.5, `${iata} ${r.id} length ${lenNm.toFixed(2)} nm out of range`);
      assert.ok(angularDiffDeg(trueHdg, r.headingDeg) <= 1.5, `${iata} ${r.id} true ${trueHdg.toFixed(1)} vs declared ${r.headingDeg}`);
    }
  }

  // 2. Peer metro airports & timezone integrity
  for (const [iata, icao, tz] of [
    ['JHB', 'WMKJ', 'Asia/Kuala_Lumpur'],
    ['RTM', 'EHRD', 'Europe/Amsterdam'],
    ['EIN', 'EHEH', 'Europe/Amsterdam'],
    ['HLA', 'FALA', 'Africa/Johannesburg'],
  ]) {
    const ap = findAirportByCode(iata);
    assert.equal(ap?.icao, icao, `Expected ${iata} -> ${icao} in AIRPORTS`);
    assert.equal(resolveAirportTimeZone(ap), tz, `Expected timezone ${tz} for ${iata}`);
  }
  for (const [iata, icao, tz] of [
    ['XSP', 'WSSL', 'Asia/Singapore'],
    ['BWU', 'YSBK', 'Australia/Sydney'],
  ]) {
    assert.equal(AIRPORTS.some((a) => a.iata === iata), false, `${iata} should stay in PEER_ONLY_AIRPORTS`);
    const ap = PEER_ONLY_AIRPORTS.find((a) => a.iata === iata);
    assert.equal(ap?.icao, icao, `Expected ${iata} -> ${icao} in PEER_ONLY_AIRPORTS`);
    assert.equal(resolveAirportTimeZone(ap), tz, `Expected timezone ${tz} for ${iata}`);
  }
  for (const code of ['XSP', 'JHB', 'RTM', 'EIN', 'BWU', 'HLA']) {
    assert.ok(PEER_CORRIDOR_RUNWAYS[code]?.length >= 2, `Expected peer corridor runways for ${code}`);
    assert.ok(getCorridorRunways(code)?.length >= 2, `Expected getCorridorRunways for ${code}`);
  }

  // 3. SIN live probe: JL35 (4,400 ft) & NH843 (6,850 ft) never produce bogus 28/27 runways
  const sin = findAirportByCode('SIN');
  const sin02L = AIRPORT_RUNWAYS.SIN.find((r) => r.id === '02L');
  const sin02C = AIRPORT_RUNWAYS.SIN.find((r) => r.id === '02C');
  const sinHdg = initialBearingDeg(sin02L.threshLat, sin02L.threshLon, sin02L.endLat, sin02L.endLon);
  const sinArrPt = destPoint(sin02L.threshLat, sin02L.threshLon, (sinHdg + 180) % 360, 2.5);
  const sinDepPt = destPoint(sin02C.endLat, sin02C.endLon, sinHdg, 1.5);
  const jl35Pt = destPoint(sin.lat, sin.lon, 100, 12.0);
  const nh843Pt = destPoint(sin.lat, sin.lon, 90, 15.0);
  const sinClassified = classifyAirportAircraft(
    [
      { hex: 'sinarr', flight: 'SIA305', lat: sinArrPt.lat, lon: sinArrPt.lon, alt_baro: 800, baro_rate: -700, gs: 140, track: Math.round(sinHdg), category: 'A3' },
      { hex: 'sindep', flight: 'SIA308', lat: sinDepPt.lat, lon: sinDepPt.lon, alt_baro: 1400, baro_rate: 1800, gs: 180, track: Math.round(sinHdg), category: 'A3' },
      { hex: 'jl3500', flight: 'JAL35 ', lat: jl35Pt.lat, lon: jl35Pt.lon, alt_baro: 4400, baro_rate: -800, gs: 210, track: 280, category: 'A5' },
      { hex: 'nh8430', flight: 'ANA843', lat: nh843Pt.lat, lon: nh843Pt.lon, alt_baro: 6850, baro_rate: -900, gs: 230, track: 270, category: 'A5' },
    ],
    sin
  );
  const sinQ = buildRunwayQueues(sinClassified, sin);
  assert.deepEqual(sinQ.activeRunways.arrivals, ['02L']);
  assert.deepEqual(sinQ.activeRunways.departures, ['02C']);
  assert.equal(sinQ.arrivalQueue.some((a) => a.runwayId === '28' || a.runwayId === '27'), false);
  // XSP peer climb is filtered out of SIN takingOff
  const xsp = PEER_ONLY_AIRPORTS.find((a) => a.iata === 'XSP');
  const xspDepPt = destPoint(xsp.lat, xsp.lon, 34, 1.2);
  assert.equal(
    classifyAirportAircraft(
      [{ hex: 'xspdep', flight: 'FFM101', lat: xspDepPt.lat, lon: xspDepPt.lon, alt_baro: 800, baro_rate: 1200, gs: 140, track: 34, category: 'A2' }],
      sin
    ).takingOff.length,
    0,
    'Seletar XSP takeoff must not leak into SIN takingOff'
  );

  // 4. AMS live probe: TRA69V (11,200 ft) never blocks TRA67J (325 ft / 2.1 nm -> RWY 27 FINAL #1),
  //    and arriving taxi-in TRA28Z (BRI->AMS) & TRA59F (LIS->AMS) stay out of DEP queue / validate cleanly
  const ams = findAirportByCode('AMS');
  const ams27 = AIRPORT_RUNWAYS.AMS.find((r) => r.id === '27');
  const ams27Hdg = initialBearingDeg(ams27.threshLat, ams27.threshLon, ams27.endLat, ams27.endLon);
  const tra67Pt = destPoint(ams27.threshLat, ams27.threshLon, (ams27Hdg + 180) % 360, 2.1);
  const tra69Pt = destPoint(ams.lat, ams.lon, 250, 14.0);
  const amsClassified = classifyAirportAircraft(
    [
      { hex: 'tra67j', flight: 'TRA67J', lat: tra67Pt.lat, lon: tra67Pt.lon, alt_baro: 325, baro_rate: -650, gs: 135, track: 267, category: 'A3' },
      { hex: 'tra69v', flight: 'TRA69V', lat: tra69Pt.lat, lon: tra69Pt.lon, alt_baro: 11200, baro_rate: -1100, gs: 260, track: 80, category: 'A3' },
      { hex: 'tra28z', flight: 'TRA28Z', lat: ams.lat + 0.002, lon: ams.lon, alt_baro: 'ground', gs: 12, track: 90, category: 'A3', arrIata: 'AMS', depIata: 'BRI' },
      { hex: 'tra59f', flight: 'TRA59F', lat: ams.lat, lon: ams.lon + 0.004, alt_baro: 'ground', gs: 10, track: 180, category: 'A3', arrIata: 'AMS', depIata: 'LIS' },
    ],
    ams
  );
  const amsQ = buildRunwayQueues(amsClassified, ams);
  assert.deepEqual(amsQ.activeRunways.arrivals, ['27']);
  const tra67Q = amsQ.arrivalQueue.find((a) => a.hex === 'tra67j');
  const tra69Q = amsQ.arrivalQueue.find((a) => a.hex === 'tra69v');
  assert.equal(tra67Q?.runwayId, '27');
  assert.equal(tra67Q?.queueLabel, 'FINAL #1');
  assert.equal(tra69Q?.runwayId, null);
  assert.equal(tra69Q?.queueLabel, 'INBOUND');
  assert.equal(amsQ.departureQueue.some((a) => a.hex === 'tra28z' || a.hex === 'tra59f'), false);
  assert.equal(amsClassified.ground.filter((a) => a.isArrivingTaxi).length, 2);

  // RTM peer takeoff filtered out of AMS takingOff
  const rtm = findAirportByCode('RTM');
  const rtmDepPt = destPoint(rtm.lat, rtm.lon, 237, 1.5);
  assert.equal(
    classifyAirportAircraft(
      [{ hex: 'rtmdep', flight: 'TRA202', lat: rtmDepPt.lat, lon: rtmDepPt.lon, alt_baro: 1500, baro_rate: 1600, gs: 175, track: 237, category: 'A3' }],
      ams
    ).takingOff.length,
    0,
    'Rotterdam RTM takeoff must not leak into AMS takingOff'
  );

  // 5. SYD live probe: QF107 lifting off 34L (1,675 ft, hdg 347°) is NOT blocked by CXA801 (7,400 ft) or QF143 (7,125 ft);
  //    Bankstown GA P28A departing BWU is filtered out of SYD takingOff
  const syd = findAirportByCode('SYD');
  const syd34L = AIRPORT_RUNWAYS.SYD.find((r) => r.id === '34L');
  const syd34LHdg = initialBearingDeg(syd34L.threshLat, syd34L.threshLon, syd34L.endLat, syd34L.endLon);
  const qf107Pt = destPoint(syd34L.endLat, syd34L.endLon, syd34LHdg, 1.2);
  const cxa801Pt = destPoint(syd.lat, syd.lon, 110, 10.0);
  const qf143Pt = destPoint(syd.lat, syd.lon, 350, 14.0);
  const bwu = PEER_ONLY_AIRPORTS.find((a) => a.iata === 'BWU');
  const bwuDepPt = destPoint(bwu.lat, bwu.lon, 304, 1.0);
  const sydClassified = classifyAirportAircraft(
    [
      { hex: 'qf1070', flight: 'QFA107', lat: qf107Pt.lat, lon: qf107Pt.lon, alt_baro: 1675, baro_rate: 1900, gs: 185, track: 347, category: 'A5' },
      { hex: 'cxa801', flight: 'CXA801', lat: cxa801Pt.lat, lon: cxa801Pt.lon, alt_baro: 7400, baro_rate: 1600, gs: 250, track: 110, category: 'A4' },
      { hex: 'qf1430', flight: 'QFA143', lat: qf143Pt.lat, lon: qf143Pt.lon, alt_baro: 7125, baro_rate: -900, gs: 230, track: 170, category: 'A3' },
      { hex: 'bwuga1', flight: 'VH-ABC', lat: bwuDepPt.lat, lon: bwuDepPt.lon, alt_baro: 900, baro_rate: 700, gs: 95, track: 304, t: 'P28A', category: 'A1' },
    ],
    syd
  );
  assert.equal(sydClassified.takingOff.some((a) => a.hex === 'bwuga1'), false, 'Bankstown BWU P28A must not leak into SYD takingOff');
  const sydQ = buildRunwayQueues(sydClassified, syd);
  assert.deepEqual(sydQ.activeRunways.departures, ['34L']);
  const qf107Q = sydQ.departureQueue.find((a) => a.hex === 'qf1070');
  assert.equal(qf107Q?.runwayId, '34L');
  assert.equal(qf107Q?.queueLabel, 'AIRBORNE');

  // 6. JNB mapped runways (03L DEP / 03R ARR) work cleanly at 5,558 ft elevation AGL
  const jnb = findAirportByCode('JNB');
  const jnb03L = AIRPORT_RUNWAYS.JNB.find((r) => r.id === '03L');
  const jnb03R = AIRPORT_RUNWAYS.JNB.find((r) => r.id === '03R');
  const jnb03LHdg = initialBearingDeg(jnb03L.threshLat, jnb03L.threshLon, jnb03L.endLat, jnb03L.endLon);
  const jnb03RHdg = initialBearingDeg(jnb03R.threshLat, jnb03R.threshLon, jnb03R.endLat, jnb03R.endLon);
  const jnbDepPt = destPoint(jnb03L.endLat, jnb03L.endLon, jnb03LHdg, 1.5);
  const jnbArrPt = destPoint(jnb03R.threshLat, jnb03R.threshLon, (jnb03RHdg + 180) % 360, 2.5);
  const jnbClassified = classifyAirportAircraft(
    [
      { hex: 'jnbdep', flight: 'SAA203', lat: jnbDepPt.lat, lon: jnbDepPt.lon, alt_baro: jnb.elevationFt + 1200, baro_rate: 1800, gs: 185, track: Math.round(jnb03LHdg), category: 'A5' },
      { hex: 'jnbarr', flight: 'SAA204', lat: jnbArrPt.lat, lon: jnbArrPt.lon, alt_baro: jnb.elevationFt + 800, baro_rate: -750, gs: 145, track: Math.round(jnb03RHdg), category: 'A3' },
    ],
    jnb
  );
  const jnbQ = buildRunwayQueues(jnbClassified, jnb);
  assert.deepEqual(jnbQ.activeRunways, { departures: ['03L'], arrivals: ['03R'] });
  assert.equal(jnbQ.arrivalQueue[0]?.runwayId, '03R');
  assert.equal(jnbQ.arrivalQueue[0]?.queueLabel, 'FINAL #1');

  // 7. Unmapped airport virtual runway voting AGL gate & holdingShort disabled
  const aus = findAirportByCode('AUS');
  const ausArrLowPt = destPoint(aus.lat, aus.lon, 87, 2.1);
  const ausArrHighPt = destPoint(aus.lat, aus.lon, 260, 12.0);
  const ausDepLowPt = destPoint(aus.lat, aus.lon, 347, 2.0);
  const ausDepHighPt = destPoint(aus.lat, aus.lon, 110, 9.0);
  const ausArrHighOppPt = destPoint(aus.lat, aus.lon, 350, 13.0);
  const ausTaxi1Pt = destPoint(aus.lat, aus.lon, 90, 0.2);
  const ausTaxi2Pt = destPoint(aus.lat, aus.lon, 180, 0.3);
  const ausClassified = classifyAirportAircraft(
    [
      { hex: 'vlowar', flight: 'TRA67J', lat: ausArrLowPt.lat, lon: ausArrLowPt.lon, alt_baro: 325, baro_rate: -650, gs: 135, track: 267, category: 'A3' },
      { hex: 'vhiarr', flight: 'TRA69V', lat: ausArrHighPt.lat, lon: ausArrHighPt.lon, alt_baro: 11200, baro_rate: -1100, gs: 260, track: 80, category: 'A3' },
      { hex: 'vlowdp', flight: 'QFA107', lat: ausDepLowPt.lat, lon: ausDepLowPt.lon, alt_baro: 1675, baro_rate: 1900, gs: 185, track: 347, category: 'A5' },
      { hex: 'vhidep', flight: 'CXA801', lat: ausDepHighPt.lat, lon: ausDepHighPt.lon, alt_baro: 7400, baro_rate: 1600, gs: 250, track: 110, category: 'A4' },
      { hex: 'vhiopp', flight: 'QFA143', lat: ausArrHighOppPt.lat, lon: ausArrHighOppPt.lon, alt_baro: 7125, baro_rate: -900, gs: 230, track: 170, category: 'A3' },
      { hex: 'vtax01', flight: 'SWA28Z', lat: ausTaxi1Pt.lat, lon: ausTaxi1Pt.lon, alt_baro: 'ground', gs: 12, track: 90, category: 'A3' },
      { hex: 'vtax02', flight: 'SWA59F', lat: ausTaxi2Pt.lat, lon: ausTaxi2Pt.lon, alt_baro: 'ground', gs: 10, track: 180, category: 'A3' },
    ],
    aus
  );
  const ausQ = buildRunwayQueues(ausClassified, aus);
  assert.deepEqual(ausQ.activeRunways.arrivals, ['27']);
  assert.deepEqual(ausQ.activeRunways.departures, ['35']);
  assert.equal(ausQ.arrivalQueue.find((a) => a.hex === 'vlowar')?.runwayId, '27');
  assert.equal(ausQ.arrivalQueue.find((a) => a.hex === 'vlowar')?.queueLabel, 'FINAL #1');
  assert.equal(ausQ.arrivalQueue.find((a) => a.hex === 'vhiarr')?.runwayId, null);
  assert.equal(ausQ.arrivalQueue.find((a) => a.hex === 'vhiarr')?.queueLabel, 'INBOUND');
  assert.equal(ausQ.arrivalQueue.find((a) => a.hex === 'vhiopp')?.runwayId, null);
  assert.equal(ausQ.departureQueue.find((a) => a.hex === 'vlowdp')?.runwayId, '35');
  // Unmapped center distance (0.2 / 0.3 nm) must NEVER set holdingShort=true or NEXT #1
  for (const hex of ['vtax01', 'vtax02']) {
    const t = ausQ.departureQueue.find((a) => a.hex === hex);
    assert.equal(t?.holdingShort, false, `${hex} must not be marked holdingShort on unmapped airport`);
    assert.notEqual(t?.queueLabel, 'NEXT #1', `${hex} must not be labeled NEXT #1 on unmapped airport`);
  }
  const lax = findAirportByCode('LAX');
  const arrivingUnmappedRoute = resolveAuthoritativeRoute({
    staticRoute: { provider: 'adsbdb.com', origin: lax, destination: aus },
    liveAdsb: { lat: ausTaxi1Pt.lat, lon: ausTaxi1Pt.lon, altFt: 0, onGround: true, groundSpeedKt: 12 },
    context: { airportIata: 'AUS', phase: 'taxiing', holdingShort: ausQ.departureQueue.find((a) => a.hex === 'vtax01')?.holdingShort },
  });
  assert.equal(arrivingUnmappedRoute.routeStatus, 'verified_static', 'Unmapped taxi-in arrival route must not be rejected as stale');

  // High-elevation unmapped airport (DEN 5,434 ft) evaluates virtual vote altitude gates AGL
  const den = findAirportByCode('DEN');
  const denLowPt = destPoint(den.lat, den.lon, 170, 2.0);
  const denHighPt = destPoint(den.lat, den.lon, 350, 12.0);
  const denQ = buildRunwayQueues(
    classifyAirportAircraft(
      [
        { hex: 'denlow', flight: 'UAL101', lat: denLowPt.lat, lon: denLowPt.lon, alt_baro: den.elevationFt + 325, baro_rate: -650, gs: 138, track: 350, category: 'A3' },
        { hex: 'denhi1', flight: 'UAL102', lat: denHighPt.lat, lon: denHighPt.lon, alt_baro: den.elevationFt + 5500, baro_rate: -1100, gs: 250, track: 170, category: 'A3' },
      ],
      den
    ),
    den
  );
  assert.deepEqual(denQ.activeRunways.arrivals, ['35'], 'DEN +325 ft AGL arrival must win virtual vote over +5,500 ft AGL arrival');
  assert.equal(denQ.arrivalQueue.find((a) => a.hex === 'denlow')?.runwayId, '35');
  assert.equal(denQ.arrivalQueue.find((a) => a.hex === 'denhi1')?.runwayId, null);
});

test('QA-032: registers APAC/AU/EEA/African carriers (incl. QLK alias) and keeps A0/null commercial airliners under Commercial-only', () => {
  // 1. No duplicate ICAO codes in AIRLINES; QF primary mapping remains QFA/Qantas
  const seenIcao = new Set();
  for (const al of AIRLINES) {
    assert.equal(seenIcao.has(al.icao), false, `Duplicate airline ICAO: ${al.icao}`);
    seenIcao.add(al.icao);
  }
  const qf = parseFlightCode('QF107');
  assert.equal(qf?.iataCode, 'QF107');
  assert.equal(qf?.icaoCode, 'QFA107');
  assert.equal(qf?.airlineName, 'Qantas');

  // 2. All QA-032 APAC, Australian, EEA, and African carriers normalize IATA codes & stay commercial for A0 and null
  const carriers = [
    // APAC
    ['TGW741', 'TR741', 'TGW741', 'TR', 'TGW', 'Scoot'],
    ['AXM120', 'AK120', 'AXM120', 'AK', 'AXM', 'AirAsia'],
    ['XAX522', 'D7522', 'XAX522', 'D7', 'XAX', 'AirAsia X'],
    ['GIA712', 'GA712', 'GIA712', 'GA', 'GIA', 'Garuda Indonesia'],
    ['BTK6101', 'ID6101', 'BTK6101', 'ID', 'BTK', 'Batik Air'],
    ['LNI305', 'JT305', 'LNI305', 'JT', 'LNI', 'Lion Air'],
    ['CXA801', 'MF801', 'CXA801', 'MF', 'CXA', 'XiamenAir'],
    ['CSC8802', '3U8802', 'CSC8802', '3U', 'CSC', 'Sichuan Airlines'],
    ['CHH498', 'HU498', 'CHH498', 'HU', 'CHH', 'Hainan Airlines'],
    ['IGO214', '6E214', 'IGO214', '6E', 'IGO', 'IndiGo'],
    ['CEB804', '5J804', 'CEB804', '5J', 'CEB', 'Cebu Pacific'],
    ['RBA009', 'BI9', 'RBA9', 'BI', 'RBA', 'Royal Brunei Airlines'],
    ['ALK503', 'UL503', 'ALK503', 'UL', 'ALK', 'SriLankan Airlines'],
    ['SKY005', 'BC5', 'SKY5', 'BC', 'SKY', 'Skymark Airlines'],
    ['SFJ041', '7G41', 'SFJ41', '7G', 'SFJ', 'StarFlyer'],
    ['ADO017', 'HD17', 'ADO17', 'HD', 'ADO', 'AIRDO'],
    ['JJP201', 'GK201', 'JJP201', 'GK', 'JJP', 'Jetstar Japan'],
    // Australian
    ['VOZ925', 'VA925', 'VOZ925', 'VA', 'VOZ', 'Virgin Australia'],
    ['JST509', 'JQ509', 'JST509', 'JQ', 'JST', 'Jetstar Airways'],
    ['RXA614', 'ZL614', 'RXA614', 'ZL', 'RXA', 'Rex Airlines'],
    ['QLK123', 'QF123', 'QLK123', 'QF', 'QLK', 'QantasLink'],
    // EEA
    ['TRA67J', 'HV67J', 'TRA67J', 'HV', 'TRA', 'Transavia'],
    ['KLC1337', 'WA1337', 'KLC1337', 'WA', 'KLC', 'KLM Cityhopper'],
    ['VLG8312', 'VY8312', 'VLG8312', 'VY', 'VLG', 'Vueling'],
    ['WZZ241', 'W6241', 'WZZ241', 'W6', 'WZZ', 'Wizz Air'],
    ['WMT512', 'W4512', 'WMT512', 'W4', 'WMT', 'Wizz Air Malta'],
    ['EWG902', 'EW902', 'EWG902', 'EW', 'EWG', 'Eurowings'],
    ['NOZ1402', 'DY1402', 'NOZ1402', 'DY', 'NOZ', 'Norwegian Air Shuttle'],
    ['NSZ3511', 'D83511', 'NSZ3511', 'D8', 'NSZ', 'Norwegian Air Sweden'],
    ['BTI612', 'BT612', 'BTI612', 'BT', 'BTI', 'airBaltic'],
    ['AEE601', 'A3601', 'AEE601', 'A3', 'AEE', 'Aegean Airlines'],
    ['AEA109', 'UX109', 'AEA109', 'UX', 'AEA', 'Air Europa'],
    ['BEL2134', 'SN2134', 'BEL2134', 'SN', 'BEL', 'Brussels Airlines'],
    ['CFG2014', 'DE2014', 'CFG2014', 'DE', 'CFG', 'Condor'],
    ['TFL301', 'OR301', 'TFL301', 'OR', 'TFL', 'TUI fly Netherlands'],
    ['TOM418', 'BY418', 'TOM418', 'BY', 'TOM', 'TUI Airways'],
    // African
    ['SAA203', 'SA203', 'SAA203', 'SA', 'SAA', 'South African Airways'],
    ['LNK412', '4Z412', 'LNK412', '4Z', 'LNK', 'Airlink'],
    ['SFR105', 'FA105', 'SFR105', 'FA', 'SFR', 'FlySafair'],
    ['MSR840', 'MS840', 'MSR840', 'MS', 'MSR', 'EgyptAir'],
    ['RAM201', 'AT201', 'RAM201', 'AT', 'RAM', 'Royal Air Maroc'],
    ['TAR716', 'TU716', 'TAR716', 'TU', 'TAR', 'Tunisair'],
    ['RWD304', 'WB304', 'RWD304', 'WB', 'RWD', 'RwandAir'],
    ['MAU042', 'MK42', 'MAU42', 'MK', 'MAU', 'Air Mauritius'],
    ['DTA578', 'DT578', 'DTA578', 'DT', 'DTA', 'TAAG Angola Airlines'],
  ];
  for (const [raw, iataCode, icaoCode, airlineIata, airlineIcao, airlineName] of carriers) {
    const parsed = parseFlightCode(raw);
    assert.ok(parsed, `Expected ${raw} to parse`);
    assert.equal(parsed.iataCode, iataCode);
    assert.equal(parsed.icaoCode, icaoCode);
    assert.equal(parsed.airlineIata, airlineIata);
    assert.equal(parsed.airlineIcao, airlineIcao);
    assert.equal(parsed.airlineName, airlineName);
    assert.equal(isCommercialAircraft(raw, parsed, { category: 'A0' }), true, `${raw} must stay commercial with category A0`);
    assert.equal(isCommercialAircraft(raw, parsed, { category: null }), true, `${raw} must stay commercial with category null`);
    const iconSvg = renderAirlineIconSvg(raw, airlineName);
    if (airlineIata === 'QF') {
      assert.ok(iconSvg.includes('/icons/airlines/QF.png'), `${raw} should reuse Qantas logo`);
    } else {
      assert.ok(iconSvg.includes(`>${airlineIata}<`), `${raw} monogram should render ${airlineIata}`);
    }
  }

  // 3. Unknown ICAO carriers with category A0 or null stay commercial iff aircraft type is a known airliner
  const zzyParsed = parseFlightCode('ZZY123');
  for (const typeCode of ['B738', 'A320', 'B789', 'A359', 'A20N', 'E295']) {
    assert.equal(isCommercialAircraft('ZZY123', zzyParsed, { category: 'A0', t: typeCode }), true, `${typeCode} A0`);
    assert.equal(isCommercialAircraft('ZZY123', zzyParsed, { category: null, t: typeCode }), true, `${typeCode} null`);
  }
  assert.equal(isCommercialAircraft('ZZY123', zzyParsed, { category: 'A0', t: 'C172' }), false);
  assert.equal(isCommercialAircraft('ZZY123', zzyParsed, { category: 'A0', t: 'CL35' }), false);
  assert.equal(isCommercialAircraft('ZZY123', zzyParsed, { category: 'A0' }), false);
  assert.equal(isCommercialAircraft('ZZY123', zzyParsed, { category: 'A1', t: 'B738' }), false);
  assert.equal(isCommercialAircraft('ZZY123', zzyParsed, { category: 'A2', t: 'B738' }), false);
  for (const nonComm of [
    ['N123AB', null, { category: 'A0', t: 'B738' }],
    ['VH-ABC', null, { category: 'A0', t: 'B738' }],
    ['G-EZTA', null, { category: 'A0', t: 'A320' }],
    ['EJA412', parseFlightCode('EJA412'), { category: 'A0', t: 'B738' }],
    ['RCH101', parseFlightCode('RCH101'), { category: 'A0', t: 'B789' }],
  ]) {
    assert.equal(isCommercialAircraft(...nonComm), false, `${nonComm[0]} must remain non-commercial`);
  }

  // 4. End-to-end SYD, AMS, SIN, and JNB live probe regressions under Commercial-only
  const syd = findAirportByCode('SYD');
  const sydComm = filterAirportActivity(
    classifyAirportAircraft(
      [
        { hex: '7c6b01', flight: 'VOZ925  ', lat: syd.lat + 0.02, lon: syd.lon, alt_baro: 1400, baro_rate: 1800, gs: 185, track: 347, t: 'B738', category: 'A0' },
        { hex: '7c6b02', flight: 'VOZ555  ', lat: syd.lat + 0.03, lon: syd.lon - 0.01, alt_baro: 2100, baro_rate: 1900, gs: 195, track: 345, t: 'B738', category: 'A0' },
        { hex: '7c6b03', flight: 'JST509  ', lat: syd.lat - 0.02, lon: syd.lon + 0.01, alt_baro: 1600, baro_rate: 1700, gs: 180, track: 165, t: 'A320', category: 'A0' },
        { hex: '7c6b04', flight: 'JST604  ', lat: syd.lat, lon: syd.lon + 0.002, alt_baro: 'ground', baro_rate: 0, gs: 85, track: 347, t: 'A320', category: 'A0' },
        { hex: '780a01', flight: 'CXA801  ', lat: syd.lat + 0.05, lon: syd.lon + 0.05, alt_baro: 7400, baro_rate: 1600, gs: 250, track: 110, t: 'B789', category: 'A0' },
        { hex: '7c6b99', flight: 'VH-ABC  ', r: 'VH-ABC', lat: syd.lat + 0.01, lon: syd.lon + 0.01, alt_baro: 900, baro_rate: 600, gs: 95, track: 300, t: 'P28A', category: 'A0' },
      ],
      syd
    ),
    { commercialOnly: true }
  );
  assert.deepEqual(sydComm.takingOff.map((a) => a.iataCode).sort(), ['JQ509', 'MF801', 'VA555', 'VA925']);
  assert.deepEqual(sydComm.taxiing.map((a) => a.iataCode), ['JQ604']);
  assert.equal(sydComm.counts.total, 5);

  const ams = findAirportByCode('AMS');
  const amsComm = filterAirportActivity(
    classifyAirportAircraft(
      [
        { hex: '484001', flight: 'TRA67J  ', lat: ams.lat, lon: ams.lon + 0.04, alt_baro: 400, baro_rate: -650, gs: 135, track: 270, t: 'B738', category: null },
        { hex: '484002', flight: 'TRA69V  ', lat: ams.lat - 0.05, lon: ams.lon - 0.08, alt_baro: 11200, baro_rate: -1100, gs: 260, track: 80, t: 'B738', category: null },
        { hex: '484003', flight: 'TRA28Z  ', lat: ams.lat + 0.002, lon: ams.lon, alt_baro: 'ground', baro_rate: 0, gs: 12, track: 90, t: 'B738', category: null },
        { hex: '484004', flight: 'TRA59F  ', lat: ams.lat, lon: ams.lon + 0.003, alt_baro: 'ground', baro_rate: 0, gs: 10, track: 180, t: 'A21N', category: null },
        { hex: '484005', flight: 'TRA10K  ', lat: ams.lat + 0.03, lon: ams.lon, alt_baro: 2200, baro_rate: 1800, gs: 190, track: 0, t: 'B738', category: null },
      ],
      ams
    ),
    { commercialOnly: true }
  );
  assert.equal(amsComm.counts.total, 5);
  assert.ok(
    [...amsComm.takingOff, ...amsComm.approaching, ...amsComm.taxiing].every((a) => a.iataCode.startsWith('HV'))
  );

  const sin = findAirportByCode('SIN');
  const sinComm = filterAirportActivity(
    classifyAirportAircraft(
      [
        { hex: '76cd01', flight: 'TGW741  ', lat: sin.lat + 0.03, lon: sin.lon + 0.01, alt_baro: 1800, baro_rate: 1600, gs: 185, track: 20, t: 'A20N', category: null },
      ],
      sin
    ),
    { commercialOnly: true }
  );
  assert.deepEqual(sinComm.takingOff.map((a) => a.iataCode), ['TR741']);

  const jnb = findAirportByCode('JNB');
  const jnbComm = filterAirportActivity(
    classifyAirportAircraft(
      [
        { hex: '00b001', flight: 'SAA203  ', lat: jnb.lat + 0.03, lon: jnb.lon + 0.01, alt_baro: jnb.elevationFt + 1500, baro_rate: 1800, gs: 190, track: 30, t: 'A333', category: 'A0' },
        { hex: '00b002', flight: 'LNK412  ', lat: jnb.lat - 0.03, lon: jnb.lon - 0.01, alt_baro: jnb.elevationFt + 900, baro_rate: -700, gs: 140, track: 30, t: 'E190', category: null },
        { hex: '00b003', flight: 'SFR105  ', lat: jnb.lat + 0.002, lon: jnb.lon, alt_baro: 'ground', baro_rate: 0, gs: 14, track: 30, t: 'B738', category: 'A0' },
        { hex: '00b004', flight: 'MSR840  ', lat: jnb.lat + 0.04, lon: jnb.lon + 0.02, alt_baro: jnb.elevationFt + 2400, baro_rate: 1600, gs: 205, track: 25, t: 'B789', category: null },
        { hex: '00b005', flight: 'RAM201  ', lat: jnb.lat - 0.04, lon: jnb.lon - 0.02, alt_baro: jnb.elevationFt + 1200, baro_rate: -750, gs: 145, track: 25, t: 'B788', category: 'A0' },
      ],
      jnb
    ),
    { commercialOnly: true }
  );
  assert.equal(jnbComm.counts.total, 5);
  assert.deepEqual(
    [...jnbComm.takingOff, ...jnbComm.approaching, ...jnbComm.taxiing].map((a) => a.iataCode).sort(),
    ['4Z412', 'AT201', 'FA105', 'MS840', 'SA203']
  );
});

test('Option 1 ATC Radio domain: frequencies, regional policy, D-ATIS parser, BYO HTTPS validation, and R2 ViewModel', () => {
  const sfo = findAirportByCode('SFO');
  const hnd = findAirportByCode('HND');
  const sin = findAirportByCode('SIN');
  const cdg = findAirportByCode('CDG');
  const syd = findAirportByCode('SYD');
  const oak = findAirportByCode('OAK');

  assert.ok(ATC_FREQUENCIES_BY_IATA.SFO);
  const sfoProfile = getAirportAtcProfile(sfo);
  assert.equal(sfoProfile.liveAtcSupported, true);
  assert.equal(sfoProfile.liveAtcUrl, 'https://www.liveatc.net/search/?icao=KSFO');
  assert.equal(sfoProfile.regionNotice, null);
  assert.equal(sfoProfile.channels.length, 5);

  for (const restricted of [hnd, sin, cdg]) {
    const prof = getAirportAtcProfile(restricted);
    assert.equal(prof.liveAtcSupported, false, `${restricted.iata} must show regional restriction`);
    assert.equal(prof.liveAtcUrl, null);
    assert.ok(prof.regionNotice.length > 10);
  }
  assert.equal(getAirportAtcProfile(syd).liveAtcSupported, true);
  const oakProfile = getAirportAtcProfile(oak);
  assert.equal(oakProfile.hasCuratedFrequencies, false);
  assert.equal(oakProfile.liveAtcUrl, 'https://www.liveatc.net/search/?icao=KOAK');

  // Phase auto-recommendation (both queue_arr and approaching select APP 135.10)
  assert.equal(recommendChannelForPhase('queue_dep').channelId, 'twr');
  assert.equal(recommendChannelForPhase('queue_arr').channelId, 'app');
  assert.equal(recommendChannelForPhase('approaching').channelId, 'app');
  assert.equal(recommendChannelForPhase('ground').channelId, 'gnd');
  assert.equal(recommendChannelForPhase('unknown').channelId, 'twr');

  // Uncurated airport ariaLabel does not duplicate role ("TWR TWR")
  const oakVm = buildAtcRadioViewModel({ primaryAirport: oak, activityFilter: 'queue_dep' });
  assert.equal(oakVm.headerPill.ariaLabel, 'Open OAK ATC Radio Comms Deck (TWR)');

  // Strict HTTPS BYO stream validation
  assert.deepEqual(validateByoStreamUrl(''), { valid: true, url: '' });
  assert.equal(validateByoStreamUrl('https://icecast.example.com/ksfo.mp3').valid, true);
  assert.equal(validateByoStreamUrl('http://icecast.example.com/ksfo.mp3').valid, false);
  assert.equal(validateByoStreamUrl('javascript:alert(1)').valid, false);
  assert.equal(validateByoStreamUrl('https://example.com/has space.mp3').valid, false);
  assert.equal(validateByoStreamUrl('not a url').valid, false);

  // D-ATIS parser
  const parsedDatis = parseDatisSummary(
    'SFO ATIS INFO A 0456Z. 29011G18KT 10SM FEW025 14/09 A3004. ILS RY 28L AND 28R APCH IN USE. DEPG RWYS 01L, 01R.'
  );
  assert.equal(parsedDatis.infoCode, 'A');
  assert.equal(parsedDatis.timeZulu, '0456Z');
  assert.equal(parsedDatis.wind, '29011G18KT');
  assert.equal(parsedDatis.altimeter, '30.04');
  assert.deepEqual(parsedDatis.runways, ['28L', '28R', '01L', '01R']);
  assert.match(parsedDatis.summary, /WIND 29011G18KT/);
  assert.match(parsedDatis.summary, /ALT 30\.04/);
  assert.equal(parseDatisSummary('').summary, '');

  assert.equal(isUsDatisAirport(sfo), true);
  assert.equal(isUsDatisAirport(hnd), false);

  const byo = resolveByoStreamForAirport(
    { atcByoStreams: { SFO: { url: 'https://radio.home.example/twr.mp3', label: 'Home RTL-SDR' } } },
    'SFO'
  );
  assert.deepEqual(byo, { url: 'https://radio.home.example/twr.mp3', label: 'Home RTL-SDR' });
  assert.equal(resolveByoStreamForAirport({ atcByoStreams: { SFO: 'http://insecure.example/x' } }, 'SFO'), null);

  // Layout R2 ViewModel: SFO DEP + live D-ATIS + BYO playing with deck closed -> mini-tuner visible
  const vmSfo = buildAtcRadioViewModel({
    primaryAirport: sfo,
    activityFilter: 'queue_dep',
    atcDeckOpen: false,
    atisByIcao: {
      KSFO: {
        loading: false,
        data: {
          code: 'A',
          time: '0456Z',
          summary: parsedDatis.summary,
          entries: [{ type: 'combined', datis: 'SFO ATIS INFO A 0456Z.' }],
        },
      },
    },
    settings: { atcByoStreams: { SFO: { url: 'https://radio.home.example/twr.mp3', label: 'Home RTL-SDR' } } },
    atcPlayback: {
      status: 'playing',
      airportIata: 'SFO',
      channelRole: 'TWR',
      frequency: '120.50',
      streamUrl: 'https://radio.home.example/twr.mp3',
    },
  });
  assert.equal(vmSfo.headerPill.frequency, '120.50');
  assert.equal(vmSfo.headerPill.atisBadge, 'A');
  assert.equal(vmSfo.headerPill.isPlaying, true);
  assert.equal(vmSfo.miniTuner.visible, true);
  assert.match(vmSfo.miniTuner.label, /SFO TWR · 120\.50/);

  // Deck open hides persistent mini-tuner to avoid duplicate playback bars
  const vmDeckOpen = buildAtcRadioViewModel({
    primaryAirport: sfo,
    activityFilter: 'approaching',
    atcDeckOpen: true,
    atcPlayback: { status: 'playing', airportIata: 'SFO', channelRole: 'APP', frequency: '135.10' },
  });
  assert.equal(vmDeckOpen.deck.activeChannel.id, 'app');
  assert.equal(vmDeckOpen.miniTuner.visible, false);
  assert.equal(vmDeckOpen.deck.liveAtc.usesExternalSafariScheme, false);
  assert.equal(vmDeckOpen.deck.liveAtc.launchUrl, 'https://www.liveatc.net/search/?icao=KSFO');
  assert.equal(vmDeckOpen.deck.liveAtc.guide?.steps.length, 3);
  assert.match(vmDeckOpen.deck.liveAtc.guide.steps[0], /NorCal Approach \(APP\)/);

  // iOS Home Screen standalone PWA uses x-safari-https:// to break out into real Safari
  assert.equal(
    toIosSafariExternalUrl('https://www.liveatc.net/search/?icao=KSFO'),
    'x-safari-https://www.liveatc.net/search/?icao=KSFO'
  );
  const vmIosPwa = buildAtcRadioViewModel({
    primaryAirport: sfo,
    activityFilter: 'queue_dep',
    atcDeckOpen: true,
    isIosStandalone: true,
  });
  assert.equal(vmIosPwa.deck.liveAtc.usesExternalSafariScheme, true);
  assert.equal(vmIosPwa.deck.liveAtc.launchUrl, 'x-safari-https://www.liveatc.net/search/?icao=KSFO');
  assert.equal(vmIosPwa.deck.liveAtc.url, 'https://www.liveatc.net/search/?icao=KSFO');
  assert.match(vmIosPwa.deck.liveAtc.ctaLabel, /Open in Safari \(KSFO\)/);
  assert.match(vmIosPwa.deck.liveAtc.guide.steps[1], /SFO Tower \(TWR\)/);
  assert.ok(vmIosPwa.deck.liveAtc.guide.fallbackNote);

  // Restricted HND view model
  const vmHnd = buildAtcRadioViewModel({
    primaryAirport: hnd,
    activityFilter: 'ground',
    atcDeckOpen: true,
  });
  assert.equal(vmHnd.headerPill.atisBadge, 'VHF');
  assert.equal(vmHnd.deck.activeChannel.id, 'gnd');
  assert.equal(vmHnd.deck.liveAtc.supported, false);
  assert.equal(vmHnd.deck.liveAtc.guide, null);
  assert.match(vmHnd.deck.liveAtc.regionNotice, /Japan/i);

  // Mechanical VHF frequency drum spinner calculations (up, down, wraparound, and static guards)
  const spinUp = computeFrequencyDrumSteps('120.50', '135.10');
  assert.equal(spinUp.direction, 'up');
  assert.equal(spinUp.columns[0].changed, false); // leading '1' stays steady
  assert.equal(spinUp.columns[1].startIdx, 2);
  assert.equal(spinUp.columns[1].endIdx, 3);
  assert.equal(spinUp.columns[4].startIdx, 5);
  assert.equal(spinUp.columns[4].endIdx, 11); // 5 -> 6..9 -> 0 -> 1 wrap upward
  assert.equal(spinUp.columns[5].startIdx, 0);
  assert.equal(spinUp.columns[5].endIdx, 10); // trailing 0 completes 1 drum turn

  const spinDown = computeFrequencyDrumSteps('135.10', '118.20');
  assert.equal(spinDown.direction, 'down');
  assert.equal(spinDown.columns[1].startIdx, 13);
  assert.equal(spinDown.columns[1].endIdx, 11); // 3 -> 2 -> 1 downward
  assert.equal(spinDown.columns[2].startIdx, 15);
  assert.equal(spinDown.columns[2].endIdx, 8); // 5 -> ..0 -> 9 -> 8 downward wrap
  assert.equal(computeFrequencyDrumSteps('120.50', '120.50'), null);
  assert.equal(computeFrequencyDrumSteps('VHF', '120.50'), null);
});
