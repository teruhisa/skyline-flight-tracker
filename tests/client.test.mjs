import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { loadPersistedState, savePersistedState } from '../public/js/client/stateStore.js';
import {
  fetchAirportActivity,
  fetchAirportAtis,
  fetchDestinationWeather,
  fetchFlightsFromIcsUrl,
  fetchRuntimeConfig,
  lookupFlight,
} from '../public/js/client/apiClient.js';
import { AudioRadioController } from '../public/js/client/audioRadioController.js';
import {
  cacheFlightMapPack,
  clearAllFlightCaches,
  deleteFlightMapPack,
  pruneExpiredFlightCaches,
} from '../public/js/client/tileCacheManager.js';
import { getCurrentLocationOnce, GpsWatcher } from '../public/js/client/gpsTracker.js';
import { syncFlightsFromGoogleCalendar } from '../public/js/client/googleCalendarClient.js';
import {
  renderAirportView,
  renderAtcRadioUi,
  renderFlightDetailCard,
} from '../public/js/client/sduiRenderer.js';
import { buildAtcRadioViewModel } from '../public/js/domain/atcRadio.js';
import { SheetCurtainController } from '../public/js/client/sheetCurtain.js';
import {
  buildAirportViewModel,
  buildFlightDetailViewModel,
  resolveRouteTabViewMode,
  resolveUnitedTelemetryTarget,
} from '../public/js/domain/presenter.js';
import { findAirportByCode } from '../public/js/domain/airportLocator.js';
import { buildUnitedSampleTelemetry } from '../public/js/domain/unitedInflightParser.js';
import { resolveFlightPosition } from '../public/js/domain/flightProgressEstimator.js';
import { greatCirclePath, haversineKm, initialBearingDeg } from '../public/js/domain/geoMath.js';
import {
  mergeRefreshedRouteFlight,
  shouldRefreshRouteTelemetry,
} from '../public/js/domain/radarUpdatePolicy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

function createFakeLocalStorage(options = {}) {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      if (options.throwOnSet) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      store.set(k, String(v));
    },
    clear() {
      store.clear();
    },
  };
}

function createFakeCaches(options = {}) {
  const buckets = new Map();
  return {
    _buckets: buckets,
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const map = buckets.get(name);
      return {
        async match(req) {
          const key = typeof req === 'string' ? req : req.url;
          return map.get(key) || undefined;
        },
        async put(req, res) {
          if (options.quotaAfter !== undefined && map.size >= options.quotaAfter) {
            const err = new Error('Quota exceeded');
            err.name = 'QuotaExceededError';
            throw err;
          }
          const key = typeof req === 'string' ? req : req.url;
          map.set(key, res);
        },
        async addAll(urls) {
          for (const u of urls) {
            map.set(u, new Response('cached-shell', { status: 200 }));
          }
        },
      };
    },
    async match(req) {
      const key = typeof req === 'string' ? req : req.url;
      for (const map of buckets.values()) {
        if (map.has(key)) return map.get(key);
      }
      return undefined;
    },
    async keys() {
      return Array.from(buckets.keys());
    },
    async delete(name) {
      return buckets.delete(name);
    },
  };
}

test('stateStore: sanitizes corrupt/wrong-typed JSON and handles QuotaExceededError cleanly', () => {
  const prevStorage = globalThis.localStorage;
  try {
    globalThis.localStorage = createFakeLocalStorage();

    // Empty storage returns clean defaults (commercialOnly defaults to true)
    const empty = loadPersistedState();
    assert.deepEqual(empty.trips, []);
    assert.equal(empty.settings.commercialOnly, true);

    // Corrupt JSON recovers without throwing
    globalThis.localStorage.setItem('skyline_flight_tracker_v1', '{broken-json');
    assert.deepEqual(loadPersistedState().trips, []);

    // Wrong schema types (arrays instead of objects, non-array trips) sanitized safely
    globalThis.localStorage.setItem(
      'skyline_flight_tracker_v1',
      JSON.stringify({
        primaryAirport: ['not', 'an', 'object'],
        trips: 'not-an-array',
        activeFlightId: 12345,
        watchedFlightCode: 999,
        cachedPacks: ['bad'],
        settings: 'bad',
      })
    );
    const sanitized = loadPersistedState();
    assert.equal(sanitized.primaryAirport, null);
    assert.deepEqual(sanitized.trips, []);
    assert.equal(sanitized.activeFlightId, null);
    assert.equal(sanitized.watchedFlightCode, '');
    assert.deepEqual(sanitized.cachedPacks, {});
    assert.equal(sanitized.settings.commercialOnly, true);

    // Valid round-trip save (including explicit commercialOnly: false & stripping sensitive PNR confirmationCode)
    const ok = savePersistedState({
      primaryAirport: { iata: 'SFO' },
      trips: [{ id: 'flt_UA1947_2026-12-24', confirmationCode: 'SECRET1' }],
      activeFlightId: 'flt_UA1947_2026-12-24',
      watchedFlightCode: 'UA1947',
      knownArrivalsByAirport: {
        SFO: { UA2400: 1700000000000, BAD: 'not-a-num', ZERO: 0 },
        '12345': { NO: 1700000000000 },
      },
      settings: { commercialOnly: false, airlabsKey: 'k', keyHintDismissed: true },
    });
    assert.equal(ok, true);
    const loaded = loadPersistedState();
    assert.equal(loaded.primaryAirport.iata, 'SFO');
    assert.equal(loaded.trips.length, 1);
    assert.equal(loaded.trips[0].confirmationCode, undefined, 'PNR confirmationCode must not persist in localStorage');
    assert.deepEqual(loaded.knownArrivalsByAirport, { SFO: { UA2400: 1700000000000 } });
    assert.equal(loaded.settings.commercialOnly, false);
    assert.equal(loaded.settings.keyHintDismissed, true);

    // Legacy PNR confirmationCode already present in localStorage is also stripped on read
    globalThis.localStorage.setItem(
      'skyline_flight_tracker_v1',
      JSON.stringify({
        trips: [{ id: 'flt_legacy', flightCode: 'UA1947', confirmationCode: 'LEGACY_PNR' }],
      })
    );
    const legacyLoaded = loadPersistedState();
    assert.equal(legacyLoaded.trips.length, 1);
    assert.equal(legacyLoaded.trips[0].confirmationCode, undefined, 'Legacy PNR must be stripped on read');

    // QuotaExceededError returns false instead of crashing
    globalThis.localStorage = createFakeLocalStorage({ throwOnSet: true });
    assert.equal(savePersistedState({ trips: [] }), false);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('apiClient: handles non-JSON 502/503 gateway errors, query params, and optional headers safely', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const captured = [];
    globalThis.fetch = async (url, init) => {
      captured.push({ url, init });
      if (url === '/api/config') {
        return new Response('<html>Bad Gateway</html>', { status: 502 });
      }
      if (url.startsWith('/api/airport-activity')) {
        return new Response('<html>503 Service Unavailable</html>', { status: 503 });
      }
      if (url.startsWith('/api/flight-lookup')) {
        return new Response(JSON.stringify({ ok: true, flight: { flightCode: 'UA1947' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/calendar-ics')) {
        return new Response(JSON.stringify({ flights: [{ flightCode: 'JL1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/destination-weather')) {
        return new Response(
          JSON.stringify({ ok: true, weather: { iata: 'HND', current: { tempC: 11 } } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('', { status: 200 });
    };

    // fetchRuntimeConfig degrades gracefully on 502, and parses 200 JSON cleanly
    const cfg502 = await fetchRuntimeConfig();
    assert.equal(cfg502.keylessMode, true);

    globalThis.fetch = async (url, init) => {
      captured.push({ url, init });
      if (url === '/api/config') {
        return new Response(JSON.stringify({ keylessMode: false, hasServerScheduleKeys: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/airport-activity?radiusNm=15&lat=37.62')) {
        return new Response(JSON.stringify({ ok: true, counts: { total: 1 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/airport-activity')) {
        return new Response('<html>503 Service Unavailable</html>', { status: 503 });
      }
      if (url.includes('code=BAD')) {
        return new Response(JSON.stringify({ error: 'Invalid flight code' }), { status: 400 });
      }
      if (url.startsWith('/api/flight-lookup')) {
        return new Response(JSON.stringify({ ok: true, flight: { flightCode: 'UA1947' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/calendar-ics') {
        const body = JSON.parse(init?.body || '{}');
        if (String(body.url || '').includes('bad.ics')) {
          return new Response('Bad Gateway', { status: 502 });
        }
        return new Response(JSON.stringify({ flights: [{ flightCode: 'JL1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/destination-weather')) {
        return new Response(
          JSON.stringify({ ok: true, weather: { iata: 'HND', current: { tempC: 11 } } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('', { status: 200 });
    };

    const cfg200 = await fetchRuntimeConfig();
    assert.equal(cfg200.hasServerScheduleKeys, true);

    const coordAct = await fetchAirportActivity({ lat: 37.62, lon: -122.38 }, 15);
    assert.equal(coordAct.counts.total, 1);

    // HTML 503 throws clean message with HTTP status instead of SyntaxError
    await assert.rejects(
      () => fetchAirportActivity({ iata: 'SFO' }, 25),
      /Failed to load airport activity \(HTTP 503\)/
    );

    // lookupFlight error & happy paths
    await assert.rejects(() => lookupFlight('BAD', '2026-12-24'), /Invalid flight code/);
    const flightRes = await lookupFlight(
      'UA1947',
      '2026-12-24',
      { airlabsKey: ' key1 ', aviationstackKey: ' key2 ' },
      { airportIata: 'SFO', phase: 'taking_off' }
    );
    assert.equal(flightRes.flight.flightCode, 'UA1947');
    const lookupCall = captured.find((c) => c.url.includes('code=UA1947'));
    assert.ok(lookupCall.url.includes('airport=SFO'));
    assert.ok(lookupCall.url.includes('phase=taking_off'));
    assert.equal(lookupCall.init.headers['X-Airlabs-Key'], 'key1');
    assert.equal(lookupCall.init.headers['X-Aviationstack-Key'], 'key2');

    // fetchFlightsFromIcsUrl uses POST JSON body (never leaks secret .ics URL in query string)
    const flights = await fetchFlightsFromIcsUrl('https://calendar.google.com/calendar/ical/x/basic.ics', true);
    assert.equal(flights.length, 1);
    assert.equal(flights[0].flightCode, 'JL1');
    const icsCall = captured.find((c) => c.url === '/api/calendar-ics');
    assert.equal(icsCall.init.method, 'POST');
    assert.equal(icsCall.init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(icsCall.init.body), {
      url: 'https://calendar.google.com/calendar/ical/x/basic.ics',
      includePast: true,
    });
    await assert.rejects(() => fetchFlightsFromIcsUrl('https://calendar.google.com/bad.ics'), /HTTP 502/);
    const wx = await fetchDestinationWeather('hnd');
    assert.equal(wx.iata, 'HND');
    assert.equal(await fetchDestinationWeather(''), null);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('tileCacheManager: reports accurate completion, aborts on QuotaExceededError, and prunes expired packs', async () => {
  const prevCaches = globalThis.caches;
  const prevFetch = globalThis.fetch;
  const sfo = findAirportByCode('SFO');
  const lax = findAirportByCode('LAX');
  const flight = {
    id: 'flt_UA100_2026-12-24',
    origin: sfo,
    destination: lax,
    arrivalIso: '2026-12-24T20:00:00Z',
  };

  try {
    // 1. Happy path -> completed: true, failedTiles: 0
    globalThis.caches = createFakeCaches();
    globalThis.fetch = async () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
    const progressEvents = [];
    const okMeta = await cacheFlightMapPack(flight, (p) => progressEvents.push(p), { breatherMs: 0 });
    assert.equal(okMeta.completed, true);
    assert.equal(okMeta.failedTiles, 0);
    assert.equal(okMeta.cachedTiles, okMeta.totalTiles);
    assert.ok(progressEvents.length > 0);
    assert.equal(progressEvents[progressEvents.length - 1].pct, 100);

    // 2. Total fetch outage (all 503) -> completed MUST be false (Round 1 P0 regression!)
    globalThis.caches = createFakeCaches();
    globalThis.fetch = async () => new Response('down', { status: 503 });
    const failedMeta = await cacheFlightMapPack(flight, null, { breatherMs: 0 });
    assert.equal(failedMeta.completed, false);
    assert.equal(failedMeta.cachedTiles, 0);
    assert.equal(failedMeta.failedTiles, failedMeta.totalTiles);

    // 2b. HTTP 429 rate-limit aborts early and sets rateLimited: true, completed: false
    globalThis.caches = createFakeCaches();
    let fetchCallsOn429 = 0;
    globalThis.fetch = async () => {
      fetchCallsOn429 += 1;
      return new Response('Too Many Requests', { status: 429 });
    };
    const rateLimitedMeta = await cacheFlightMapPack(flight, null, { breatherMs: 0, concurrency: 2 });
    assert.equal(rateLimitedMeta.rateLimited, true);
    assert.equal(rateLimitedMeta.completed, false);
    assert.ok(fetchCallsOn429 <= 4, `Expected early abort on 429, got ${fetchCallsOn429} calls`);

    // 2c. HTTP 403 also aborts early & sets rateLimited: true
    globalThis.caches = createFakeCaches();
    let fetchCallsOn403 = 0;
    globalThis.fetch = async () => {
      fetchCallsOn403 += 1;
      return new Response('Forbidden', { status: 403 });
    };
    const forbiddenMeta = await cacheFlightMapPack(flight, null, { breatherMs: 0, concurrency: 2 });
    assert.equal(forbiddenMeta.rateLimited, true);
    assert.equal(forbiddenMeta.completed, false);
    assert.ok(fetchCallsOn403 <= 4, `Expected early abort on 403, got ${fetchCallsOn403} calls`);

    // 2d. SW synthetic 1x1 offline fallback PNG (X-Skyline-Offline-Tile: 1) MUST be rejected, never saved!
    globalThis.caches = createFakeCaches();
    globalThis.fetch = async () =>
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'X-Skyline-Offline-Tile': '1' },
      });
    const swFallbackMeta = await cacheFlightMapPack(flight, null, { breatherMs: 0 });
    assert.equal(swFallbackMeta.completed, false);
    assert.equal(swFallbackMeta.cachedTiles, 0);
    assert.equal(swFallbackMeta.failedTiles, swFallbackMeta.totalTiles);

    // 2e. Cross-cache dedup copies already-cached runtime tiles without hitting network
    globalThis.caches = createFakeCaches();
    const runtimeBucket = await globalThis.caches.open('skyline-tiles-runtime-v3');
    let dedupFetchCalls = 0;
    globalThis.fetch = async (url) => {
      dedupFetchCalls += 1;
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
    };
    const firstPass = await cacheFlightMapPack(flight, null, { breatherMs: 0 });
    const firstPackBucket = globalThis.caches._buckets.get(`flight-tiles-${flight.id}`);
    const firstTileUrl = Array.from(firstPackBucket.keys())[0];
    await runtimeBucket.put(firstTileUrl, new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }));
    await globalThis.caches.delete(`flight-tiles-${flight.id}`);
    dedupFetchCalls = 0;
    const secondPass = await cacheFlightMapPack(flight, null, { breatherMs: 0 });
    assert.equal(secondPass.completed, true);
    assert.equal(dedupFetchCalls, firstPass.totalTiles - 1, 'Tile already in runtime cache must be copied locally');

    // 2f. Offline navigator fails fast before starting tile download
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
      await assert.rejects(() => cacheFlightMapPack(flight, null, { breatherMs: 0 }), /offline/i);
    } finally {
      if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
      else delete globalThis.navigator;
    }

    // 3. QuotaExceededError aborts early & sets quotaExceeded: true, completed: false
    globalThis.caches = createFakeCaches({ quotaAfter: 3 });
    globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    const quotaMeta = await cacheFlightMapPack(flight, null, { breatherMs: 0 });
    assert.equal(quotaMeta.quotaExceeded, true);
    assert.equal(quotaMeta.completed, false);

    // 4. Prune expired packs & clear all caches
    globalThis.caches = createFakeCaches();
    await globalThis.caches.open('flight-tiles-old');
    await globalThis.caches.open('flight-tiles-fresh');
    await globalThis.caches.open('skyline-tiles-runtime-v3');
    await globalThis.caches.open('skyline-shell-v28');

    const pruned = await pruneExpiredFlightCaches(
      {
        old: { expiresAt: '2026-12-20T00:00:00Z' },
        fresh: { expiresAt: '2026-12-30T00:00:00Z' },
      },
      Date.parse('2026-12-24T00:00:00Z')
    );
    assert.equal(pruned.removedCount, 1);
    assert.equal(Boolean(pruned.updatedPacks.old), false);
    assert.equal(Boolean(pruned.updatedPacks.fresh), true);
    assert.equal((await globalThis.caches.keys()).includes('flight-tiles-old'), false);

    const clearedCount = await clearAllFlightCaches();
    assert.equal(clearedCount, 2); // flight-tiles-fresh + skyline-tiles-runtime-v3
    assert.deepEqual(await globalThis.caches.keys(), ['skyline-shell-v28']);

    // Delete individual pack
    await globalThis.caches.open('flight-tiles-x');
    assert.equal(await deleteFlightMapPack('x'), true);
  } finally {
    globalThis.caches = prevCaches;
    globalThis.fetch = prevFetch;
  }
});

test('gpsTracker: converts meters/m/s to feet/knots, clamps negative speed/heading, and handles missing API', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    let watchCb = null;
    let clearedId = null;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        geolocation: {
          getCurrentPosition(ok) {
            ok({ coords: { latitude: 37.62, longitude: -122.38, accuracy: 12 } });
          },
          watchPosition(ok) {
            watchCb = ok;
            return 42;
          },
          clearWatch(id) {
            clearedId = id;
          },
        },
      },
    });

    const once = await getCurrentLocationOnce();
    assert.equal(once.lat, 37.62);
    assert.equal(once.accuracyM, 12);

    const watcher = new GpsWatcher();
    const fixes = [];
    assert.equal(watcher.start((f) => fixes.push(f)), true);
    assert.equal(watcher.active, true);

    watchCb({
      coords: { latitude: 40.1, longitude: -100.2, altitude: 10000, speed: 250, heading: 92, accuracy: 15 },
      timestamp: Date.parse('2026-12-24T18:00:00Z'),
    });
    assert.equal(fixes[0].altFt, 32808);
    assert.equal(fixes[0].groundSpeedKt, 486);
    assert.equal(fixes[0].headingDeg, 92);

    // Negative speed/heading (iOS unknown) become null
    watchCb({
      coords: { latitude: 40.2, longitude: -100.0, altitude: null, speed: -1, heading: -1, accuracy: 20 },
      timestamp: Date.parse('2026-12-24T18:01:00Z'),
    });
    assert.equal(fixes[1].altFt, null);
    assert.equal(fixes[1].groundSpeedKt, null);
    assert.equal(fixes[1].headingDeg, null);

    watcher.stop();
    assert.equal(clearedId, 42);
    assert.equal(watcher.active, false);

    // Error callback & missing geolocation API paths
    let watchErrCb = null;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        geolocation: {
          getCurrentPosition(_ok, err) {
            err({ message: 'User denied geolocation' });
          },
          watchPosition(_ok, err) {
            watchErrCb = err;
            return 99;
          },
          clearWatch() {},
        },
      },
    });
    await assert.rejects(() => getCurrentLocationOnce(), /User denied geolocation/);
    let watchErr = null;
    watcher.start(() => {}, (e) => {
      watchErr = e;
    });
    watchErrCb({ message: 'Signal lost' });
    assert.match(watchErr?.message || '', /Signal lost/);
    watcher.stop();

    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    await assert.rejects(() => getCurrentLocationOnce(), /not supported/i);
    let missingErr = null;
    assert.equal(watcher.start(() => {}, (e) => { missingErr = e; }), false);
    assert.match(missingErr?.message || '', /unavailable/i);
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }
});

test('googleCalendarClient: validates clientId, fetches readonly events, and reports API errors cleanly', async () => {
  await assert.rejects(() => syncFlightsFromGoogleCalendar(''), /Google OAuth Client ID/);

  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  try {
    globalThis.window = {
      google: {
        accounts: {
          oauth2: {
            initTokenClient({ callback }) {
              return {
                requestAccessToken() {
                  callback({ access_token: 'tok-123' });
                },
              };
            },
          },
        },
      },
    };
    globalThis.fetch = async (url, init) => {
      assert.ok(url.includes('/calendar/v3/calendars/primary/events'));
      assert.equal(init.headers.Authorization, 'Bearer tok-123');
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'e1',
              summary: 'Flight UA1947 SFO -> EWR',
              start: { dateTime: '2026-12-24T16:00:00Z' },
              end: { dateTime: '2026-12-24T21:15:00Z' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const flights = await syncFlightsFromGoogleCalendar('client-id-123');
    assert.equal(flights.length, 1);
    assert.equal(flights[0].flightCode, 'UA1947');

    // API error path
    globalThis.fetch = async () => new Response('Quota exceeded', { status: 403 });
    await assert.rejects(() => syncFlightsFromGoogleCalendar('client-id-123'), /Google Calendar API error \(403\)/);
  } finally {
    globalThis.window = prevWindow;
    globalThis.fetch = prevFetch;
  }
});

test('sduiRenderer: renders scheduled dep/arr times from schedule.departureTime & route.departureIso and escapes XSS', () => {
  const sfo = findAirportByCode('SFO');
  const hnd = findAirportByCode('HND');
  const flight = {
    id: 'flt_JL1_2026-12-24',
    flightCode: 'JL1',
    icaoCode: 'JAL1',
    airlineName: 'Japan Airlines',
    isUnited: false,
    date: '2026-12-24',
    origin: sfo,
    destination: hnd,
    departureIso: '2026-12-24T20:40:00Z',
    arrivalIso: '2026-12-25T08:15:00Z',
    schedule: {
      provider: 'airlabs',
      status: 'en-route',
      departureTime: '2026-12-24T20:40:00Z', // Exact AirLabs field name! (Round 1 P0 regression)
      arrivalTime: '2026-12-25T08:15:00Z',
      depTerminal: 'I',
      depGate: 'A4',
      arrTerminal: '3',
      arrGate: '112',
    },
  };

  const vmModel = buildFlightDetailViewModel(
    flight,
    { localTimeZone: 'America/Los_Angeles' },
    Date.parse('2026-12-24T22:07:00Z')
  );

  const listeners = new Map();
  const container = {
    innerHTML: '',
    classList: {
      hidden: false,
      add() {
        this.hidden = true;
      },
      remove() {
        this.hidden = false;
      },
    },
    querySelector(sel) {
      return {
        addEventListener(evt, fn) {
          listeners.set(`${sel}:${evt}`, fn);
        },
      };
    },
  };

  let gpsClicked = false;
  let tempUnitClicked = false;
  renderFlightDetailCard(vmModel, container, {
    onToggleGps: () => {
      gpsClicked = true;
    },
    onToggleTempUnit: () => {
      tempUnitClicked = true;
    },
  });

  // 20:40Z in SFO PST (-8) = 12:40; 08:15Z in HND JST (+9) = 17:15
  assert.ok(container.innerHTML.includes('>12:40<'), 'Expected SFO departure time 12:40 in R2 ledger');
  assert.ok(container.innerHTML.includes('>17:15<'), 'Expected HND arrival time 17:15 in R2 ledger');
  assert.ok(container.innerHTML.includes('T3 · Gate 112'));
  assert.ok(container.innerHTML.includes('data-testid="t1a-dual-clock"'));
  assert.ok(container.innerHTML.includes('data-testid="d2-pilot-chronograph"'));
  assert.ok(container.innerHTML.includes('data-testid="d2c-arrival-timetable"'));
  assert.ok(container.innerHTML.includes('Keikyu / Monorail'));

  listeners.get('#btn-gps-toggle:click')?.();
  assert.equal(gpsClicked, true);
  listeners.get('#btn-d2c-temp-unit:click')?.();
  assert.equal(tempUnitClicked, true);

  // Separate route.departureIso fallback (schedule: null) AND strict XSS escaping test!
  const fallbackXssVm = buildFlightDetailViewModel(
    {
      id: 'flt_XSS',
      flightCode: 'UA<script>1</script>',
      airlineName: `Evil"'><img src=x onerror=alert(1)>`,
      date: '2026-12-24',
      origin: { ...sfo, city: '<b>San Francisco</b>' },
      destination: { ...hnd, city: 'Tokyo<svg/onload=1>' },
      departureIso: '2026-12-24T17:30:00Z', // 09:30 PST
      arrivalIso: '2026-12-25T05:00:00Z',   // 14:00 JST
      schedule: null,
    },
    { localTimeZone: 'America/Los_Angeles' },
    Date.parse('2026-12-24T22:07:00Z')
  );
  renderFlightDetailCard(fallbackXssVm, container, {});
  assert.ok(container.innerHTML.includes('>09:30<'), 'route.departureIso fallback must render 09:30 without schedule');
  assert.ok(container.innerHTML.includes('>14:00<'), 'route.arrivalIso fallback must render 14:00 without schedule');
  assert.equal(container.innerHTML.includes('<script>'), false);
  assert.equal(container.innerHTML.includes('<img src=x'), false);
  assert.equal(container.innerHTML.includes('<b>San Francisco</b>'), false);
  assert.equal(container.innerHTML.includes('<svg/onload=1>'), false);
  assert.ok(container.innerHTML.includes('&lt;script&gt;'));

  // Loading indicators: initial airport radar skeleton, refresh badge, and route lookup spinner
  const loadingAirportVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: null,
    airportLoading: true,
    radarPollInFlight: true,
    settings: { commercialOnly: true },
  });
  assert.equal(loadingAirportVm.isInitialLoading, true);
  assert.equal(loadingAirportVm.isRefreshing, true);

  const airportEls = {
    airportTitle: { textContent: '' },
    airportSubtitle: { textContent: '' },
    activityChips: { innerHTML: '', querySelectorAll: () => [] },
    runwayBar: { innerHTML: '', querySelectorAll: () => [] },
    activityMeta: { innerHTML: '' },
    activityList: { innerHTML: '' },
  };
  renderAirportView(loadingAirportVm, airportEls, {
    onFilterChange: () => {},
    onRunwayChange: () => {},
    onTrackCallsign: () => {},
  });
  assert.ok(airportEls.activityList.innerHTML.includes('data-testid="airport-loading-indicator"'));
  assert.ok(airportEls.activityList.innerHTML.includes('SCANNING KSFO · 25 NM'));
  assert.ok(airportEls.activityList.innerHTML.includes('l2-scope-svg'));
  assert.ok(airportEls.activityMeta.innerHTML.includes('Scanning 25 NM'));

  const refreshingAirportVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: { takingOff: [], taxiing: [], approaching: [], ground: [], counts: { ground: 0 } },
    airportUpdatedAt: '2026-12-24T22:07:00Z',
    airportLoading: false,
    radarPollInFlight: true,
    settings: { commercialOnly: true },
  });
  assert.equal(refreshingAirportVm.isInitialLoading, false);
  assert.equal(refreshingAirportVm.isRefreshing, true);
  renderAirportView(refreshingAirportVm, airportEls, {
    onFilterChange: () => {},
    onRunwayChange: () => {},
    onTrackCallsign: () => {},
  });
  assert.ok(airportEls.activityMeta.innerHTML.includes('data-testid="radar-refresh-indicator"'));
  assert.ok(airportEls.activityMeta.innerHTML.includes('l2-scope-svg-sm'));

  // Empty-state accuracy: upstream unavailable shows honest retry state (never blames Commercial-only)
  const unavailVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: { takingOff: [], taxiing: [], approaching: [], ground: [], counts: { total: 0, ground: 0 } },
    airportProvider: 'unavailable',
    radarUpstreamUnavailable: true,
    airportLoading: false,
    settings: { commercialOnly: true },
  });
  assert.equal(unavailVm.emptyState.kind, 'unavailable');
  assert.equal(unavailVm.emptyState.action.type, 'retry');
  assert.equal(unavailVm.emptyState.secondaryAction, null);
  assert.equal(unavailVm.emptyMessage.toLowerCase().includes('commercial'), false);

  // Option 3 hybrid escape hatch: unavailable WITH personal AirLabs key offers 'Use AirLabs (30s)' button
  const unavailWithKeyVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: { takingOff: [], taxiing: [], approaching: [], ground: [], counts: { total: 0, ground: 0 } },
    airportProvider: 'unavailable',
    radarUpstreamUnavailable: true,
    airportLoading: false,
    settings: { commercialOnly: true, airlabsKey: 'PERSONAL_KEY' },
  });
  assert.equal(unavailWithKeyVm.emptyState.secondaryAction?.type, 'use_airlabs');

  let retried = false;
  let switchedToAirlabs = false;
  let emptyBtnCb = null;
  let secondaryBtnCb = null;
  const interactiveAirportEls = {
    ...airportEls,
    activityList: {
      innerHTML: '',
      querySelector(sel) {
        if (sel === '[data-testid="empty-state-action"]') {
          return { addEventListener: (_evt, fn) => { emptyBtnCb = fn; } };
        }
        if (sel === '[data-testid="empty-state-secondary-action"]') {
          return { addEventListener: (_evt, fn) => { secondaryBtnCb = fn; } };
        }
        return null;
      },
    },
  };
  renderAirportView(unavailWithKeyVm, interactiveAirportEls, {
    onFilterChange: () => {},
    onRunwayChange: () => {},
    onTrackCallsign: () => {},
    onRetryRadar: () => { retried = true; },
    onUseAirlabsRadar: () => { switchedToAirlabs = true; },
  });
  assert.ok(interactiveAirportEls.activityList.innerHTML.includes('Live ADS-B feed temporarily busy'));
  assert.ok(interactiveAirportEls.activityList.innerHTML.includes('Use AirLabs (30s)'));
  emptyBtnCb?.();
  secondaryBtnCb?.();
  assert.equal(retried, true);
  assert.equal(switchedToAirlabs, true);

  // Active AirLabs session does NOT render the removed 'AirLabs · Use Free' chip in activityMeta
  const airlabsActiveVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: { takingOff: [], taxiing: [], approaching: [], ground: [], counts: { total: 0, ground: 0 } },
    airportProvider: 'airlabs',
    radarSource: 'airlabs',
    airportLoading: false,
    settings: { commercialOnly: true, airlabsKey: 'PERSONAL_KEY' },
  });
  assert.equal(airlabsActiveVm.usingAirlabsRadar, true);
  renderAirportView(airlabsActiveVm, interactiveAirportEls, {
    onFilterChange: () => {},
    onRunwayChange: () => {},
    onTrackCallsign: () => {},
  });
  assert.equal(interactiveAirportEls.activityMeta.innerHTML.includes('btn-back-to-free-adsb'), false);

  // Empty DEP while ARR has active commercial arrivals suggests switching to ARR
  const arrOnlyVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: {
      takingOff: [],
      taxiing: [],
      ground: [],
      approaching: [
        { hex: 'a1', callsign: 'UAL100', iataCode: 'UA100', isCommercial: true, phase: 'approaching', distanceNm: 4.2, lat: 37.6, lon: -122.3 },
      ],
      counts: { takingOff: 0, taxiing: 0, approaching: 1, ground: 0, total: 1 },
    },
    airportProvider: 'adsb.lol',
    airportLoading: false,
    settings: { commercialOnly: true },
  });
  assert.equal(arrOnlyVm.emptyState.kind, 'empty_with_alt');
  assert.equal(arrOnlyVm.emptyState.action.filter, 'queue_arr');
  assert.match(arrOnlyVm.emptyMessage, /1 arrival active/i);

  // Empty DEP when private/GA aircraft are genuinely hidden offers Show private/GA
  const hiddenGaVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: {
      takingOff: [],
      taxiing: [
        { hex: 'g1', callsign: 'N172SP', isCommercial: false, phase: 'taxiing', groundSpeedKt: 10, distanceNm: 0.4, lat: 37.62, lon: -122.38 },
      ],
      approaching: [],
      ground: [],
      counts: { takingOff: 0, taxiing: 1, approaching: 0, ground: 0, total: 1 },
    },
    airportProvider: 'adsb.lol',
    airportLoading: false,
    settings: { commercialOnly: true },
  });
  assert.equal(hiddenGaVm.emptyState.kind, 'filtered_commercial');
  assert.equal(hiddenGaVm.emptyState.action.type, 'show_all');
  assert.match(hiddenGaVm.emptyMessage, /1 private\/GA hidden/i);

  const loadingRouteVm = buildFlightDetailViewModel(
    flight,
    { localTimeZone: 'America/Los_Angeles', routeLookupInFlight: true, routeLookupFlightId: flight.id },
    Date.parse('2026-12-24T22:07:00Z')
  );
  assert.equal(loadingRouteVm.isLoadingRoute, true);
  renderFlightDetailCard(loadingRouteVm, container, {});
  assert.ok(container.innerHTML.includes('data-testid="route-loading-indicator"'));
  assert.ok(container.innerHTML.includes('RESOLVING FLIGHT PLAN'));
  assert.ok(container.innerHTML.includes('l2-scope-svg-sm'));

  // R1 Simplified Route rendering when destination is unknown (zero TBD + regional badge + Settings CTA)
  const r1NoDestVm = buildFlightDetailViewModel(
    {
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
        aircraftType: 'E75L',
        registration: 'N142SY',
        phase: 'taking_off',
        onGround: false,
        updatedAt: '2026-12-25T20:25:00Z',
      },
    },
    { settings: { airlabsKey: '' }, runtimeConfig: { hasServerScheduleKeys: false } },
    Date.parse('2026-12-25T20:25:10Z')
  );
  let openedSettings = false;
  renderFlightDetailCard(r1NoDestVm, container, {
    onOpenSettings: () => {
      openedSettings = true;
    },
  });
  assert.ok(container.innerHTML.includes('data-testid="r1-simplified-route"'));
  assert.ok(container.innerHTML.includes('data-testid="route-regional-badge"'));
  assert.ok(container.innerHTML.includes('from SFO'));
  assert.equal(container.innerHTML.includes('→ TBD'), false, 'R1 simplified view must not render → TBD');
  assert.equal(container.innerHTML.includes('data-testid="d2c-arrival-timetable"'), false);
  listeners.get('#btn-r1-open-settings:click')?.();
  assert.equal(openedSettings, true);
});

test('SheetCurtainController: programmatic expand lock & async wheel timer cancellation', async () => {
  const scrollListeners = [];
  let scrolledToOpts = null;
  const fakeSheetScroll = {
    scrollTop: 220,
    scrollTo(opts) {
      scrolledToOpts = opts;
    },
    addEventListener(evt, fn) {
      if (evt === 'scroll') scrollListeners.push(fn);
    },
  };
  const fakeCurtain = { style: {}, dataset: {}, addEventListener() {} };
  const ctrl = new SheetCurtainController({
    stageEl: { getBoundingClientRect: () => ({ height: 700 }) },
    sheetCurtainEl: fakeCurtain,
    sheetScrollEl: fakeSheetScroll,
  });
  ctrl.recomputeGeometry();
  ctrl._bindEvents();

  ctrl.collapse(false);
  assert.equal(ctrl.getState(), 'min');

  // Set a fake pending wheel snap timer and verify toDefault() cancels it cleanly
  let timerFired = false;
  ctrl.wheelSnapTimer = setTimeout(() => {
    timerFired = true;
  }, 5);
  ctrl.toDefault(true);
  assert.equal(ctrl.wheelSnapTimer, null);
  assert.equal(ctrl.getState(), 'default');
  assert.deepEqual(scrolledToOpts, { top: 0, behavior: 'smooth' });

  fakeSheetScroll.scrollTop = 180;
  scrollListeners.forEach((fn) => fn());
  assert.equal(ctrl.getState(), 'default');

  fakeSheetScroll.scrollTop = 0;
  scrollListeners.forEach((fn) => fn());
  assert.equal(ctrl.programmaticExpandUntil, 0);

  ctrl.toFullMap(true);
  assert.equal(ctrl.getState(), 'max');
  ctrl.toggle(true);
  assert.equal(ctrl.getState(), 'default');
  // Await past the 5ms timer window to prove clearTimeout truly prevented firing
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(timerFired, false);
});

test('Service Worker (public/sw.js): behavioral install, activate, offline API 503, offline tile PNG, and logo fallback', async () => {
  const swCode = await fs.readFile(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
  const fakeCaches = createFakeCaches();
  const listeners = new Map();
  let skipWaitingCalled = false;
  let claimCalled = false;

  // Pre-seed an obsolete shell cache + an active flight tile cache that activate MUST preserve!
  await fakeCaches.open('skyline-shell-v1');
  await fakeCaches.open('flight-tiles-flt_UA1947');

  const sandbox = {
    URL,
    Response,
    Request,
    Uint8Array,
    caches: fakeCaches,
    fetch: async () => {
      throw new Error('Network offline');
    },
    self: {
      location: { origin: 'https://skyline.example' },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      skipWaiting() {
        skipWaitingCalled = true;
      },
      clients: {
        claim() {
          claimCalled = true;
        },
      },
    },
  };
  vm.runInNewContext(swCode, sandbox, { filename: 'public/sw.js' });

  // 1. install caches SHELL_ASSETS and calls skipWaiting
  let installPromise;
  listeners.get('install')({
    waitUntil(p) {
      installPromise = p;
    },
  });
  await installPromise;
  assert.equal(skipWaitingCalled, true);
  assert.ok((await fakeCaches.keys()).some((k) => k.startsWith('skyline-shell-v')));

  // 2. activate deletes old skyline-shell-v1 while PRESERVING flight-tiles-*
  let activatePromise;
  listeners.get('activate')({
    waitUntil(p) {
      activatePromise = p;
    },
  });
  await activatePromise;
  assert.equal(claimCalled, true);
  const keysAfterActivate = await fakeCaches.keys();
  assert.equal(keysAfterActivate.includes('skyline-shell-v1'), false);
  assert.equal(keysAfterActivate.includes('flight-tiles-flt_UA1947'), true);

  async function dispatchFetch(url) {
    let responsePromise = null;
    listeners.get('fetch')({
      request: new Request(url, { method: 'GET' }),
      respondWith(p) {
        responsePromise = p;
      },
    });
    return responsePromise;
  }

  // 3. Offline /api/* returns structured 503 JSON
  const apiRes = await dispatchFetch('https://skyline.example/api/airport-activity?iata=SFO');
  assert.equal(apiRes.status, 503);
  const apiJson = await apiRes.json();
  assert.equal(apiJson.offline, true);

  // 4. Offline uncached Esri tile returns valid 1x1 transparent PNG tagged X-Skyline-Offline-Tile: 1
  const tileRes = await dispatchFetch(
    'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/5/10/12'
  );
  assert.equal(tileRes.status, 200);
  assert.equal(tileRes.headers.get('content-type'), 'image/png');
  assert.equal(tileRes.headers.get('x-skyline-offline-tile'), '1');
  const tileBytes = new Uint8Array(await tileRes.arrayBuffer());
  assert.equal(tileBytes[0], 0x89);
  assert.equal(tileBytes[1], 0x50);

  // 5. Offline uncached airline logo returns safe 404 (no unhandled rejection)
  const logoRes = await dispatchFetch('https://skyline.example/icons/airlines/ZZ.png');
  assert.equal(logoRes.status, 404);

  // 6. Offline uncached same-origin page returns safe 503 (no unhandled rejection)
  const missingShellRes = await dispatchFetch('https://skyline.example/not-cached.html');
  assert.equal(missingShellRes.status, 503);

  // 7. Cached flight tile pack serves cache-hit directly even while offline
  const flightCache = await fakeCaches.open('flight-tiles-flt_UA1947');
  const cachedTileUrl =
    'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/10/163/396';
  await flightCache.put(cachedTileUrl, new Response('PRE_CACHED_TILE', { status: 200 }));
  const hitTileRes = await dispatchFetch(cachedTileUrl);
  assert.equal(await hitTileRes.text(), 'PRE_CACHED_TILE');

  // 8. Non-GET request is ignored by fetch handler (never calls respondWith)
  let postResponded = false;
  listeners.get('fetch')({
    request: new Request('https://skyline.example/api/health', { method: 'POST' }),
    respondWith() {
      postResponded = true;
    },
  });
  assert.equal(postResponded, false);

  // 9. Online tile fetch stores response in runtime tile cache
  sandbox.fetch = async () => new Response('LIVE_TILE', { status: 200, headers: { 'Content-Type': 'image/png' } });
  const freshTileUrl =
    'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/6/10/24';
  const liveTileRes = await dispatchFetch(freshTileUrl);
  assert.equal(await liveTileRes.text(), 'LIVE_TILE');
  const runtimeCache = await fakeCaches.open('skyline-tiles-runtime-v3');
  assert.ok(await runtimeCache.match(new Request(freshTileUrl)));
});

test('QA-006 client wiring & version sync: Route tab refreshes temporary preview flights without preview=1 and keeps build version synced', async () => {
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  const appVersionSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'data', 'appVersion.js'), 'utf8');
  const swSrc = await fs.readFile(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
  const indexSrc = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');

  // Ensure main.js uses unified ensureFreshRoute (no !activeFlight.isTemporaryPreview gate)
  assert.equal(mainSrc.includes('!activeFlight.isTemporaryPreview'), false);
  assert.equal(mainSrc.includes('ensureFreshSavedRoute'), false);
  assert.match(mainSrc, /if \(state\.activeTab === 'flights' && activeFlight\) \{\s*ensureFreshRoute\(activeFlight\);/);
  assert.match(mainSrc, /const refreshContext = buildRouteRefreshContext\(flight\);/);
  assert.match(mainSrc, /lookupFlight\(flight\.flightCode, flight\.date, state\.settings, refreshContext\)/);
  assert.match(mainSrc, /state\.previewRequestSeq !== reqSeq/);
  assert.match(mainSrc, /mergeRefreshedRouteFlight\(state\.previewFlight, res\.flight\)/);
  assert.match(mainSrc, /routeAdsbClearedAtByFlightId/);

  // Ensure main.js uses shared formatRouteHeaderLabel for mapModeLabel (no raw "TBD → TBD" badge)
  assert.match(mainSrc, /els\.mapModeLabel\.textContent = `\$\{activeFlight\.flightCode\} · \$\{formatRouteHeaderLabel\(flightVm\)\}`;/);
  assert.equal(mainSrc.includes('${flightVm.route.originIata} → ${flightVm.route.destIata}'), false);

  // Ensure appVersion.js, sw.js SHELL_CACHE, and index.html stay in sync
  const buildMatch = appVersionSrc.match(/APP_SHELL_BUILD\s*=\s*'(v\d+)'/);
  const verMatch = appVersionSrc.match(/APP_VERSION\s*=\s*'([^']+)'/);
  assert.ok(buildMatch && verMatch);
  assert.ok(swSrc.includes(`const SHELL_CACHE = 'skyline-shell-${buildMatch[1]}';`));
  assert.ok(indexSrc.includes(`v${verMatch[1]} (${buildMatch[1]})`));
});

test('QA-007 renderer regression: taxiing WN3296 with rejected stale route renders from SFO without TBD or Airborne copy', () => {
  const sfo = findAirportByCode('SFO');
  const nowMs = Date.parse('2026-12-25T22:00:00Z');
  const wn3296Vm = buildFlightDetailViewModel(
    {
      id: 'preview_WN3296_2026-12-25',
      flightCode: 'WN3296',
      icaoCode: 'SWA3296',
      airlineName: 'Southwest Airlines',
      date: '2026-12-25',
      origin: sfo,
      destination: null,
      routeStatus: 'stale_rejected',
      routeNote: 'Ignored stale free route (BWI → PVD) near SFO.',
      rejectedRoute: 'BWI → PVD',
      isTemporaryPreview: true,
      liveAdsb: {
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
  const container = {
    innerHTML: '',
    classList: { add() {}, remove() {} },
    querySelector() { return null; },
  };
  renderFlightDetailCard(wn3296Vm, container, {});
  assert.ok(container.innerHTML.includes('from SFO'));
  assert.ok(container.innerHTML.includes('San Francisco'));
  assert.ok(container.innerHTML.includes('DEPARTING'));
  assert.ok(container.innerHTML.includes('Taxiing'));
  assert.ok(container.innerHTML.includes('HDG 208° SW'));
  assert.ok(container.innerHTML.includes('Ignored stale inbound route (BWI → PVD).'));
  assert.equal(container.innerHTML.includes('TBD → TBD'), false);
  assert.equal(container.innerHTML.includes('→ TBD'), false);
  assert.equal(container.innerHTML.includes('Airborne radar track'), false);
});

test('QA-008 client wiring & renderer: Parked tab clears/ignores runway filter pill and syncs map radar to effectiveRunway', async () => {
  const sfo = findAirportByCode('SFO');
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');

  // Verify main.js clears selectedRunway when switching to ground, guards onRunwayChange on ground,
  // and derives map badge + map radar runway filter from airportVm.runwaySummary.selectedRunway
  assert.match(
    mainSrc,
    /onFilterChange:\s*\(filter\)\s*=>\s*\{\s*state\.activityFilter = filter;\s*if \(filter === 'ground'\)\s*\{\s*state\.selectedRunway = 'ALL';\s*\}\s*renderAll\(\);\s*\}/
  );
  assert.match(
    mainSrc,
    /onRunwayChange:\s*\(rwy\)\s*=>\s*\{\s*state\.selectedRunway = state\.activityFilter === 'ground' \? 'ALL' : rwy \|\| 'ALL';/
  );
  assert.match(
    mainSrc,
    /const effectiveRunway = airportVm\.runwaySummary\?\.selectedRunway \|\| 'ALL';/
  );
  assert.match(
    mainSrc,
    /const rwyTag = effectiveRunway !== 'ALL' \? ` · RWY \$\{effectiveRunway\}` : '';/
  );
  assert.match(mainSrc, /selectedRunway:\s*effectiveRunway,/);

  // Verify renderAirportView highlights All RWY (not 28L) and renders parked strips (not empty state)
  const parkedVm = buildAirportViewModel({
    primaryAirport: sfo,
    airportActivity: {
      airport: sfo,
      takingOff: [
        { hex: 'd1', callsign: 'DAL405', iataCode: 'DL405', icaoCode: 'DAL405', isCommercial: true, phase: 'taking_off', altFt: 1200, groundSpeedKt: 175, verticalRateFpm: 2200, headingDeg: 15, distanceNm: 1.1, lat: 37.638, lon: -122.361 },
      ],
      taxiing: [],
      approaching: [
        { hex: 'a1', callsign: 'JAL1', iataCode: 'JL1', icaoCode: 'JAL1', isCommercial: true, phase: 'approaching', altFt: 2600, groundSpeedKt: 170, verticalRateFpm: -800, headingDeg: 284, distanceNm: 6.5, lat: 37.565, lon: -122.230 },
      ],
      overflight: [],
      ground: [
        { hex: 'p1', callsign: 'UAL2818', iataCode: 'UA2818', icaoCode: 'UAL2818', isCommercial: true, phase: 'ground', onGround: true, altFt: 0, groundSpeedKt: 0, distanceNm: 0.2, lat: 37.616, lon: -122.386 },
      ],
      counts: { takingOff: 1, taxiing: 0, approaching: 1, ground: 1, overflight: 0, active: 2, total: 3 },
    },
    activityFilter: 'ground',
    selectedRunway: '28L',
    settings: { commercialOnly: true },
  });

  const appendedBays = [];
  const createFakeEl = () => {
    const children = [];
    return {
      className: '',
      dataset: {},
      innerHTML: '',
      children,
      appendChild(child) {
        children.push(child);
      },
      addEventListener() {},
      remove() {},
      querySelectorAll() {
        return [];
      },
      getBoundingClientRect() {
        return { top: 0, left: 0, width: 320, height: 56 };
      },
    };
  };
  const airportEls = {
    airportTitle: { textContent: '' },
    airportSubtitle: { textContent: '' },
    activityChips: { innerHTML: '', querySelectorAll: () => [] },
    runwayBar: { innerHTML: '', querySelectorAll: () => [] },
    activityMeta: { innerHTML: '' },
    activityList: {
      innerHTML: '',
      dataset: {},
      appendChild(el) {
        appendedBays.push(el);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    },
  };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = { createElement: () => createFakeEl() };
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    renderAirportView(parkedVm, airportEls, {
      onFilterChange: () => {},
      onRunwayChange: () => {},
      onTrackCallsign: () => {},
    });
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
  assert.match(airportEls.runwayBar.innerHTML, /class="rwy-pill active" data-rwy="ALL"/);
  assert.equal(airportEls.runwayBar.innerHTML.includes('class="rwy-pill active" data-rwy="28L"'), false);
  assert.equal(airportEls.activityList.innerHTML.includes('airport-empty-state'), false);
  assert.equal(appendedBays.length, 1);
  assert.equal(appendedBays[0].dataset.bayKey, 'ALL:ground');
  assert.equal(appendedBays[0].children.length, 1);
  assert.ok(appendedBays[0].children[0].innerHTML.includes('UA2818'));
});

test('QA-010 client wiring: commercialOnly persists across reload and Quick Watch/map popup agree on taxi-in and hold short', async () => {
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  const mapSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'client', 'mapController.js'), 'utf8');

  // 1. main.js must not overwrite persisted.settings.commercialOnly with hardcoded true
  const stateBlockMatch = mainSrc.match(/const state = \{[\s\S]*?activeTab:/);
  assert.ok(stateBlockMatch, 'Expected state initialization block in main.js');
  assert.equal(
    /commercialOnly\s*:\s*true/.test(stateBlockMatch[0]),
    false,
    'main.js must not hardcode commercialOnly: true over persisted.settings'
  );
  assert.match(stateBlockMatch[0], /settings:\s*\{\s*\.\.\.persisted\.settings,?\s*\}/);

  // 2. Quick Watch banner uses resolveSurfaceStatus & context-aware getPhaseBadgeMeta
  assert.match(mainSrc, /const surface = resolveSurfaceStatus\(watchedAc\);/);
  assert.match(mainSrc, /const badge = getPhaseBadgeMeta\(watchedAc\.phase, watchedAc\);/);
  assert.match(mainSrc, /surface\.isArrivingTaxi\s*\?\s*`\$\{rwyMeta\}Taxiing In · \$\{watchedAc\.groundSpeedKt \?\? 0\} kt`/);

  // 3. mapController keeps solo popup, marker color, and cluster popup aligned via resolveSurfaceStatus
  assert.match(mapSrc, /getPhaseBadgeMeta\(ac\.phase, ac\)/);
  assert.match(mapSrc, /renderPhaseIconSvg\(ac\.phase, 14, ac\)/);
  assert.match(mapSrc, /surface\.isMovingGround\s*\?\s*'#B57614'/);
  assert.match(mapSrc, /getPhaseBadgeMeta\(a\.phase, a\)/);
  assert.match(mapSrc, /aSurface\.isMovingGround\s*\?\s*`\$\{escapeHtml\(a\.groundSpeedKt \?\? '\?'\)\} kt`/);
});

test('QA-011 client wiring: Quick Watch banner, cluster popup, and route popups clamp negative altitudes via clampAltitudeFt', async () => {
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  const mapSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'client', 'mapController.js'), 'utf8');

  assert.match(mainSrc, /const watchedAltFt = clampAltitudeFt\(watchedAc\.altFt\);/);
  assert.match(mainSrc, /watchedAltFt\?\.toLocaleString\(\) \?\? '\?'/);

  assert.match(mapSrc, /const clampedAltFt = clampAltitudeFt\(ac\.altFt\);/);
  assert.match(mapSrc, /const aAltFt = clampAltitudeFt\(a\.altFt\);/);
  assert.match(mapSrc, /aAltFt \?\? '\?'/);
  assert.equal((mapSrc.match(/const posAltFt = clampAltitudeFt\(position\.altFt\);/g) || []).length, 2);
});

test('QA-012 client wiring: manual add-flight confirmation toast matches Cache Map button label', async () => {
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  const rendererSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'client', 'sduiRenderer.js'), 'utf8');

  assert.equal(mainSrc.includes('Cache Map for Flight'), false);
  assert.match(mainSrc, /Tap "Cache Map" before boarding\./);
  assert.match(rendererSrc, /\$\{isCached \? 'Refresh Cache' : 'Cache Map'\}/);
});

test('QA-014 client wiring: lookupFlight sends holdingShort=1 and main.js guards knownArrivalMap via shouldRecordArrivingFromLookup', async () => {
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  const requestedUrls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    await lookupFlight('UA2837', '2026-12-26', {}, {
      airportIata: 'SFO',
      phase: 'taxiing',
      holdingShort: true,
      preview: true,
    });
    await lookupFlight('UA2400', '2026-12-26', {}, {
      airportIata: 'SFO',
      phase: 'taxiing',
      preview: true,
    });
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.match(requestedUrls[0], /holdingShort=1/);
  assert.equal(requestedUrls[1].includes('holdingShort='), false);

  assert.match(mainSrc, /isDepartureLineupOrRoll\(stampedLiveAircraft, primaryIata\)/);
  assert.match(mainSrc, /\.\.\.\(isHoldingShortLineup \? \{ holdingShort: true \} : \{\}\)/);
  assert.match(mainSrc, /shouldRecordArrivingFromLookup\(res\.flight, primaryIata, \{ isDepartureLineup \}\)/);
});

test('QA-017 regression: switchTab("flights") preserves saved routeViewMode and United demo/telemetry never hijacks non-United trips to stale Airport previews', async () => {
  const sfo = findAirportByCode('SFO');
  const hnd = findAirportByCode('HND');
  const atl = findAirportByCode('ATL');
  const ewr = findAirportByCode('EWR');
  const nowMs = Date.parse('2026-12-26T19:50:00Z');
  const today = '2026-12-26';

  const jl1 = {
    id: 'flt_JL1_2026-12-26',
    flightCode: 'JL1',
    airlineName: 'Japan Airlines',
    isUnited: false,
    date: today,
    origin: sfo,
    destination: hnd,
  };
  const dl400 = {
    id: 'flt_DL400_2026-12-26',
    flightCode: 'DL400',
    airlineName: 'Delta Air Lines',
    isUnited: false,
    date: today,
    origin: sfo,
    destination: atl,
  };
  const f91447Preview = {
    id: 'preview_F91447_2026-12-26',
    isTemporaryPreview: true,
    flightCode: 'F91447',
    airlineName: 'Frontier Airlines',
    isUnited: false,
    date: today,
    origin: atl,
    destination: sfo,
  };

  // 1. Explicit saved mode stays 'saved' even when a stale SFO Airport preview (F91447) exists
  assert.equal(
    resolveRouteTabViewMode({
      trips: [jl1, dl400],
      activeFlightId: jl1.id,
      routeViewMode: 'saved',
      selectedStripCallsign: 'F91447',
      previewFlight: f91447Preview,
    }),
    'saved'
  );
  // Explicit preview mode still opens the selected Airport preview
  assert.equal(
    resolveRouteTabViewMode({
      trips: [jl1, dl400],
      activeFlightId: jl1.id,
      routeViewMode: 'preview',
      selectedStripCallsign: 'F91447',
      previewFlight: f91447Preview,
    }),
    'preview'
  );
  // Preview still wins when there are no saved trips, and saved wins when preview is cleared
  assert.equal(
    resolveRouteTabViewMode({
      trips: [],
      routeViewMode: 'saved',
      selectedStripCallsign: 'F91447',
      previewFlight: f91447Preview,
    }),
    'preview'
  );
  assert.equal(
    resolveRouteTabViewMode({
      trips: [jl1],
      routeViewMode: 'preview',
      selectedStripCallsign: '',
      previewFlight: null,
    }),
    'saved'
  );

  // 2. United demo fix while viewing saved non-United JL1 (with stale F91447 preview) creates UA1947
  const createdTarget = resolveUnitedTelemetryTarget(
    {
      trips: [jl1, dl400],
      activeFlightId: jl1.id,
      routeViewMode: 'saved',
      selectedStripCallsign: 'F91447',
      previewFlight: f91447Preview,
    },
    { flightCode: 'UA1947', originIata: 'SFO', destIata: 'EWR' },
    { today, nowMs }
  );
  assert.equal(createdTarget.created, true);
  assert.equal(createdTarget.trip.id, 'flt_UA1947_2026-12-26');
  assert.equal(createdTarget.trip.flightCode, 'UA1947');
  assert.equal(createdTarget.trip.isUnited, true);

  // 3. Reuses an existing live-window saved UA1947 trip rather than duplicating it
  const ua1947Today = {
    id: 'flt_UA1947_2026-12-26',
    flightCode: 'UA1947',
    airlineName: 'United Airlines',
    isUnited: true,
    date: today,
    origin: sfo,
    destination: ewr,
  };
  const reusedTarget = resolveUnitedTelemetryTarget(
    {
      trips: [jl1, ua1947Today],
      activeFlightId: jl1.id,
      routeViewMode: 'saved',
      selectedStripCallsign: 'F91447',
      previewFlight: f91447Preview,
    },
    { flightCode: 'UA1947' },
    { today, nowMs }
  );
  assert.equal(reusedTarget.created, false);
  assert.equal(reusedTarget.trip, ua1947Today);

  // 4. Does not mutate a far-future saved UA1947 trip with today's demo fix
  const ua1947Future = {
    id: 'flt_UA1947_2027-02-01',
    flightCode: 'UA1947',
    airlineName: 'United Airlines',
    isUnited: true,
    date: '2027-02-01',
    origin: sfo,
    destination: ewr,
  };
  const futureSafeTarget = resolveUnitedTelemetryTarget(
    {
      trips: [jl1, ua1947Future],
      activeFlightId: jl1.id,
      routeViewMode: 'saved',
    },
    { flightCode: 'UA1947' },
    { today, nowMs }
  );
  assert.equal(futureSafeTarget.created, true);
  assert.equal(futureSafeTarget.trip.id, 'flt_UA1947_2026-12-26');

  // 5. Saved United trip selected accepts anonymous Panasonic telemetry; non-United JL1 rejects it
  const ua837 = {
    id: 'flt_UA837_2026-12-26',
    flightCode: 'UA837',
    airlineName: 'United Airlines',
    isUnited: true,
    date: today,
    origin: sfo,
    destination: hnd,
  };
  const anonOnUnited = resolveUnitedTelemetryTarget(
    { trips: [ua837], activeFlightId: ua837.id, routeViewMode: 'saved' },
    { flightCode: null, lat: 39.5, lon: -140.0 },
    { today, nowMs }
  );
  assert.equal(anonOnUnited.created, false);
  assert.equal(anonOnUnited.trip, ua837);

  const anonOnNonUnited = resolveUnitedTelemetryTarget(
    { trips: [jl1], activeFlightId: jl1.id, routeViewMode: 'saved' },
    { flightCode: null, lat: 39.5, lon: -140.0 },
    { today, nowMs }
  );
  assert.equal(anonOnNonUnited, null);

  // 6. United preview active promotes to a saved United trip instead of leaving routeViewMode stale
  const ua500Preview = {
    id: 'preview_UA500_2026-12-26',
    isTemporaryPreview: true,
    flightCode: 'UA500',
    airlineName: 'United Airlines',
    isUnited: true,
    date: today,
    origin: sfo,
    destination: ewr,
  };
  const previewPromo = resolveUnitedTelemetryTarget(
    { trips: [jl1], activeFlightId: jl1.id, routeViewMode: 'preview', previewFlight: ua500Preview },
    { flightCode: 'UA500', originIata: 'SFO', destIata: 'EWR' },
    { today, nowMs }
  );
  assert.equal(previewPromo.created, true);
  assert.equal(previewPromo.trip.id, 'flt_UA500_2026-12-26');
  assert.equal(previewPromo.trip.flightCode, 'UA500');

  // 7. Verify main.js wiring uses both helpers and scopes #btn-demo-united to United flights
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  assert.match(mainSrc, /if \(tabName === 'flights'\) \{\s*state\.routeViewMode = resolveRouteTabViewMode\(state\);\s*\}/);
  assert.match(mainSrc, /const target = resolveUnitedTelemetryTarget\(state, telemetry,/);
  assert.match(mainSrc, /const activeUnited = active\?\.isUnited \? active : null;/);
  assert.match(mainSrc, /const demoCode = activeUnited\?\.flightCode \|\| 'UA1947';/);
  assert.equal(mainSrc.includes("flightNumber: active?.flightCode || 'UA1947'"), false);
});

test('QA-018: fetchDestinationWeather forwards validated fallback lat/lon and main.js supplies dest coords for unmapped spokes', async () => {
  const prevFetch = globalThis.fetch;
  const captured = [];
  globalThis.fetch = async (url) => {
    captured.push(url);
    return new Response(
      JSON.stringify({ ok: true, weather: { iata: 'RTB', current: { tempC: 27 } } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  try {
    await fetchDestinationWeather('rtb', { lat: 16.3168, lon: -86.523 });
    assert.equal(captured[0], '/api/destination-weather?iata=RTB&lat=16.3168&lon=-86.5230');

    // Null or out-of-range fallback coords are omitted (never coerced to 0,0)
    await fetchDestinationWeather('rtb', { lat: null, lon: null });
    assert.equal(captured[1], '/api/destination-weather?iata=RTB');
    await fetchDestinationWeather('rtb', { lat: 120, lon: -86 });
    assert.equal(captured[2], '/api/destination-weather?iata=RTB');
  } finally {
    globalThis.fetch = prevFetch;
  }

  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  assert.match(mainSrc, /async function ensureDestinationWeather\(destIata, destAirport = null\)/);
  assert.match(mainSrc, /ensureDestinationWeather\(activeDestIata, activeFlight\?\.destination\)/);
  assert.match(mainSrc, /fetchDestinationWeather\(code, fallbackCoords\)/);
});

test('QA-024 client wiring & renderer: previewFlight stores/forwards previewContext, strips it on save, and stale_rejected AF6N renders from JFK without CDG -> JFK or Arrival Timetable', async () => {
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  assert.match(mainSrc, /buildRouteRefreshContext,/);
  assert.equal((mainSrc.match(/\bpreviewContext,\s*\n\s*\};/g) || []).length, 2);
  assert.match(mainSrc, /const \{ isTemporaryPreview: _ignored, previewContext: _ignoredContext, \.\.\.rest \} = preview;/);
  assert.match(mainSrc, /const refreshContext = buildRouteRefreshContext\(flight\);/);
  assert.match(mainSrc, /lookupFlight\(flight\.flightCode, flight\.date, state\.settings, refreshContext\)/);

  const jfk = findAirportByCode('JFK');
  const cdg = findAirportByCode('CDG');
  const nowMs = Date.parse('2026-12-26T20:00:00Z');
  const { mergeRefreshedRouteFlight } = await import('../public/js/domain/radarUpdatePolicy.js');
  const merged = mergeRefreshedRouteFlight(
    {
      id: 'preview_AF6N_2026-12-26',
      isTemporaryPreview: true,
      flightCode: 'AF6N',
      icaoCode: 'AFR6N',
      airlineName: 'Air France',
      date: '2026-12-26',
      origin: cdg,
      destination: jfk,
      routeStatus: 'verified_static',
      previewContext: { airportIata: 'JFK', phase: 'taxiing', runwayId: '31L' },
    },
    {
      flightCode: 'AF6N',
      origin: jfk,
      destination: null,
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
        aircraftType: 'B77W',
        onGround: true,
        updatedAt: new Date(nowMs).toISOString(),
      },
    }
  );
  const vm = buildFlightDetailViewModel(
    merged,
    { settings: { airlabsKey: '' }, runtimeConfig: { hasServerScheduleKeys: false } },
    nowMs
  );
  const container = {
    innerHTML: '',
    classList: { add() {}, remove() {} },
    querySelector() { return null; },
  };
  renderFlightDetailCard(vm, container, {});
  assert.ok(container.innerHTML.includes('from JFK'));
  assert.ok(container.innerHTML.includes('Ignored stale inbound route (CDG → JFK).'));
  assert.equal(container.innerHTML.includes('CDG → JFK ·'), false);
  assert.equal(container.innerHTML.includes('CDG → JFK</span>'), false);
  assert.equal(container.innerHTML.includes('ARRIVAL TIMETABLE'), false);
});

test('QA-027: United Test Sample Fix stays strictly on great-circle route, blocks adsbdb overwrite, rejects mismatched telemetry, and explains non-United switch', async () => {
  const sfo = findAirportByCode('SFO');
  const ewr = findAirportByCode('EWR');
  const lga = findAirportByCode('LGA');
  const iah = findAirportByCode('IAH');
  const hnd = findAirportByCode('HND');
  const nowMs = Date.parse('2026-12-26T21:00:00Z');
  const today = '2026-12-26';

  // 1. Fresh demo UA1947 (no saved UA1947 while viewing JL1) falls back atomically to SFO -> EWR GC midpoint
  const sfoEwrSample = buildUnitedSampleTelemetry({
    flightCode: 'UA1947',
    origin: null,
    destination: null,
    defaultOrigin: sfo,
    defaultDest: ewr,
    nowMs,
  });
  const sfoEwrExpectedMid = greatCirclePath(sfo, ewr, 100)[50];
  assert.equal(sfoEwrSample.flightCode, 'UA1947');
  assert.equal(sfoEwrSample.originIata, 'SFO');
  assert.equal(sfoEwrSample.destIata, 'EWR');
  assert.ok(haversineKm(sfoEwrSample.lat, sfoEwrSample.lon, sfoEwrExpectedMid.lat, sfoEwrExpectedMid.lon) < 1);
  assert.equal(
    sfoEwrSample.headingDeg,
    Math.round(initialBearingDeg(sfoEwrExpectedMid.lat, sfoEwrExpectedMid.lon, ewr.lat, ewr.lon))
  );

  // 2. Existing saved UA1947 (LGA -> IAH) plots strictly on LGA -> IAH GC midpoint with southwest heading (~238 deg)
  const lgaIahSample = buildUnitedSampleTelemetry({
    flightCode: 'UA1947',
    origin: lga,
    destination: iah,
    defaultOrigin: sfo,
    defaultDest: ewr,
    nowMs,
  });
  const lgaIahExpectedMid = greatCirclePath(lga, iah, 100)[50];
  assert.equal(lgaIahSample.originIata, 'LGA');
  assert.equal(lgaIahSample.destIata, 'IAH');
  assert.ok(haversineKm(lgaIahSample.lat, lgaIahSample.lon, lgaIahExpectedMid.lat, lgaIahExpectedMid.lon) < 1);
  assert.ok(
    haversineKm(lgaIahSample.lat, lgaIahSample.lon, sfoEwrExpectedMid.lat, sfoEwrExpectedMid.lon) > 1000,
    'LGA -> IAH sample must never sit near SFO -> EWR midpoint'
  );
  assert.equal(
    lgaIahSample.headingDeg,
    Math.round(initialBearingDeg(lgaIahExpectedMid.lat, lgaIahExpectedMid.lon, iah.lat, iah.lon))
  );

  // 3. Partial endpoint pair (origin only) falls back atomically to (SFO, EWR) instead of mixing LGA -> EWR
  const partialFallback = buildUnitedSampleTelemetry({
    flightCode: 'UA1947',
    origin: lga,
    destination: null,
    defaultOrigin: sfo,
    defaultDest: ewr,
    nowMs,
  });
  assert.equal(partialFallback.originIata, 'SFO');
  assert.equal(partialFallback.destIata, 'EWR');

  // 4. Trans-Pacific route (SFO -> HND) stays on the Pacific great-circle midpoint (never arithmetic lon ~ +8)
  const sfoHndSample = buildUnitedSampleTelemetry({
    flightCode: 'UA837',
    origin: sfo,
    destination: hnd,
    defaultOrigin: sfo,
    defaultDest: ewr,
    nowMs,
  });
  assert.ok(Math.abs(sfoHndSample.lon) > 150, `Expected anti-meridian Pacific midpoint, got lon=${sfoHndSample.lon}`);

  // 5. Defense-in-depth: resolveFlightPosition ignores mismatched SFO -> EWR telemetry on a LGA -> IAH trip
  const uaLgaIahTrip = {
    id: `flt_UA1947_${today}`,
    flightCode: 'UA1947',
    airlineName: 'United Airlines',
    isUnited: true,
    date: today,
    origin: lga,
    destination: iah,
  };
  assert.equal(
    resolveFlightPosition(uaLgaIahTrip, { united: sfoEwrSample }, nowMs),
    null,
    'Mismatched SFO -> EWR United fix must never plot on LGA -> IAH'
  );
  const anonFix = {
    source: 'UNITED_WIFI',
    capturedAt: new Date(nowMs).toISOString(),
    flightCode: null,
    originIata: null,
    destIata: null,
    lat: lgaIahExpectedMid.lat,
    lon: lgaIahExpectedMid.lon,
    altFt: 37000,
    groundSpeedKt: 490,
  };
  assert.equal(
    resolveFlightPosition(uaLgaIahTrip, { united: anonFix }, nowMs)?.source,
    'UNITED_WIFI',
    'Anonymous Panasonic fix without route codes must still be accepted'
  );
  assert.equal(
    resolveFlightPosition(uaLgaIahTrip, { united: lgaIahSample }, nowMs)?.source,
    'UNITED_WIFI'
  );

  // 6. Demo sample trip skips live /api/flight-lookup refresh so adsbdb cannot replace SFO -> EWR with LGA -> IAH
  const demoTrip = {
    id: `flt_UA1947_${today}`,
    source: 'united_wifi',
    isDemoSample: true,
    flightCode: 'UA1947',
    airlineName: 'United Airlines',
    isUnited: true,
    date: today,
    origin: sfo,
    destination: ewr,
  };
  assert.equal(
    shouldRefreshRouteTelemetry(demoTrip, { isOnline: true, nowMs }),
    false
  );

  // 7. mergeRefreshedRouteFlight protects united_wifi routes from conflicting static adsbdb legs
  const protectedMerge = mergeRefreshedRouteFlight(
    { ...demoTrip, isDemoSample: false },
    {
      flightCode: 'UA1947',
      origin: lga,
      destination: iah,
      routeStatus: 'verified_static',
      liveAdsb: { hex: 'a12345', lat: 35.8, lon: -85.3, altFt: 35000, groundSpeedKt: 480 },
    }
  );
  assert.equal(protectedMerge.origin.iata, 'SFO');
  assert.equal(protectedMerge.destination.iata, 'EWR');
  assert.equal(protectedMerge.liveAdsb, undefined);

  // Same-route refresh still merges liveAdsb normally
  const sameRouteMerge = mergeRefreshedRouteFlight(
    { ...demoTrip, isDemoSample: false },
    {
      flightCode: 'UA1947',
      origin: sfo,
      destination: ewr,
      liveAdsb: { hex: 'a12345', lat: 41.7, lon: -98.8, altFt: 37000, groundSpeedKt: 492 },
    }
  );
  assert.equal(sameRouteMerge.origin.iata, 'SFO');
  assert.equal(sameRouteMerge.destination.iata, 'EWR');
  assert.equal(sameRouteMerge.liveAdsb?.hex, 'a12345');

  // 8. main.js wiring: atomic endpoint fill, isDemoSample flag, buildUnitedSampleTelemetry, and non-United switch message
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');
  assert.match(mainSrc, /const sample = buildUnitedSampleTelemetry\(\{/);
  assert.match(mainSrc, /if \(isDemo && target\.created\) \{\s*trip\.isDemoSample = true;\s*\}/);
  assert.match(mainSrc, /Switched to sample \$\{trip\.flightCode\}\$\{routeSuffix\} because \$\{previousFlightCode\} is not a United flight\./);
  assert.match(mainSrc, /if \(telOrigin && telDest\) \{\s*trip\.origin = telOrigin;\s*trip\.destination = telDest;/);
});

test('QA-028: clearFeedback resets transient Route banner and clears on flight switch, hub switch, Airport preview, and active removal', async () => {
  const mainSrc = await fs.readFile(path.join(PUBLIC_DIR, 'js', 'main.js'), 'utf8');

  // Extract showFeedback + clearFeedback from main.js and verify runtime DOM state transitions in vm
  const showMatch = mainSrc.match(/function showFeedback\([\s\S]*?\n\}/);
  const clearMatch = mainSrc.match(/function clearFeedback\([\s\S]*?\n\}/);
  assert.ok(showMatch && clearMatch, 'Expected showFeedback and clearFeedback helpers in main.js');

  const classes = new Set(['hidden']);
  const lookupFeedback = {
    textContent: '',
    innerHTML: '',
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (name) => classes.has(name),
    },
  };
  const sandbox = {
    els: { lookupFeedback },
    renderAzimuthScopeSvg: () => '<svg></svg>',
    escapeHtml: (s) => String(s),
  };
  vm.runInNewContext(`${showMatch[0]}\n${clearMatch[0]}`, sandbox);

  // 1. United demo notice or Calendar import toast displays, then clears completely
  sandbox.showFeedback('Switched to sample UA1947 (LGA → IAH) because JL1 is not a United flight.');
  assert.equal(classes.has('hidden'), false);
  assert.ok(lookupFeedback.textContent.includes('UA1947'));
  sandbox.clearFeedback();
  assert.equal(classes.has('hidden'), true);
  assert.equal(lookupFeedback.textContent, '');

  // 2. Loading/error toast classes are stripped too
  sandbox.showFeedback('Syncing Google Calendar (.ics feed)…', false, { loading: true });
  assert.equal(classes.has('loading'), true);
  sandbox.showFeedback('Imported 2 flight(s) from pasted itinerary.', true);
  assert.equal(classes.has('error'), true);
  sandbox.clearFeedback();
  assert.equal(classes.has('hidden'), true);
  assert.equal(classes.has('error'), false);
  assert.equal(classes.has('loading'), false);
  assert.equal(lookupFeedback.textContent, '');

  // 3. Missing DOM element is handled safely without throwing
  sandbox.els.lookupFeedback = null;
  assert.doesNotThrow(() => sandbox.clearFeedback());

  // 4. Verify all context-transition wiring points in main.js
  // Saved trip selection clears when switching flights or exiting preview mode
  assert.match(
    mainSrc,
    /const nextFlightId = card\.dataset\.flightId;\s*if \(state\.routeViewMode === 'preview' \|\| nextFlightId !== state\.activeFlightId\) \{\s*clearFeedback\(\);\s*\}/
  );
  // New Airport preview (strip tap, map marker tap, Quick Watch match) clears stale feedback
  assert.match(
    mainSrc,
    /async function loadTransientRoutePreview[\s\S]*?if \(!displayCode\) return;\s*clearFeedback\(\);/
  );
  // Switching primary airport via picker or GPS clears stale hub feedback
  assert.match(
    mainSrc,
    /state\.dismissedDepartureIds\.clear\(\);\s*clearFeedback\(\);\s*els\.airportPicker\.classList\.add\('hidden'\);/
  );
  assert.match(
    mainSrc,
    /if \(state\.primaryAirport\?\.iata !== nearest\.iata\) \{\s*state\.airportActivity = null;\s*state\.airportUpdatedAt = null;\s*hydrateKnownArrivalsForAirport\(nearest\.iata\);\s*clearFeedback\(\);\s*\}/
  );
  // Removing the active saved flight clears its stale feedback
  assert.match(
    mainSrc,
    /const wasActive = state\.routeViewMode !== 'preview' && flight\.id === state\.activeFlightId;[\s\S]*?if \(wasActive\) clearFeedback\(\);/
  );
  // switchTab('flights') must NOT clear feedback unconditionally (United demo calls showFeedback then switchTab)
  assert.match(
    mainSrc,
    /function switchTab\(tabName\) \{[\s\S]*?if \(tabName === 'flights'\) \{\s*state\.routeViewMode = resolveRouteTabViewMode\(state\);\s*\}/
  );
  const switchTabMatch = mainSrc.match(/function switchTab\(tabName\) \{[\s\S]*?\n\}/);
  assert.ok(switchTabMatch);
  assert.equal(switchTabMatch[0].includes('clearFeedback'), false);
});

test('Option 1 ATC Radio client: AudioRadioController, MediaSession, stateStore BYO persistence, apiClient, and R2 renderer', async () => {
  // 1. AudioRadioController lifecycle (play, waiting, playing, error, stop, MediaSession)
  const audioEvents = new Map();
  let pausedCalled = false;
  let playShouldFail = null;
  class FakeAudio {
    constructor() {
      this.src = '';
      this.preload = '';
      this.playsInline = false;
    }
    addEventListener(type, fn) {
      audioEvents.set(type, fn);
    }
    async play() {
      if (playShouldFail) throw playShouldFail;
      audioEvents.get('playing')?.();
    }
    pause() {
      pausedCalled = true;
      audioEvents.get('pause')?.();
    }
    removeAttribute() {}
    load() {}
  }

  const actionHandlers = new Map();
  const fakeMediaSession = {
    metadata: null,
    playbackState: 'none',
    setActionHandler(name, fn) {
      actionHandlers.set(name, fn);
    },
  };
  class FakeMediaMetadata {
    constructor(init) {
      Object.assign(this, init);
    }
  }

  const states = [];
  const ctrl = new AudioRadioController({
    AudioCtor: FakeAudio,
    MediaMetadataCtor: FakeMediaMetadata,
    mediaSession: fakeMediaSession,
    onStateChange: (s) => states.push(s),
  });

  // Invalid non-HTTPS rejected cleanly
  assert.equal(await ctrl.play('http://insecure.example/stream.mp3'), false);
  assert.equal(states.at(-1).status, 'error');

  // Valid HTTPS play sets MediaSession metadata & playing state
  const ok = await ctrl.play('https://radio.example.com/ksfo-twr.mp3', {
    airportIata: 'SFO',
    airportIcao: 'KSFO',
    channelRole: 'TWR',
    channelName: 'SFO Tower',
    frequency: '120.50',
  });
  assert.equal(ok, true);
  assert.equal(states.at(-1).status, 'playing');
  assert.equal(fakeMediaSession.metadata.title, 'SFO SFO Tower · 120.50 MHz');
  assert.equal(fakeMediaSession.playbackState, 'playing');

  // Buffering / error / pause via MediaSession action handler
  audioEvents.get('waiting')?.();
  assert.equal(states.at(-1).status, 'buffering');
  actionHandlers.get('pause')?.();
  assert.equal(pausedCalled, true);
  assert.equal(states.at(-1).status, 'idle');

  // NotAllowedError yields Safari tap guidance
  playShouldFail = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
  assert.equal(await ctrl.play('https://radio.example.com/ksfo-twr.mp3'), false);
  assert.match(states.at(-1).error, /Tap Play again/i);
  playShouldFail = null;

  // 2. stateStore persists HTTPS atcByoStreams and strips insecure http:// entries
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = createFakeLocalStorage();
  try {
    savePersistedState({
      settings: {
        atcByoStreams: {
          SFO: { url: 'https://radio.example.com/ksfo.mp3', label: 'My SDR' },
          JFK: { url: 'http://insecure.example/kjfk.mp3', label: 'Bad' },
        },
      },
    });
    const loaded = loadPersistedState();
    assert.deepEqual(loaded.settings.atcByoStreams, {
      SFO: { url: 'https://radio.example.com/ksfo.mp3', label: 'My SDR' },
    });
  } finally {
    globalThis.localStorage = prevStorage;
  }

  // 3. apiClient.fetchAirportAtis calls /api/atis?icao=KSFO
  const origFetch = globalThis.fetch;
  let capturedAtisUrl = '';
  globalThis.fetch = async (url) => {
    capturedAtisUrl = String(url);
    return new Response(JSON.stringify({ ok: true, available: true, atis: { code: 'A' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const res = await fetchAirportAtis({ iata: 'SFO', icao: 'KSFO' });
    assert.equal(capturedAtisUrl, '/api/atis?icao=KSFO');
    assert.equal(res.atis.code, 'A');
  } finally {
    globalThis.fetch = origFetch;
  }

  // 4. renderAtcRadioUi renders R2 Header Pill, Half-Sheet Deck, and Mini-Tuner with callbacks
  const sfo = findAirportByCode('SFO');
  const hnd = findAirportByCode('HND');
  const classState = () => {
    const set = new Set();
    return {
      toggle(cls, force) {
        if (force) set.add(cls);
        else set.delete(cls);
      },
      has(cls) {
        return set.has(cls);
      },
    };
  };
  const deckListeners = new Map();
  const makeMockContainer = () => ({
    innerHTML: '',
    dataset: {},
    classList: classState(),
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    querySelector(sel) {
      if (sel === '.atc-deck-scroll') return { scrollTop: 0 };
      if (sel === '.atc-datis-details') return { open: false };
      return {
        addEventListener: (_evt, fn) => deckListeners.set(sel, fn),
      };
    },
    querySelectorAll(sel) {
      if (sel === '[data-atc-channel]') {
        return [
          {
            dataset: { atcChannel: 'gnd' },
            addEventListener: (_evt, fn) => deckListeners.set('ch:gnd', fn),
          },
        ];
      }
      if (sel === '.atc-digit-reel[data-target-idx]') {
        return [{ dataset: { targetIdx: '3', durationMs: '345', delayMs: '24' }, style: {} }];
      }
      if (sel === '.atc-name-reel[data-target-idx]') {
        return [{ dataset: { targetIdx: '1', durationMs: '340', delayMs: '0' }, style: {} }];
      }
      return [
        {
          addEventListener: (_evt, fn) => deckListeners.set(sel, fn),
        },
      ];
    },
  });

  const els = {
    atcRadioPill: makeMockContainer(),
    atcMiniTuner: makeMockContainer(),
    atcDeckModal: makeMockContainer(),
    atcDeckSheet: makeMockContainer(),
  };

  let pickedChannel = null;
  let toggledPlay = false;
  let configuredByo = false;
  let closedDeck = false;

  const sfoDeckVm = buildAtcRadioViewModel({
    primaryAirport: sfo,
    activityFilter: 'queue_dep',
    atcDeckOpen: true,
    atisByIcao: {
      KSFO: {
        loading: false,
        data: {
          code: 'A',
          time: '0456Z',
          summary: 'WIND 29011KT · ALT 30.04 · RWY 28L/28R',
          entries: [{ type: 'combined', datis: 'SFO ATIS INFO A 0456Z.' }],
        },
      },
    },
    settings: { atcByoStreams: { SFO: { url: 'https://radio.example.com/twr.mp3', label: 'My SDR' } } },
  });

  renderAtcRadioUi(sfoDeckVm, els, {
    onCloseDeck: () => { closedDeck = true; },
    onSelectChannel: (c) => { pickedChannel = c; },
    onToggleByoPlay: () => { toggledPlay = true; },
    onConfigureByo: () => { configuredByo = true; },
  });

  assert.equal(els.atcRadioPill.classList.has('hidden'), false);
  assert.ok(els.atcRadioPill.innerHTML.includes('120.50'));
  assert.ok(els.atcRadioPill.innerHTML.includes('>A<'));
  assert.equal(els.atcDeckModal.classList.has('hidden'), false);
  assert.ok(els.atcDeckSheet.innerHTML.includes('data-testid="atc-rams-readout"'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('https://www.liveatc.net/search/?icao=KSFO'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('data-testid="atc-liveatc-guide"'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('SFO Tower (TWR)'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('INFO A'));
  assert.equal(els.atcDeckSheet.innerHTML.includes('data-testid="atc-tts-btn"'), false);
  assert.ok(els.atcDeckSheet.innerHTML.includes('Play BYO Stream'));
  assert.ok(
    els.atcDeckSheet.innerHTML.indexOf('data-testid="atc-liveatc-link"') <
      els.atcDeckSheet.innerHTML.indexOf('data-testid="atc-datis-card"'),
    'Listen CTA must appear above FAA D-ATIS card (moved to bottom)'
  );
  assert.equal(els.atcMiniTuner.classList.has('hidden'), true);

  deckListeners.get('ch:gnd')?.();
  deckListeners.get('[data-atc-action="toggle-byo-play"]')?.();
  deckListeners.get('[data-atc-action="configure-byo"]')?.();
  deckListeners.get('[data-atc-action="close-deck"]')?.();
  assert.equal(pickedChannel, 'gnd');
  assert.equal(toggledPlay, true);
  assert.equal(configuredByo, true);
  assert.equal(closedDeck, true);

  // Restricted HND deck renders regional notice and omits LiveATC link, guide & duplicate BYO footer
  const hndDeckVm = buildAtcRadioViewModel({
    primaryAirport: hnd,
    activityFilter: 'queue_dep',
    atcDeckOpen: true,
  });
  renderAtcRadioUi(hndDeckVm, els, {});
  assert.ok(els.atcDeckSheet.innerHTML.includes('data-testid="atc-region-notice"'));
  assert.equal(els.atcDeckSheet.innerHTML.includes('data-testid="atc-liveatc-link"'), false);
  assert.equal(els.atcDeckSheet.innerHTML.includes('data-testid="atc-liveatc-guide"'), false);
  assert.equal(els.atcDeckSheet.innerHTML.includes('data-testid="atc-byo-foot"'), false);

  // iOS Home Screen standalone PWA uses x-safari-https:// without target="_blank", plus In-App fallback & Copy Link
  let copiedUrl = null;
  const iosPwaVm = buildAtcRadioViewModel({
    primaryAirport: sfo,
    activityFilter: 'queue_dep',
    atcDeckOpen: true,
    isIosStandalone: true,
  });
  renderAtcRadioUi(iosPwaVm, els, {
    onCopyLiveAtcUrl: (u) => { copiedUrl = u; },
  });
  assert.ok(els.atcDeckSheet.innerHTML.includes('href="x-safari-https://www.liveatc.net/search/?icao=KSFO"'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('data-testid="atc-liveatc-fallback-link"'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('data-testid="atc-copy-liveatc-btn"'));
  deckListeners.get('[data-atc-action="copy-liveatc-url"]')?.({ currentTarget: {} });
  assert.equal(copiedUrl, 'https://www.liveatc.net/search/?icao=KSFO');

  // Switching frequency inside the open SFO Comms Deck renders the spinning mechanical digit drum & vertical channel name
  const sfoAppVm = buildAtcRadioViewModel({
    primaryAirport: sfo,
    activityFilter: 'queue_dep',
    atcSelectedChannelId: 'app',
    atcDeckOpen: true,
  });
  renderAtcRadioUi(sfoAppVm, els, {});
  assert.ok(els.atcDeckSheet.innerHTML.includes('data-testid="atc-freq-drum"'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('data-spin-dir="up"'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('data-testid="atc-name-drum"'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('SFO Tower'));
  assert.ok(els.atcDeckSheet.innerHTML.includes('NorCal Approach'));
});
