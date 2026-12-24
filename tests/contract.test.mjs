import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAppServer, parseDotEnv } from '../server/dev.mjs';
import { clearAdsbCache } from '../functions/api/_shared/adsbClient.js';
import { BUNDLED_AIRLINE_LOGOS } from '../public/js/domain/airlineIcon.js';
import { createMockFetch } from './helpers/mockFetch.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

beforeEach(() => {
  clearAdsbCache();
});

async function withServer(fn, envOverrides = {}) {
  const calls = [];
  const fetchFn = envOverrides.FETCH_FN || createMockFetch({ calls });
  const server = createAppServer({
    env: {
      GOOGLE_CLIENT_ID: '',
      AIRLABS_KEY: '',
      AVIATIONSTACK_KEY: '',
      FETCH_FN: fetchFn,
      ...envOverrides,
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({ baseUrl, port, calls });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

function sendRawHttp(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(rawRequest);
    });
    socket.setTimeout(5000, () => {
      socket.destroy(new Error('sendRawHttp timeout'));
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      data += chunk;
    });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

test('API contract: /api/health, /api/config, /api/airport-activity (primary, cache, failover, outage, validation)', async () => {
  await withServer(async ({ baseUrl, calls }) => {
    // 1. /api/health + CORS + OPTIONS preflight
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), '*');
    assert.equal((await healthRes.json()).ok, true);

    const optRes = await fetch(`${baseUrl}/api/health`, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);

    // 2. OPTIONS preflight (204) & HTTP method enforcement (POST rejected with 405) across all 5 endpoints
    for (const ep of ['/api/health', '/api/config', '/api/airport-activity', '/api/flight-lookup', '/api/calendar-ics']) {
      const preRes = await fetch(`${baseUrl}${ep}`, { method: 'OPTIONS' });
      assert.equal(preRes.status, 204, `Expected 204 on OPTIONS ${ep}`);
      const postRes = await fetch(`${baseUrl}${ep}`, { method: 'POST' });
      assert.equal(postRes.status, 405, `Expected 405 on POST ${ep}`);
    }

    // 3. SFO primary (adsb.lol) + in-memory cache hit on second call
    const sfoRes1 = await fetch(`${baseUrl}/api/airport-activity?iata=SFO`);
    assert.equal(sfoRes1.status, 200);
    const sfo1 = await sfoRes1.json();
    assert.equal(sfo1.ok, true);
    assert.equal(sfo1.provider, 'adsb.lol');
    assert.equal(sfo1.cached, false);
    assert.equal(sfo1.counts.takingOff, 2); // UAL1947 + N172SP
    assert.equal(sfo1.counts.taxiing, 2);
    assert.equal(sfo1.counts.approaching, 1);

    const callCountAfterFirst = calls.length;
    const sfoRes2 = await fetch(`${baseUrl}/api/airport-activity?iata=SFO`);
    const sfo2 = await sfoRes2.json();
    assert.equal(sfo2.cached, true);
    assert.equal(calls.length, callCountAfterFirst, 'Second request within TTL must hit ADS-B cache');

    // 4. Coordinate lookup (?lat=&lon=) & radius clamping (verifies upstream URL uses clamped 60nm)
    const beforeCoordCalls = calls.length;
    const coordRes = await fetch(`${baseUrl}/api/airport-activity?lat=37.6213&lon=-122.379&radiusNm=999`);
    assert.equal(coordRes.status, 200);
    const coordJson = await coordRes.json();
    assert.equal(coordJson.airport.iata, 'SFO');
    assert.ok(
      calls.slice(beforeCoordCalls).some((c) => c.url.includes('/dist/60')),
      'Expected radiusNm=999 to be clamped to 60nm in upstream ADS-B URL'
    );

    // 5. Round 1 P0 regression: missing params or out-of-range coords return 400 (NEVER Null Island 0,0!)
    assert.equal((await fetch(`${baseUrl}/api/airport-activity`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/airport-activity?iata=ZZZ`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/airport-activity?lat=999&lon=-122`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/airport-activity?lat=&lon=`)).status, 400);

    // 6. LAX automatic failover (adsb.lol 503 -> adsb.fi 200)
    const lax = await (await fetch(`${baseUrl}/api/airport-activity?iata=LAX`)).json();
    assert.equal(lax.provider, 'adsb.fi');
    assert.equal(lax.counts.takingOff, 1);

    // 7. DEN total outage degrades gracefully to provider: 'unavailable' (200 ok)
    const den = await (await fetch(`${baseUrl}/api/airport-activity?iata=DEN`)).json();
    assert.equal(den.ok, true);
    assert.equal(den.provider, 'unavailable');
    assert.equal(den.counts.total, 0);
  });
});

test('API contract: /api/flight-lookup covers AirLabs iata/icao fallback, AviationStack, stale route rejection, and secrets isolation', async () => {
  const parsed = parseDotEnv('# comment\nAIRLABS_KEY="TEST_KEY"\nGOOGLE_CLIENT_ID=abc\n');
  assert.equal(parsed.AIRLABS_KEY, 'TEST_KEY');
  assert.equal(parsed.GOOGLE_CLIENT_ID, 'abc');

  await withServer(
    async ({ baseUrl }) => {
      // 1. /api/config confirms server schedule key & client ID without leaking secrets
      const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
      assert.equal(cfg.hasServerScheduleKeys, true);
      assert.equal(cfg.googleClientId, 'abc');
      assert.equal(JSON.stringify(cfg).includes('TEST_KEY'), false);
      assert.equal(JSON.stringify(cfg).includes('AV_SECRET'), false);

      // 2. UA1947 uses server AIRLABS_KEY automatically
      const ua = await (await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24`)).json();
      assert.equal(ua.sources.schedule, 'airlabs');
      assert.equal(ua.flight.schedule.depGate, 'F12');
      assert.equal(ua.flight.departureIso, '2026-12-24T16:00:00Z');
      assert.equal(ua.flight.arrivalIso, '2026-12-24T21:15:00Z');

      // 3. JL01 tests AirLabs flight_iata miss -> flight_icao=JAL1 fallback hit
      const jl = await (await fetch(`${baseUrl}/api/flight-lookup?code=JL01&date=2026-12-24`)).json();
      assert.equal(jl.flight.flightCode, 'JL1');
      assert.equal(jl.sources.schedule, 'airlabs');
      assert.equal(jl.flight.schedule.depGate, 'A4');
      assert.equal(jl.flight.schedule.arrGate, '112');
    },
    {
      AIRLABS_KEY: parsed.AIRLABS_KEY,
      AVIATIONSTACK_KEY: 'AV_SECRET',
      GOOGLE_CLIENT_ID: parsed.GOOGLE_CLIENT_ID,
    }
  );

  // Keyless + client-provided AirLabs/AviationStack headers + stale route rejection
  clearAdsbCache();
  await withServer(async ({ baseUrl }) => {
    const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
    assert.equal(cfg.keylessMode, true);
    assert.equal(cfg.hasServerScheduleKeys, false);

    // Client X-Airlabs-Key header enrichment
    const alHeader = await (
      await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24`, {
        headers: { 'X-Airlabs-Key': 'TEST_KEY' },
      })
    ).json();
    assert.equal(alHeader.sources.schedule, 'airlabs');
    assert.equal(alHeader.flight.schedule.depGate, 'F12');

    // AviationStack fallback via client header
    const av = await (
      await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24`, {
        headers: { 'X-Aviationstack-Key': 'AV_KEY' },
      })
    ).json();
    assert.equal(av.sources.schedule, 'aviationstack');
    assert.equal(av.flight.schedule.depGate, 'F19');

    // Stale DL1421 PHL->ATL rejected when taking off from SFO
    const dl = await (
      await fetch(`${baseUrl}/api/flight-lookup?code=DL1421&date=2026-12-24&airport=SFO&phase=taking_off`)
    ).json();
    assert.equal(dl.flight.routeStatus, 'stale_rejected');
    assert.equal(dl.flight.origin.iata, 'SFO');
    assert.equal(dl.flight.destination, null);
    assert.equal(dl.flight.rejectedRoute, 'PHL → ATL');

    // Invalid/missing flight codes return 400
    assert.equal((await fetch(`${baseUrl}/api/flight-lookup`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/flight-lookup?code=!!!`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/flight-lookup?code=1234`)).status, 400);
  });
});

test('Security hardening: /api/calendar-ics blocks SSRF pivots, redirects, userinfo, non-443 ports, and oversized feeds', async () => {
  await withServer(async ({ baseUrl }) => {
    // 1. Valid Google Calendar .ics feed succeeds
    const okRes = await fetch(
      `${baseUrl}/api/calendar-ics?includePast=1&url=${encodeURIComponent('https://calendar.google.com/calendar/ical/test/basic.ics')}`
    );
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.count, 1);
    assert.equal(okJson.flights[0].flightCode, 'UA1947');

    // 2. Missing URL, disallowed hosts, host-suffix/IPv6 tricks, non-HTTPS, www.google.com, userinfo, non-443 ports -> 400
    assert.equal((await fetch(`${baseUrl}/api/calendar-ics`)).status, 400);
    const blockedUrls = [
      'http://127.0.0.1/secret.ics',
      'https://[::1]/secret.ics',
      'http://169.254.169.254/latest/meta-data/',
      'http://calendar.google.com/calendar/ical/test/basic.ics',
      'https://calendar.google.com.evil.com/calendar/ical/test/basic.ics',
      'https://www.google.com/url?q=http://127.0.0.1',
      'https://user:pass@calendar.google.com/calendar/ical/test/basic.ics',
      'https://calendar.google.com:8443/calendar/ical/test/basic.ics',
      'https://evil.example/calendar.ics',
    ];
    for (const target of blockedUrls) {
      const res = await fetch(`${baseUrl}/api/calendar-ics?url=${encodeURIComponent(target)}`);
      assert.equal(res.status, 400, `Expected 400 blocking SSRF URL: ${target}`);
    }

    // 3. 302 redirect pivot & upstream 500 blocked cleanly with 502
    const redirRes = await fetch(
      `${baseUrl}/api/calendar-ics?url=${encodeURIComponent('https://calendar.google.com/calendar/ical/redirect/basic.ics')}`
    );
    assert.equal(redirRes.status, 502);
    assert.match((await redirRes.json()).error, /redirect/i);

    const errRes = await fetch(
      `${baseUrl}/api/calendar-ics?url=${encodeURIComponent('https://calendar.google.com/calendar/ical/error/basic.ics')}`
    );
    assert.equal(errRes.status, 502);

    // 4. Oversized >2MB feed rejected with 413
    const hugeRes = await fetch(
      `${baseUrl}/api/calendar-ics?url=${encodeURIComponent('https://calendar.google.com/calendar/ical/huge/basic.ics')}`
    );
    assert.equal(hugeRes.status, 413);
  });
});

test('Security hardening: dev server blocks path traversal, malformed percent-encoding, and non-GET static requests', async () => {
  await withServer(async ({ baseUrl, port }) => {
    // Raw TCP requests prevent fetch/URL from normalizing /../ before hitting server
    const trav1 = await sendRawHttp(port, 'GET /../package.json HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
    assert.match(trav1, /^HTTP\/1\.1 403 /);

    const trav2 = await sendRawHttp(port, 'GET /%2e%2e%2fserver/dev.mjs HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
    assert.match(trav2, /^HTTP\/1\.1 403 /);

    const badPct = await sendRawHttp(port, 'GET /%ZZ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
    assert.match(badPct, /^HTTP\/1\.1 400 /);

    // HEAD works on static assets; POST is rejected with 405
    const headRes = await fetch(`${baseUrl}/`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    const postStatic = await fetch(`${baseUrl}/styles.css`, { method: 'POST' });
    assert.equal(postStatic.status, 405);

    // Missing asset with extension returns 404; extensionless path falls back to SPA index.html
    const missingAsset = await fetch(`${baseUrl}/does-not-exist.js`);
    assert.equal(missingAsset.status, 404);
    const spaFallback = await fetch(`${baseUrl}/unknown-route`);
    assert.equal(spaFallback.status, 200);
    assert.match(spaFallback.headers.get('content-type') || '', /text\/html/);
  });
});

test('DOM & PWA offline shell audit: index.html markers, Service Worker SHELL_ASSETS, and 42 vendored airline PNGs', async () => {
  await withServer(async ({ baseUrl }) => {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();

    const requiredMarkers = [
      'apple-mobile-web-app-capable',
      'viewport-fit=cover',
      'data-app="skyline-flight-tracker"',
      'data-theme="braun-atelier"',
      '/icons/apple-touch-icon.png',
      'r2-ledger-root',
      'data-testid="flight-map"',
      'data-testid="sheet-curtain"',
      'data-testid="curtain-handle"',
      'data-testid="activity-chips"',
      'data-testid="runway-bar"',
      'data-testid="quick-watch-form"',
      'data-testid="watched-flight-banner"',
      'data-testid="commercial-filter-toggle"',
      'data-testid="flat-settings-icon"',
      'data-testid="nav-route-tab"',
      '<span>Route</span>',
      'data-testid="r2-add-flight-drawer"',
      'data-testid="manual-flight-form"',
      'data-testid="gcal-sync-btn"',
      'data-testid="united-bridge-card"',
      '/vendor/leaflet/leaflet.js',
    ];
    for (const marker of requiredMarkers) {
      assert.ok(html.includes(marker), `Missing required PWA/DOM marker: ${marker}`);
    }
    assert.equal(html.includes('data-tab="inflight"'), false);

    // Verify every SHELL_ASSETS entry in sw.js serves 200 OK
    const swSrc = await fs.readFile(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
    const match = swSrc.match(/const SHELL_ASSETS = \[([\s\S]*?)\];/);
    assert.ok(match, 'Could not find SHELL_ASSETS in sw.js');
    const assetPaths = Array.from(match[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
    assert.ok(assetPaths.length >= 25);

    for (const assetPath of assetPaths) {
      const res = await fetch(`${baseUrl}${assetPath}`);
      assert.equal(res.status, 200, `SW shell asset failed (${res.status}): ${assetPath}`);
    }

    // Verify all 42 vendored airline logo PNGs serve 200 OK with valid PNG headers
    for (const iata of BUNDLED_AIRLINE_LOGOS) {
      const res = await fetch(`${baseUrl}/icons/airlines/${iata}.png`);
      assert.equal(res.status, 200, `Airline logo failed (${res.status}): ${iata}`);
      assert.equal(res.headers.get('content-type'), 'image/png');
      const bytes = new Uint8Array(await res.arrayBuffer());
      assert.equal(bytes[0], 0x89);
      assert.equal(bytes[1], 0x50);
      assert.ok(bytes.length > 200);
    }
  });
});
