import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAppServer, parseDotEnv } from '../server/dev.mjs';
import {
  clearAdsbCache,
  fetchNearbyAircraft,
  fetchRouteByCallsigns,
} from '../functions/api/_shared/adsbClient.js';
import { clearRecentArrivalsCache } from '../functions/api/airport-activity.js';
import { normalizeUtcTimestamp } from '../functions/api/_shared/scheduleClient.js';
import { BUNDLED_AIRLINE_LOGOS } from '../public/js/domain/airlineIcon.js';
import { APP_SHELL_BUILD } from '../public/js/data/appVersion.js';
import { createMockFetch } from './helpers/mockFetch.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

beforeEach(() => {
  clearAdsbCache();
  clearRecentArrivalsCache();
});

async function withServer(fn, envOverrides = {}) {
  const calls = [];
  const fetchFn = envOverrides.FETCH_FN || createMockFetch({ calls });
  const server = createAppServer({
    env: {
      GOOGLE_CLIENT_ID: '',
      AIRLABS_KEY: '',
      AVIATIONSTACK_KEY: '',
      ALLOWED_ORIGINS: '',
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

test('API contract: /api/health, /api/config, /api/airport-activity (primary, cache, failover, outage, Cache-Control)', async () => {
  await withServer(async ({ baseUrl, calls }) => {
    // 1. /api/health (minimal payload, no wildcard ACAO, Vary: Origin)
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), null);
    assert.equal(healthRes.headers.get('vary'), 'Origin');
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.providers, undefined, '/api/health should not disclose internal upstream topology');

    // 2. Method enforcement & OPTIONS preflight parity
    for (const ep of ['/api/health', '/api/config', '/api/airport-activity', '/api/flight-lookup']) {
      const preRes = await fetch(`${baseUrl}${ep}`, { method: 'OPTIONS', headers: { Origin: baseUrl } });
      assert.equal(preRes.status, 204, `Expected 204 on same-origin OPTIONS ${ep}`);
      assert.equal(preRes.headers.get('access-control-allow-origin'), baseUrl);
      const postRes = await fetch(`${baseUrl}${ep}`, { method: 'POST' });
      assert.equal(postRes.status, 405, `Expected 405 on POST ${ep}`);
    }
    // /api/calendar-ics is POST-only (GET must return 405 so secret .ics URLs never leak in query strings!)
    const calGetRes = await fetch(`${baseUrl}/api/calendar-ics?url=https://calendar.google.com/calendar/ical/test/basic.ics`);
    assert.equal(calGetRes.status, 405);
    assert.equal(calGetRes.headers.get('allow'), 'POST, OPTIONS');

    // 3. SFO primary (adsb.lol) + in-memory cache hit + public Cache-Control
    const sfoRes1 = await fetch(`${baseUrl}/api/airport-activity?iata=SFO`);
    assert.equal(sfoRes1.status, 200);
    assert.match(sfoRes1.headers.get('cache-control') || '', /public, max-age=12/);
    const sfo1 = await sfoRes1.json();
    assert.equal(sfo1.ok, true);
    assert.equal(sfo1.provider, 'adsb.lol');
    assert.equal(sfo1.cached, false);
    assert.equal(sfo1.counts.takingOff, 2);
    assert.equal(sfo1.counts.taxiing, 2);
    assert.equal(sfo1.counts.approaching, 1);

    const callCountAfterFirst = calls.length;
    const sfoRes2 = await fetch(`${baseUrl}/api/airport-activity?iata=SFO`);
    const sfo2 = await sfoRes2.json();
    assert.equal(sfo2.cached, true);
    assert.equal(calls.length, callCountAfterFirst, 'Second request within TTL must hit ADS-B cache');

    // 4. Coordinate lookup (?lat=&lon=) & radius quantization (999 -> 60nm)
    const beforeCoordCalls = calls.length;
    const coordRes = await fetch(`${baseUrl}/api/airport-activity?lat=37.6213&lon=-122.379&radiusNm=999`);
    assert.equal(coordRes.status, 200);
    const coordJson = await coordRes.json();
    assert.equal(coordJson.airport.iata, 'SFO');
    assert.ok(
      calls.slice(beforeCoordCalls).some((c) => c.url.includes('/dist/60')),
      'Expected radiusNm=999 to be quantized to 60nm in upstream ADS-B URL'
    );

    // 5. Missing params, oversized iata, or out-of-range coords return 400 (never Null Island 0,0)
    assert.equal((await fetch(`${baseUrl}/api/airport-activity`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/airport-activity?iata=ZZZ`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/airport-activity?iata=AAAAAAAAAAAA`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/airport-activity?lat=999&lon=-122`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/airport-activity?lat=&lon=`)).status, 400);

    // 6. LAX automatic failover (adsb.lol 503 -> adsb.fi 200)
    const lax = await (await fetch(`${baseUrl}/api/airport-activity?iata=LAX`)).json();
    assert.equal(lax.provider, 'adsb.fi');
    assert.equal(lax.counts.takingOff, 1);

    // 7. DEN total outage degrades gracefully to provider: 'unavailable' with Cache-Control: no-store (never cached!)
    const denRes = await fetch(`${baseUrl}/api/airport-activity?iata=DEN`);
    assert.equal(denRes.headers.get('cache-control'), 'no-store');
    const den = await denRes.json();
    assert.equal(den.ok, true);
    assert.equal(den.provider, 'unavailable');
    assert.equal(den.counts.total, 0);

    // 8. Option 3 AirLabs live radar escape hatch: rejects without key (400), succeeds with personal BYOK header (private, no-store)
    const noKeyAirlabs = await fetch(`${baseUrl}/api/airport-activity?iata=SFO&provider=airlabs`);
    assert.equal(noKeyAirlabs.status, 400);

    const byokAirlabsRes = await fetch(`${baseUrl}/api/airport-activity?iata=SFO&provider=airlabs`, {
      headers: { 'X-Airlabs-Key': 'TEST_KEY' },
    });
    assert.equal(byokAirlabsRes.status, 200);
    assert.equal(byokAirlabsRes.headers.get('cache-control'), 'private, no-store');
    const byokAirlabs = await byokAirlabsRes.json();
    assert.equal(byokAirlabs.provider, 'airlabs');
    assert.equal(byokAirlabs.counts.takingOff, 1);
    assert.equal(byokAirlabs.takingOff[0].iataCode, 'UA1947');
    assert.ok(byokAirlabs.takingOff[0].altFt > 1400 && byokAirlabs.takingOff[0].altFt < 1500);
    assert.ok(byokAirlabs.takingOff[0].groundSpeedKt >= 180 && byokAirlabs.takingOff[0].groundSpeedKt <= 190);
  });
});

test('Security hardening: strict same-origin CORS blocks third-party sites, null origins, and lookalike domains', async () => {
  await withServer(
    async ({ baseUrl }) => {
      const evilOrigins = [
        'https://evil.example',
        'null',
        `${baseUrl}.evil.example`,
        'https://skyline-app.pages.dev.evil.com',
      ];

      for (const origin of evilOrigins) {
        const res = await fetch(`${baseUrl}/api/airport-activity?iata=SFO`, {
          headers: { Origin: origin },
        });
        assert.equal(res.status, 403, `Expected 403 rejecting disallowed Origin: ${origin}`);
        assert.equal(res.headers.get('access-control-allow-origin'), null);
        assert.equal(res.headers.get('vary'), 'Origin');

        const pre = await fetch(`${baseUrl}/api/airport-activity`, {
          method: 'OPTIONS',
          headers: { Origin: origin },
        });
        assert.equal(pre.status, 403, `Expected 403 rejecting disallowed OPTIONS Origin: ${origin}`);
        assert.equal(pre.headers.get('access-control-allow-origin'), null);

        const calRes = await fetch(`${baseUrl}/api/calendar-ics`, {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: 'https://calendar.google.com/calendar/ical/test/basic.ics' }),
        });
        assert.equal(calRes.status, 403, `Expected 403 rejecting cross-origin POST /api/calendar-ics: ${origin}`);
      }

      // Exact same-origin & explicit ALLOWED_ORIGINS succeed and echo exact origin
      const sameRes = await fetch(`${baseUrl}/api/airport-activity?iata=SFO`, {
        headers: { Origin: baseUrl },
      });
      assert.equal(sameRes.status, 200);
      assert.equal(sameRes.headers.get('access-control-allow-origin'), baseUrl);

      const allowedRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://trusted.example' },
      });
      assert.equal(allowedRes.status, 200);
      assert.equal(allowedRes.headers.get('access-control-allow-origin'), 'https://trusted.example');
    },
    { ALLOWED_ORIGINS: 'https://trusted.example' }
  );
});

test('API contract: /api/flight-lookup covers AirLabs/AviationStack, preview=1, BYOK no-store isolation, and secrets safety', async () => {
  const parsed = parseDotEnv('# comment\nAIRLABS_KEY="TEST_KEY"\nGOOGLE_CLIENT_ID=abc\n');
  assert.equal(parsed.AIRLABS_KEY, 'TEST_KEY');
  assert.equal(parsed.GOOGLE_CLIENT_ID, 'abc');
  assert.equal(normalizeUtcTimestamp('2026-12-24 16:00'), '2026-12-24T16:00:00Z');
  assert.equal(normalizeUtcTimestamp('2026-12-24 16:00:30'), '2026-12-24T16:00:30Z');
  assert.equal(normalizeUtcTimestamp('2026-12-24T16:00:00Z'), '2026-12-24T16:00:00Z');

  await withServer(
    async ({ baseUrl }) => {
      const cfgRes = await fetch(`${baseUrl}/api/config`);
      assert.match(cfgRes.headers.get('cache-control') || '', /public, max-age=3600/);
      const cfg = await cfgRes.json();
      assert.equal(cfg.hasServerScheduleKeys, true);
      assert.equal(cfg.googleClientId, 'abc');
      assert.equal(JSON.stringify(cfg).includes('TEST_KEY'), false);
      assert.equal(JSON.stringify(cfg).includes('AV_SECRET'), false);

      const uaRes = await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24`);
      assert.match(uaRes.headers.get('cache-control') || '', /public, max-age=15/);
      const ua = await uaRes.json();
      assert.equal(ua.sources.schedule, 'airlabs');
      assert.equal(ua.flight.schedule.depGate, 'F12');
      assert.equal(ua.flight.departureIso, '2026-12-24T16:00:00Z');
      assert.equal(ua.flight.arrivalIso, '2026-12-24T21:15:00Z');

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
      NOW_MS: Date.parse('2026-12-24T22:07:00Z'),
    }
  );

  // Keyless + BYOK header + preview=1 + stale route rejection
  clearAdsbCache();
  await withServer(
    async ({ baseUrl, calls }) => {
    const cfg = await (await fetch(`${baseUrl}/api/config`)).json();
    assert.equal(cfg.keylessMode, true);
    assert.equal(cfg.hasServerScheduleKeys, false);

    // Keyless lookup returns public cacheable headers; preview=1 skips redundant live ADS-B callsign fetch
    const beforePreview = calls.length;
    const prevRes = await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24&preview=1`);
    assert.equal(prevRes.status, 200);
    assert.match(prevRes.headers.get('cache-control') || '', /public, max-age=15/);
    const previewUpstream = calls.slice(beforePreview).map((c) => c.url);
    assert.equal(
      previewUpstream.some((u) => u.includes('/v2/callsign/')),
      false,
      'preview=1 must skip redundant live ADS-B callsign fetch'
    );

    // Future-date flight lookup (>36h away) ALSO skips live ADS-B callsign fetch to conserve ADS-B quota
    const beforeFuture = calls.length;
    const futureRes = await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2030-06-15`);
    assert.equal(futureRes.status, 200);
    const futureUpstream = calls.slice(beforeFuture).map((c) => c.url);
    assert.equal(
      futureUpstream.some((u) => u.includes('/v2/callsign/')),
      false,
      'Future-date flight lookup must skip live ADS-B callsign fetch'
    );

    // Client X-Airlabs-Key BYOK header forces private, no-store (never cached across users!)
    const alRes = await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24`, {
      headers: { 'X-Airlabs-Key': 'TEST_KEY' },
    });
    assert.equal(alRes.headers.get('cache-control'), 'private, no-store');
    const alHeader = await alRes.json();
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

    // Invalid, missing, or oversized params return 400
    assert.equal((await fetch(`${baseUrl}/api/flight-lookup`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/flight-lookup?code=!!!`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/flight-lookup?code=1234`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/flight-lookup?code=UA1947999999999999999`)).status, 400);
    },
    { NOW_MS: Date.parse('2026-12-24T22:07:00Z') }
  );
});

test('Security hardening: POST-only /api/calendar-ics blocks GET query secrets, SSRF pivots, redirects, bad Content-Type & oversized bodies', async () => {
  await withServer(async ({ baseUrl }) => {
    const postCal = (body, headers = { 'Content-Type': 'application/json' }) =>
      fetch(`${baseUrl}/api/calendar-ics`, {
        method: 'POST',
        headers,
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });

    // 1. Valid POST JSON Google Calendar .ics feed succeeds with private no-store headers
    const okRes = await postCal({
      url: 'https://calendar.google.com/calendar/ical/test/basic.ics',
      includePast: true,
    });
    assert.equal(okRes.status, 200);
    assert.match(okRes.headers.get('cache-control') || '', /no-store/);
    const okJson = await okRes.json();
    assert.equal(okJson.count, 1);
    assert.equal(okJson.flights[0].flightCode, 'UA1947');

    // 2. Non-JSON Content-Type rejected with 415 (blocks simple form CSRF)
    const csrfRes = await postCal('url=https://calendar.google.com/calendar/ical/test/basic.ics', {
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    assert.equal(csrfRes.status, 415);

    // 3. Malformed JSON -> 400, >4KB JSON body -> 413
    assert.equal((await postCal('{bad-json')).status, 400);
    assert.equal((await postCal({ url: 'https://calendar.google.com/calendar/ical/' + 'a'.repeat(5000) + '.ics' })).status, 413);

    // 4. Missing URL, disallowed hosts, wrong Google path, IPv6/suffix tricks, non-HTTPS, userinfo, non-443 ports -> 400
    assert.equal((await postCal({})).status, 400);
    const blockedUrls = [
      'http://127.0.0.1/secret.ics',
      'https://[::1]/secret.ics',
      'http://169.254.169.254/latest/meta-data/',
      'http://calendar.google.com/calendar/ical/test/basic.ics',
      'https://calendar.google.com/not-ical/page.html',
      'https://calendar.google.com.evil.com/calendar/ical/test/basic.ics',
      'https://www.google.com/url?q=http://127.0.0.1',
      'https://user:pass@calendar.google.com/calendar/ical/test/basic.ics',
      'https://calendar.google.com:8443/calendar/ical/test/basic.ics',
      'https://evil.example/calendar.ics',
    ];
    for (const target of blockedUrls) {
      const res = await postCal({ url: target });
      assert.equal(res.status, 400, `Expected 400 blocking SSRF URL: ${target}`);
    }

    // 5. 302 redirect pivot & upstream 500 blocked cleanly with 502
    const redirRes = await postCal({ url: 'https://calendar.google.com/calendar/ical/redirect/basic.ics' });
    assert.equal(redirRes.status, 502);
    assert.match((await redirRes.json()).error, /redirect/i);

    const errRes = await postCal({ url: 'https://calendar.google.com/calendar/ical/error/basic.ics' });
    assert.equal(errRes.status, 502);

    // 6. Oversized >2MB feed rejected with 413 (streaming byte cap)
    const hugeRes = await postCal({ url: 'https://calendar.google.com/calendar/ical/huge/basic.ics' });
    assert.equal(hugeRes.status, 413);
  });
});

test('Security hardening: dev server blocks path traversal, hides CF config files, and emits CSP & security headers', async () => {
  await withServer(async ({ baseUrl, port }) => {
    const trav1 = await sendRawHttp(port, 'GET /../package.json HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
    assert.match(trav1, /^HTTP\/1\.1 403 /);

    const trav2 = await sendRawHttp(port, 'GET /%2e%2e%2fserver/dev.mjs HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
    assert.match(trav2, /^HTTP\/1\.1 403 /);

    const badPct = await sendRawHttp(port, 'GET /%ZZ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
    assert.match(badPct, /^HTTP\/1\.1 400 /);

    // Cloudflare Pages control files are not downloadable as static assets (case-insensitive)
    assert.equal((await fetch(`${baseUrl}/_headers`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/_HEADERS`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/_routes.json`)).status, 404);

    // Unknown /api/* endpoints return 404 JSON (never SPA index.html)
    const missingApi = await fetch(`${baseUrl}/api/nonexistent`);
    assert.equal(missingApi.status, 404);
    assert.match(missingApi.headers.get('content-type') || '', /application\/json/);

    // HEAD works on static assets; POST is rejected with 405
    const headRes = await fetch(`${baseUrl}/`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(headRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(headRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(headRes.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
    assert.ok(headRes.headers.get('content-security-policy')?.includes('https://accounts.google.com/gsi/style'));

    const postStatic = await fetch(`${baseUrl}/styles.css`, { method: 'POST' });
    assert.equal(postStatic.status, 405);

    const missingAsset = await fetch(`${baseUrl}/does-not-exist.js`);
    assert.equal(missingAsset.status, 404);
    const spaFallback = await fetch(`${baseUrl}/unknown-route`);
    assert.equal(spaFallback.status, 200);
    assert.match(spaFallback.headers.get('content-type') || '', /text\/html/);
  });
});

test('DOM, Cloudflare edge config & PWA offline shell audit: _headers, _routes.json, SHELL_ASSETS, and 42 airline PNGs', async () => {
  // Verify Cloudflare Pages _headers and _routes.json are present and valid
  const headersFile = await fs.readFile(path.join(PUBLIC_DIR, '_headers'), 'utf8');
  assert.ok(headersFile.includes('Content-Security-Policy:'));
  assert.ok(headersFile.includes('https://accounts.google.com/gsi/style'));
  assert.ok(headersFile.includes('X-Frame-Options: DENY'));
  assert.ok(headersFile.includes('Referrer-Policy: strict-origin-when-cross-origin'));
  assert.ok(headersFile.includes('/sw.js'));
  assert.ok(headersFile.includes('must-revalidate'));

  const routesFile = JSON.parse(await fs.readFile(path.join(PUBLIC_DIR, '_routes.json'), 'utf8'));
  assert.deepEqual(routesFile.include, ['/api/*']);

  await withServer(async ({ baseUrl }) => {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();

    const requiredMarkers = [
      'apple-mobile-web-app-capable',
      'viewport-fit=cover',
      'name="referrer" content="strict-origin-when-cross-origin"',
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
      'data-testid="settings-hint-dot"',
      'data-testid="settings-hint-bubble"',
      'data-testid="settings-mode-pill"',
      'data-testid="settings-version-label"',
      'data-testid="btn-reload-app"',
      'data-testid="github-attribution"',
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

    const swSrc = await fs.readFile(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
    assert.ok(
      swSrc.includes(`'skyline-shell-${APP_SHELL_BUILD}'`),
      `sw.js SHELL_CACHE must stay synced with appVersion.js (${APP_SHELL_BUILD})`
    );
    const match = swSrc.match(/const SHELL_ASSETS = \[([\s\S]*?)\];/);
    assert.ok(match, 'Could not find SHELL_ASSETS in sw.js');
    const assetPaths = Array.from(match[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
    assert.ok(assetPaths.length >= 25);

    for (const assetPath of assetPaths) {
      const res = await fetch(`${baseUrl}${assetPath}`);
      assert.equal(res.status, 200, `SW shell asset failed (${res.status}): ${assetPath}`);
    }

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

test('Round 2 edge cache: PoP caches.default HIT preserves per-origin CORS isolation & BYOK bypass', async () => {
  const store = new Map();
  const fakeEdgeCache = {
    async match(req) {
      const key = typeof req === 'string' ? req : req.url;
      const entry = store.get(key);
      return entry ? entry.clone() : undefined;
    },
    async put(req, res) {
      const key = typeof req === 'string' ? req : req.url;
      store.set(key, res.clone());
    },
  };

  const prevCaches = globalThis.caches;
  globalThis.caches = { default: fakeEdgeCache };
  try {
    await withServer(
      async ({ baseUrl, calls }) => {
        // 1. First request from Origin A misses edge cache and populates active-zone key
        const r1 = await fetch(`${baseUrl}/api/airport-activity?iata=SFO`, {
          headers: { Origin: baseUrl },
        });
        assert.equal(r1.status, 200);
        assert.equal(r1.headers.get('access-control-allow-origin'), baseUrl);
        assert.equal(r1.headers.get('x-skyline-cache'), null);
        const savedKeys = Array.from(store.keys());
        assert.ok(
          savedKeys.some((k) => k.startsWith(`${baseUrl}/__cache/v1/airport-activity?iata=SFO`)),
          'PoP cache key must use active zone origin (not synthetic .internal TLD)'
        );
        const upstreamCallsAfterFirst = calls.length;

        // 2. Second request from Origin B hits PoP cache AND echoes Origin B (zero CORS poisoning!)
        const r2 = await fetch(`${baseUrl}/api/airport-activity?iata=SFO`, {
          headers: { Origin: 'https://partner.example' },
        });
        assert.equal(r2.status, 200);
        assert.equal(r2.headers.get('x-skyline-cache'), 'HIT');
        assert.equal(r2.headers.get('access-control-allow-origin'), 'https://partner.example');
        assert.equal(r2.headers.get('vary'), 'Origin');
        assert.equal(calls.length, upstreamCallsAfterFirst, 'Edge cache HIT must not call upstream');

        // 3. Keyless flight-lookup populates PoP cache; BYOK X-Airlabs-Key MUST bypass PoP cache
        const fl1 = await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24&preview=1`);
        assert.equal(fl1.status, 200);
        const flHit = await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24&preview=1`);
        assert.equal(flHit.headers.get('x-skyline-cache'), 'HIT');

        const byok = await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-24&preview=1`, {
          headers: { 'X-Airlabs-Key': 'TEST_KEY' },
        });
        assert.equal(byok.status, 200);
        assert.equal(byok.headers.get('x-skyline-cache'), null, 'BYOK request must bypass PoP cache');
        assert.equal(byok.headers.get('cache-control'), 'private, no-store');
        const byokJson = await byok.json();
        assert.equal(byokJson.sources.schedule, 'airlabs');
      },
      {
        ALLOWED_ORIGINS: 'https://partner.example',
        NOW_MS: Date.parse('2026-12-24T22:07:00Z'),
      }
    );
  } finally {
    globalThis.caches = prevCaches;
  }
});

test('Round 2 adsbClient: 429/503 circuit-breaker cooldown skips cooling provider & 404 negative route cache', async () => {
  clearAdsbCache();
  let lolCalls = 0;
  let fiCalls = 0;
  let routeCalls = 0;
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.adsb.lol/')) {
      lolCalls += 1;
      return new Response('Rate limited', { status: 429, headers: { 'Retry-After': '30' } });
    }
    if (u.startsWith('https://opendata.adsb.fi/')) {
      fiCalls += 1;
      return new Response(JSON.stringify({ aircraft: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.startsWith('https://api.adsbdb.com/')) {
      routeCalls += 1;
      return new Response(JSON.stringify({ response: 'unknown' }), { status: 404 });
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  // First call hits adsb.lol (429 -> enters cooldown) and fails over to adsb.fi
  const r1 = await fetchNearbyAircraft(37.62, -122.38, 25, mockFetch);
  assert.equal(r1.provider, 'adsb.fi');
  assert.equal(lolCalls, 1);
  assert.equal(fiCalls, 1);

  // Second call for a DIFFERENT airport must skip adsb.lol completely while cooling down
  const r2 = await fetchNearbyAircraft(40.64, -73.78, 25, mockFetch);
  assert.equal(r2.provider, 'adsb.fi');
  assert.equal(lolCalls, 1, 'adsb.lol must stay skipped during 429 cooldown');
  assert.equal(fiCalls, 2);

  // 404 route negative cache prevents repeated misses for the same callsign
  assert.equal(await fetchRouteByCallsigns(['ZZZ999'], mockFetch), null);
  assert.equal(await fetchRouteByCallsigns(['ZZZ999'], mockFetch), null);
  assert.equal(routeCalls, 1, '404 route miss must be negative-cached');

  // OpenSky Network 3rd keyless fallback activates when both adsb.lol and adsb.fi fail
  clearAdsbCache();
  const openskyFallbackFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.adsb.lol/') || u.startsWith('https://opendata.adsb.fi/')) {
      return new Response('Rate limited', { status: 429 });
    }
    if (u.startsWith('https://opensky-network.org/api/states/all')) {
      return new Response(
        JSON.stringify({
          states: [
            ['a19470', 'UAL1947 ', 'US', 0, 0, -122.361, 37.638, 450, false, 95, 15, 11.4, null, 460, '1200'],
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected URL: ${u}`);
  };
  const osRes = await fetchNearbyAircraft(37.62, -122.38, 25, openskyFallbackFetch);
  assert.equal(osRes.provider, 'opensky-network.org');
  assert.equal(osRes.aircraft.length, 1);
  assert.equal(osRes.aircraft[0].flight, 'UAL1947');
  assert.ok(osRes.aircraft[0].alt_baro > 1400 && osRes.aircraft[0].alt_baro < 1600);

  // Proactive low-quota cooldown: when adsb.lol reports X-RateLimit-Remaining <= 25, next airport routes straight to adsb.fi
  clearAdsbCache();
  let lowQuotaLolCalls = 0;
  let lowQuotaFiCalls = 0;
  const lowQuotaFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.adsb.lol/')) {
      lowQuotaLolCalls += 1;
      return new Response(JSON.stringify({ ac: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-RateLimit-Remaining': '12' },
      });
    }
    if (u.startsWith('https://opendata.adsb.fi/')) {
      lowQuotaFiCalls += 1;
      return new Response(JSON.stringify({ aircraft: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected URL: ${u}`);
  };
  const lq1 = await fetchNearbyAircraft(37.62, -122.38, 25, lowQuotaFetch);
  assert.equal(lq1.provider, 'adsb.lol');
  const lq2 = await fetchNearbyAircraft(40.64, -73.78, 25, lowQuotaFetch);
  assert.equal(lq2.provider, 'adsb.fi');
  assert.equal(lowQuotaLolCalls, 1, 'Low-quota adsb.lol must proactively cool down before hitting 429');
  assert.equal(lowQuotaFiCalls, 1);
});

test('Round 2 calendar-ics: multi-chunk stream cap, bad Content-Type, JSON array, timeout, and iCloud shards', async () => {
  const customFetch = createMockFetch({
    customHandler: async (u) => {
      if (u === 'https://p42-caldav.icloud.com/published/2/test') {
        return new Response(
          [
            'BEGIN:VCALENDAR',
            'BEGIN:VEVENT',
            'UID:ic1',
            'SUMMARY:Flight JL01 SFO -> HND',
            'DTSTART:20261224T204000Z',
            'DTEND:20261225T081500Z',
            'END:VEVENT',
            'END:VCALENDAR',
          ].join('\r\n'),
          { status: 200, headers: { 'Content-Type': 'text/calendar; charset=utf-8' } }
        );
      }
      if (u === 'https://calendar.google.com/calendar/ical/html/basic.ics') {
        return new Response('<html>Sign in</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      if (u === 'https://calendar.google.com/calendar/ical/stream-huge/basic.ics') {
        let chunksSent = 0;
        const stream = new ReadableStream({
          pull(controller) {
            chunksSent += 1;
            if (chunksSent > 30) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(100_000).fill(65));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/calendar' },
        });
      }
      if (u === 'https://calendar.google.com/calendar/ical/timeout/basic.ics') {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      return null;
    },
  });

  await withServer(
    async ({ baseUrl }) => {
      const postCal = (body) =>
        fetch(`${baseUrl}/api/calendar-ics`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

      // Valid Apple iCloud shard host is allowed
      const icloudRes = await postCal({
        url: 'https://p42-caldav.icloud.com/published/2/test',
        includePast: true,
      });
      assert.equal(icloudRes.status, 200);
      const icloudJson = await icloudRes.json();
      assert.equal(icloudJson.count, 1);
      assert.equal(icloudJson.flights[0].flightCode, 'JL1');

      // JSON array body rejected with 400
      assert.equal((await postCal([])).status, 400);

      // HTML response (e.g. Google login page) rejected with 502
      const htmlRes = await postCal({ url: 'https://calendar.google.com/calendar/ical/html/basic.ics' });
      assert.equal(htmlRes.status, 502);
      assert.match((await htmlRes.json()).error, /iCalendar/i);

      // Multi-chunk streaming overflow without Content-Length rejected with 413
      const streamHugeRes = await postCal({
        url: 'https://calendar.google.com/calendar/ical/stream-huge/basic.ics',
      });
      assert.equal(streamHugeRes.status, 413);

      // Timeout AbortError mapped cleanly to 502
      const timeoutRes = await postCal({
        url: 'https://calendar.google.com/calendar/ical/timeout/basic.ics',
      });
      assert.equal(timeoutRes.status, 502);
      assert.match((await timeoutRes.json()).error, /timed out/i);
    },
    { FETCH_FN: customFetch }
  );
});

test('API contract: /api/destination-weather validates IATA, normalizes Open-Meteo, caches in PoP, and handles outages', async () => {
  await withServer(async ({ baseUrl }) => {
    // 400 invalid code & 404 unknown code
    assert.equal((await fetch(`${baseUrl}/api/destination-weather?iata=123`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/destination-weather?iata=ZZZ`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/destination-weather?iata=HND`, { method: 'POST' })).status, 405);

    // 200 valid HND destination weather
    const res = await fetch(`${baseUrl}/api/destination-weather?iata=HND`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /max-age=600/);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.weather.iata, 'HND');
    assert.equal(json.weather.provider, 'open-meteo');
    assert.equal(json.weather.current.tempC, 11);
    assert.equal(json.weather.hourly.length, 3);
    assert.equal(json.weather.sunsets[0], '2026-12-25T16:36');

    // Cross-origin rejected with 403
    const evil = await fetch(`${baseUrl}/api/destination-weather?iata=HND`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evil.status, 403);
  });

  // Upstream outage returns clean 503
  await withServer(
    async ({ baseUrl }) => {
      const res = await fetch(`${baseUrl}/api/destination-weather?iata=EWR`);
      assert.equal(res.status, 503);
      const json = await res.json();
      assert.equal(json.ok, false);
    },
    {
      FETCH_FN: async () => {
        throw new Error('Upstream offline');
      },
    }
  );
});

test('API contract: /api/flight-lookup rejects stale landed inbound leg (DL2006 at SFO) and recovers outbound leg via /v9/schedules', async () => {
  // Case 1: /v9/flight returns prior landed MSP->SFO, /v9/schedules returns active SFO->MSP
  await withServer(
    async ({ baseUrl }) => {
      const res = await fetch(
        `${baseUrl}/api/flight-lookup?code=DL2006&airport=SFO&phase=taking_off&preview=1`,
        { headers: { 'X-Airlabs-Key': 'PERSONAL_KEY' } }
      );
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.flight.origin.iata, 'SFO');
      assert.equal(json.flight.destination.iata, 'MSP');
      assert.equal(json.flight.schedule.status, 'active');
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (u, _init, parsed) => {
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/flight') {
            return new Response(
              JSON.stringify({
                response: {
                  status: 'landed',
                  dep_iata: 'MSP',
                  arr_iata: 'SFO',
                  dep_time_utc: '2026-12-25 14:00',
                  arr_time_utc: '2026-12-25 18:10',
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/schedules') {
            assert.equal(parsed.searchParams.get('dep_iata'), 'SFO');
            return new Response(
              JSON.stringify({
                response: [
                  {
                    status: 'active',
                    dep_iata: 'SFO',
                    arr_iata: 'MSP',
                    dep_terminal: '1',
                    dep_gate: 'B14',
                    dep_time_utc: '2026-12-25 20:15',
                    arr_time_utc: '2026-12-26 00:05',
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return null;
        },
      }),
    }
  );

  // Case 2: /v9/flight returns landed MSP->SFO and /v9/schedules has no outbound match -> strip stale schedule & anchor origin=SFO
  await withServer(
    async ({ baseUrl }) => {
      const res = await fetch(
        `${baseUrl}/api/flight-lookup?code=DL2006&airport=SFO&phase=taking_off&preview=1`,
        { headers: { 'X-Airlabs-Key': 'PERSONAL_KEY' } }
      );
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.flight.origin.iata, 'SFO');
      assert.equal(json.flight.destination, null);
      assert.equal(json.flight.schedule, null);
      assert.equal(json.flight.departureIso, null);
      assert.equal(json.flight.arrivalIso, null);
      assert.match(json.flight.routeNote, /prior landed leg/i);
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/flight') {
            return new Response(
              JSON.stringify({
                response: { status: 'landed', dep_iata: 'MSP', arr_iata: 'SFO' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/schedules') {
            return new Response(JSON.stringify({ response: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return null;
        },
      }),
    }
  );
});

test('API contract: KE24 queries padded callsign (KAL24,KAL024) in 1 ADS-B request & falls back to AirLabs livePosition', async () => {
  // Case 1: adsb.lol returns 429 -> adsb.fi is called ONCE with comma-separated KAL24,KAL024 and finds KAL024
  let adsbFiHits = 0;
  let adsbFiPath = '';
  clearAdsbCache();
  await withServer(
    async ({ baseUrl }) => {
      const res = await fetch(`${baseUrl}/api/flight-lookup?code=KE24`);
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(adsbFiHits, 1, 'adsb.fi must be called exactly once with comma-separated callsigns');
      assert.equal(adsbFiPath, '/api/v2/callsign/KAL24,KAL024');
      assert.equal(json.flight.liveAdsb.callsign, 'KAL024');
      assert.equal(json.flight.liveAdsb.registration, 'HL8572');
      assert.equal(json.flight.liveAdsb.altFt, 29350);
      assert.equal(json.sources.live, 'adsb.fi');
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://api.adsb.lol' && parsed.pathname.startsWith('/v2/callsign/')) {
            return new Response('Rate limited', { status: 429 });
          }
          if (parsed.origin === 'https://opendata.adsb.fi' && parsed.pathname.startsWith('/api/v2/callsign/')) {
            adsbFiHits += 1;
            adsbFiPath = parsed.pathname;
            return new Response(
              JSON.stringify({
                ac: [
                  {
                    hex: '71c572',
                    flight: 'KAL024  ',
                    r: 'HL8572',
                    t: 'B78X',
                    lat: 41.2,
                    lon: -130.5,
                    alt_baro: 29350,
                    gs: 422,
                    track: 320,
                    baro_rate: 700,
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return null;
        },
      }),
    }
  );

  // Case 2: Free ADS-B unavailable -> AirLabs /v9/flight live lat/lng populates flight.liveAdsb cleanly
  clearAdsbCache();
  await withServer(
    async ({ baseUrl }) => {
      const res = await fetch(`${baseUrl}/api/flight-lookup?code=KE24`, {
        headers: { 'X-Airlabs-Key': 'PERSONAL_KEY' },
      });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.flight.origin.iata, 'SFO');
      assert.equal(json.flight.destination.iata, 'ICN');
      assert.equal(json.flight.liveAdsb.provider, 'airlabs');
      assert.equal(json.flight.liveAdsb.lat, 42.15);
      assert.equal(json.flight.liveAdsb.lon, -132.4);
      assert.ok(json.flight.liveAdsb.altFt > 30000);
      assert.equal(json.sources.live, 'airlabs');
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (
            (parsed.origin === 'https://api.adsb.lol' || parsed.origin === 'https://opendata.adsb.fi') &&
            parsed.pathname.includes('/callsign/')
          ) {
            return new Response('Rate limited', { status: 429 });
          }
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/flight') {
            return new Response(
              JSON.stringify({
                response: {
                  status: 'en-route',
                  flight_iata: 'KE24',
                  flight_icao: 'KAL024',
                  dep_iata: 'SFO',
                  arr_iata: 'ICN',
                  reg_number: 'HL8572',
                  aircraft_icao: 'B78X',
                  lat: 42.15,
                  lng: -132.4,
                  alt: 9750,
                  speed: 780,
                  dir: 318,
                  v_speed: 3.5,
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return null;
        },
      }),
    }
  );
});

test('API contract (QA-002): matchesLiveContext accepts landed taxi-in arrival & airport-activity persists recentArrivals', async () => {
  // 1. AirLabs /v9/flight returning status:"landed" BOS->SFO for phase=taxiing MUST be accepted without fallback /v9/schedules call
  let scheduleFallbackCalls = 0;
  await withServer(
    async ({ baseUrl }) => {
      const res = await fetch(
        `${baseUrl}/api/flight-lookup?code=UA2400&airport=SFO&phase=taxiing&preview=1`,
        { headers: { 'X-Airlabs-Key': 'PERSONAL_KEY' } }
      );
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(scheduleFallbackCalls, 0, 'Landed taxi-in arrival (BOS->SFO) must be accepted without /v9/schedules fallback');
      assert.equal(json.flight.origin.iata, 'BOS');
      assert.equal(json.flight.destination.iata, 'SFO');
      assert.equal(json.flight.schedule.status, 'landed');
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/flight') {
            return new Response(
              JSON.stringify({
                response: {
                  status: 'landed',
                  dep_iata: 'BOS',
                  arr_iata: 'SFO',
                  dep_time_utc: '2026-12-25 14:00',
                  arr_time_utc: '2026-12-25 20:10',
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/schedules') {
            scheduleFallbackCalls += 1;
            return new Response(JSON.stringify({ response: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return null;
        },
      }),
    }
  );

  // 2. Stale landed departure (SFO->EWR) while taxiing at SFO is still rejected & falls back to /v9/schedules
  scheduleFallbackCalls = 0;
  await withServer(
    async ({ baseUrl }) => {
      const res = await fetch(
        `${baseUrl}/api/flight-lookup?code=UA999&airport=SFO&phase=taxiing&preview=1`,
        { headers: { 'X-Airlabs-Key': 'PERSONAL_KEY' } }
      );
      assert.equal(res.status, 200);
      assert.equal(scheduleFallbackCalls, 1, 'Stale landed departure (SFO->EWR) must trigger /v9/schedules fallback');
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/flight') {
            return new Response(
              JSON.stringify({
                response: { status: 'landed', dep_iata: 'SFO', arr_iata: 'EWR' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/schedules') {
            scheduleFallbackCalls += 1;
            return new Response(
              JSON.stringify({
                response: [{ status: 'scheduled', dep_iata: 'SFO', arr_iata: 'EWR' }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return null;
        },
      }),
    }
  );

  // 3. Server-side recentArrivals tracks approaching aircraft across touchdown so fresh reloads never put them in DEP
  let phaseStep = 1;
  clearAdsbCache();
  clearRecentArrivalsCache();
  await withServer(
    async ({ baseUrl }) => {
      const poll1 = await (await fetch(`${baseUrl}/api/airport-activity?iata=SFO`)).json();
      assert.equal(poll1.approaching.some((a) => a.hex === 'ac7610'), true);
      assert.ok(poll1.recentArrivals.ACA761, 'Poll 1 must return ACA761 in recentArrivals');

      // Simulate cache expiry before next upstream snapshot where AC761 has touched down and is taxiing at 9 kt
      phaseStep = 2;
      clearAdsbCache();
      const poll2 = await (await fetch(`${baseUrl}/api/airport-activity?iata=SFO`)).json();
      assert.equal(
        poll2.taxiing.some((a) => a.hex === 'ac7610'),
        false,
        'Recently approaching AC761 taxiing at 9 kt must NOT re-enter taxiing/DEP'
      );
      const arrived = poll2.ground.find((a) => a.hex === 'ac7610');
      assert.ok(arrived, 'AC761 must be reclassified to ground');
      assert.equal(arrived.isArrivingTaxi, true);

      // BYOK AirLabs request must NOT leak into or mutate shared recentArrivals
      const byokRes = await (
        await fetch(`${baseUrl}/api/airport-activity?iata=SFO&provider=airlabs`, {
          headers: { 'X-Airlabs-Key': 'TEST_KEY' },
        })
      ).json();
      assert.deepEqual(byokRes.recentArrivals, {});
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://api.adsb.lol' && parsed.pathname.startsWith('/v2/lat/37.6213/')) {
            const ac =
              phaseStep === 1
                ? [
                    { hex: 'ac7610', flight: 'ACA761  ', lat: 37.595, lon: -122.305, alt_baro: 1200, baro_rate: -700, gs: 145, track: 299, t: 'B789', category: 'A5' },
                  ]
                : [
                    { hex: 'ac7610', flight: 'ACA761  ', lat: 37.6205, lon: -122.392, alt_baro: 'ground', gs: 9, true_heading: 165, t: 'B789', category: 'A5' },
                  ];
            return new Response(JSON.stringify({ ac }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return null;
        },
      }),
    }
  );
});

test('API contract (QA-003): /api/flight-lookup rejects stale OAK routes for SFO short-final and parked aircraft', async () => {
  clearAdsbCache();
  await withServer(
    async ({ baseUrl }) => {
      // WN2936 on short final to SFO RWY 28L with stale adsbdb LAS -> OAK
      const arrRes = await (
        await fetch(`${baseUrl}/api/flight-lookup?code=WN2936&date=2026-12-25&airport=SFO&phase=approaching`)
      ).json();
      assert.equal(arrRes.flight.routeStatus, 'stale_rejected');
      assert.equal(arrRes.flight.rejectedRoute, 'LAS → OAK');
      assert.equal(arrRes.flight.origin, null);
      assert.equal(arrRes.flight.destination.iata, 'SFO');

      // WN3547 parked at SFO gate with stale adsbdb OAK -> BUR
      const gndRes = await (
        await fetch(`${baseUrl}/api/flight-lookup?code=WN3547&date=2026-12-25&airport=SFO&phase=ground`)
      ).json();
      assert.equal(gndRes.flight.routeStatus, 'stale_rejected');
      assert.equal(gndRes.flight.rejectedRoute, 'OAK → BUR');
      assert.equal(gndRes.flight.origin.iata, 'SFO');
      assert.equal(gndRes.flight.destination, null);
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://api.adsbdb.com' && parsed.pathname.includes('SWA2936')) {
            return new Response(
              JSON.stringify({
                response: {
                  flightroute: {
                    airline: { name: 'Southwest Airlines' },
                    origin: { iata_code: 'LAS', icao_code: 'KLAS', name: 'Harry Reid', municipality: 'Las Vegas', country_iso_name: 'US', latitude: 36.084, longitude: -115.1537 },
                    destination: { iata_code: 'OAK', icao_code: 'KOAK', name: 'Oakland International', municipality: 'Oakland', country_iso_name: 'US', latitude: 37.7213, longitude: -122.2208 },
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://api.adsb.lol' && parsed.pathname.includes('SWA2936')) {
            return new Response(
              JSON.stringify({
                ac: [{ hex: 'a29360', flight: 'SWA2936 ', lat: 37.612, lon: -122.357, alt_baro: 575, baro_rate: -700, gs: 138, track: 284, t: 'B737', category: 'A3' }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://api.adsbdb.com' && parsed.pathname.includes('SWA3547')) {
            return new Response(
              JSON.stringify({
                response: {
                  flightroute: {
                    airline: { name: 'Southwest Airlines' },
                    origin: { iata_code: 'OAK', icao_code: 'KOAK', name: 'Oakland International', municipality: 'Oakland', country_iso_name: 'US', latitude: 37.7213, longitude: -122.2208 },
                    destination: { iata_code: 'BUR', icao_code: 'KBUR', name: 'Hollywood Burbank', municipality: 'Burbank', country_iso_name: 'US', latitude: 34.2007, longitude: -118.3585 },
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://api.adsb.lol' && parsed.pathname.includes('SWA3547')) {
            return new Response(
              JSON.stringify({
                ac: [{ hex: 'a35470', flight: 'SWA3547 ', lat: 37.616, lon: -122.386, alt_baro: 'ground', baro_rate: 0, gs: 0, track: 90, t: 'B737', category: 'A3' }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return null;
        },
      }),
    }
  );
});

test('API contract (QA-004): future-dated flight lookup skips AirLabs /v9/flight and ADS-B while allowing date-scoped AviationStack', async () => {
  clearAdsbCache();
  const nowMs = Date.parse('2026-12-26T06:13:53Z');
  let airlabsCalls = 0;
  let adsbCallsignCalls = 0;
  let aviationstackDateSeen = null;

  await withServer(
    async ({ baseUrl }) => {
      // 1. Far-future AA1430 (2027-01-15) with AirLabs key + radar context must skip ADS-B and AirLabs
      const farRes = await (
        await fetch(
          `${baseUrl}/api/flight-lookup?code=AA1430&date=2027-01-15&airport=SFO&phase=taking_off`,
          { headers: { 'X-Airlabs-Key': 'TEST_KEY' } }
        )
      ).json();
      assert.equal(adsbCallsignCalls, 0, 'Future date must skip live ADS-B callsign fetch');
      assert.equal(airlabsCalls, 0, 'Future date must skip AirLabs /v9/flight and /v9/schedules');
      assert.equal(farRes.flight.liveAdsb, null);
      assert.equal(farRes.flight.schedule, null);
      assert.equal(farRes.sources.live, null);
      assert.equal(farRes.sources.schedule, null);

      // 2. Near-future DL400 (2026-12-28, >36h away) must also skip AirLabs /v9/flight
      const nearRes = await (
        await fetch(`${baseUrl}/api/flight-lookup?code=DL400&date=2026-12-28`, {
          headers: { 'X-Airlabs-Key': 'TEST_KEY' },
        })
      ).json();
      assert.equal(airlabsCalls, 0, '2026-12-28 (>36h away) must skip AirLabs /v9/flight');
      assert.equal(nearRes.flight.schedule, null);
      assert.equal(nearRes.flight.liveAdsb, null);

      // 3. Future UA1947 with BOTH AirLabs and AviationStack keys skips AirLabs and uses date-scoped AviationStack
      const avRes = await (
        await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2027-01-15`, {
          headers: { 'X-Airlabs-Key': 'TEST_KEY', 'X-Aviationstack-Key': 'AV_KEY' },
        })
      ).json();
      assert.equal(airlabsCalls, 0);
      assert.equal(aviationstackDateSeen, '2027-01-15');
      assert.equal(avRes.sources.schedule, 'aviationstack');
      assert.equal(avRes.flight.liveAdsb, null);

      // 4. Control: same-day flight (2026-12-25) still queries AirLabs /v9/flight
      const todayRes = await (
        await fetch(`${baseUrl}/api/flight-lookup?code=UA1947&date=2026-12-25`, {
          headers: { 'X-Airlabs-Key': 'TEST_KEY' },
        })
      ).json();
      assert.equal(airlabsCalls, 1, 'Same-day flight must still query AirLabs /v9/flight');
      assert.equal(todayRes.sources.schedule, 'airlabs');
    },
    {
      NOW_MS: nowMs,
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.pathname.includes('/callsign/') && parsed.origin !== 'https://api.adsbdb.com') {
            adsbCallsignCalls += 1;
          }
          if (parsed.origin === 'https://airlabs.co') {
            airlabsCalls += 1;
          }
          if (parsed.origin === 'https://api.aviationstack.com') {
            aviationstackDateSeen = parsed.searchParams.get('flight_date');
          }
          return null;
        },
      }),
    }
  );
});

test('API contract (QA-007): /api/flight-lookup with preview=1 anchors SFO for taxiing/ground WN3296 when stale BWI->PVD route is rejected', async () => {
  clearAdsbCache();
  let adsbCallsignCalls = 0;
  await withServer(
    async ({ baseUrl }) => {
      for (const phase of ['taxiing', 'ground']) {
        const res = await (
          await fetch(
            `${baseUrl}/api/flight-lookup?code=WN3296&date=2026-12-25&airport=SFO&phase=${phase}&preview=1`
          )
        ).json();
        assert.equal(res.flight.routeStatus, 'stale_rejected', `Expected stale_rejected for phase=${phase}`);
        assert.equal(res.flight.rejectedRoute, 'BWI → PVD');
        assert.equal(res.flight.origin?.iata, 'SFO', `Expected SFO origin anchored for phase=${phase} with preview=1`);
        assert.equal(res.flight.origin?.city, 'San Francisco');
        assert.equal(res.flight.destination, null);
        assert.equal(res.flight.liveAdsb, null);
      }
      assert.equal(adsbCallsignCalls, 0, 'preview=1 must skip live ADS-B callsign fetch');
    },
    {
      NOW_MS: Date.parse('2026-12-25T22:00:00Z'),
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.pathname.includes('/callsign/') && parsed.origin !== 'https://api.adsbdb.com') {
            adsbCallsignCalls += 1;
          }
          if (parsed.origin === 'https://api.adsbdb.com' && parsed.pathname.includes('SWA3296')) {
            return new Response(
              JSON.stringify({
                response: {
                  flightroute: {
                    airline: { name: 'Southwest Airlines' },
                    origin: {
                      iata_code: 'BWI',
                      icao_code: 'KBWI',
                      name: 'Baltimore/Washington',
                      municipality: 'Baltimore',
                      country_iso_name: 'US',
                      latitude: 39.1754,
                      longitude: -76.6683,
                    },
                    destination: {
                      iata_code: 'PVD',
                      icao_code: 'KPVD',
                      name: 'Rhode Island T. F. Green',
                      municipality: 'Providence',
                      country_iso_name: 'US',
                      latitude: 41.724,
                      longitude: -71.4282,
                    },
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return null;
        },
      }),
    }
  );
});

test('API contract (QA-014): /api/flight-lookup with holdingShort=1 rejects stale inbound adsbdb & landed AirLabs legs without colliding with taxi-in arrivals', async () => {
  clearAdsbCache();
  let scheduleFallbackCalls = 0;

  await withServer(
    async ({ baseUrl }) => {
      // 1. Keyless preview=1 with holdingShort=1 rejects stale NRT->SFO static adsbdb route and anchors SFO origin
      const ua2837 = await (
        await fetch(
          `${baseUrl}/api/flight-lookup?code=UA2837&date=2026-12-26&airport=SFO&phase=taxiing&holdingShort=1&preview=1`
        )
      ).json();
      assert.equal(ua2837.flight.routeStatus, 'stale_rejected');
      assert.equal(ua2837.flight.rejectedRoute, 'NRT → SFO');
      assert.equal(ua2837.flight.origin?.iata, 'SFO');
      assert.equal(ua2837.flight.destination, null);

      // 2. With AirLabs key, holdingShort=1 rejects stale landed ORD->SFO leg and recovers outbound SFO->DEN from /v9/schedules
      const ua2080 = await (
        await fetch(
          `${baseUrl}/api/flight-lookup?code=UA2080&date=2026-12-26&airport=SFO&phase=taxiing&holdingShort=1&preview=1`,
          { headers: { 'X-Airlabs-Key': 'PERSONAL_KEY' } }
        )
      ).json();
      assert.equal(scheduleFallbackCalls, 1, 'holdingShort=1 must trigger /v9/schedules?dep_iata=SFO fallback');
      assert.equal(ua2080.flight.routeStatus, 'live_schedule');
      assert.equal(ua2080.flight.origin?.iata, 'SFO');
      assert.equal(ua2080.flight.destination?.iata, 'DEN');

      // 3. Non-holdingShort taxiing arrival (QA-002) still resolves BOS->SFO live_schedule without extra fallback
      const ua2400 = await (
        await fetch(
          `${baseUrl}/api/flight-lookup?code=UA2400&date=2026-12-26&airport=SFO&phase=taxiing&preview=1`,
          { headers: { 'X-Airlabs-Key': 'PERSONAL_KEY' } }
        )
      ).json();
      assert.equal(scheduleFallbackCalls, 1, 'Regular taxi-in arrival must not trigger extra fallback');
      assert.equal(ua2400.flight.routeStatus, 'live_schedule');
      assert.equal(ua2400.flight.origin?.iata, 'BOS');
      assert.equal(ua2400.flight.destination?.iata, 'SFO');
    },
    {
      NOW_MS: Date.parse('2026-12-26T19:00:00Z'),
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://api.adsbdb.com' && parsed.pathname.includes('UAL2837')) {
            return new Response(
              JSON.stringify({
                response: {
                  flightroute: {
                    airline: { name: 'United Airlines' },
                    origin: { iata_code: 'NRT', icao_code: 'RJAA', name: 'Narita', municipality: 'Tokyo', country_iso_name: 'JP', latitude: 35.7647, longitude: 140.3864 },
                    destination: { iata_code: 'SFO', icao_code: 'KSFO', name: 'San Francisco', municipality: 'San Francisco', country_iso_name: 'US', latitude: 37.6213, longitude: -122.379 },
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/flight') {
            if (parsed.searchParams.get('flight_iata') === 'UA2080') {
              return new Response(
                JSON.stringify({ response: { status: 'landed', dep_iata: 'ORD', arr_iata: 'SFO' } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
            if (parsed.searchParams.get('flight_iata') === 'UA2400') {
              return new Response(
                JSON.stringify({ response: { status: 'landed', dep_iata: 'BOS', arr_iata: 'SFO' } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
          }
          if (parsed.origin === 'https://airlabs.co' && parsed.pathname === '/api/v9/schedules') {
            scheduleFallbackCalls += 1;
            assert.equal(parsed.searchParams.get('dep_iata'), 'SFO');
            return new Response(
              JSON.stringify({ response: [{ status: 'scheduled', dep_iata: 'SFO', arr_iata: 'DEN' }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return null;
        },
      }),
    }
  );
});

test('QA-018: /api/destination-weather serves SAL/GUA spokes and accepts validated lat/lon fallback for unmapped IATA', async () => {
  await withServer(async ({ baseUrl, calls }) => {
    // 1. Newly cataloged Central America spokes SAL and GUA return HTTP 200 without lat/lon params
    const salRes = await fetch(`${baseUrl}/api/destination-weather?iata=SAL`);
    assert.equal(salRes.status, 200);
    const salJson = await salRes.json();
    assert.equal(salJson.ok, true);
    assert.equal(salJson.weather.iata, 'SAL');

    const guaRes = await fetch(`${baseUrl}/api/destination-weather?iata=GUA`);
    assert.equal(guaRes.status, 200);
    const guaJson = await guaRes.json();
    assert.equal(guaJson.ok, true);
    assert.equal(guaJson.weather.iata, 'GUA');

    // 2. Unmapped IATA without coords still returns 404
    assert.equal((await fetch(`${baseUrl}/api/destination-weather?iata=ZZZ`)).status, 404);

    // 3. Invalid fallback coords return 400
    assert.equal((await fetch(`${baseUrl}/api/destination-weather?iata=ZZZ&lat=91&lon=0`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/destination-weather?iata=ZZZ&lat=13.44`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/destination-weather?iata=ZZZ&lat=abc&lon=-89.0`)).status, 400);

    // 4. Valid fallback coords for unmapped IATA return 200 and pass coords to Open-Meteo
    const beforeCalls = calls.length;
    const zzzRes1 = await fetch(`${baseUrl}/api/destination-weather?iata=ZZZ&lat=16.3168&lon=-86.5230`);
    assert.equal(zzzRes1.status, 200);
    const zzzJson1 = await zzzRes1.json();
    assert.equal(zzzJson1.ok, true);
    assert.equal(zzzJson1.weather.iata, 'ZZZ');
    const firstWxUrl = calls.slice(beforeCalls).find((c) => c.url.includes('open-meteo.com'))?.url || '';
    assert.ok(firstWxUrl.includes('latitude=16.3168'), `Expected lat in ${firstWxUrl}`);
    assert.ok(firstWxUrl.includes('longitude=-86.5230'), `Expected lon in ${firstWxUrl}`);

    // 5. Distinct coords for the same unmapped code never collide in cache key
    const beforeSecond = calls.length;
    const zzzRes2 = await fetch(`${baseUrl}/api/destination-weather?iata=ZZZ&lat=35.5494&lon=139.7798`);
    assert.equal(zzzRes2.status, 200);
    const secondWxUrl = calls.slice(beforeSecond).find((c) => c.url.includes('open-meteo.com'))?.url || '';
    assert.ok(secondWxUrl.includes('latitude=35.5494'), `Expected second lat in ${secondWxUrl}`);
  });
});

test('API contract (QA-020): /api/flight-lookup resolves Eurocontrol alphanumeric callsigns via adsbdb.com for both ICAO and IATA inputs', async () => {
  const adsbdbLookups = [];
  await withServer(
    async ({ baseUrl }) => {
      for (const code of ['AFR23QF', 'AF23QF', 'EJU72TJ', 'EC72TJ', 'SJO445']) {
        const res = await fetch(`${baseUrl}/api/flight-lookup?code=${code}&date=2026-12-26&preview=1`);
        assert.equal(res.status, 200, `Expected 200 for ${code}`);
        const json = await res.json();
        assert.equal(json.ok, true);
        if (code.startsWith('AF')) {
          assert.equal(json.flight.icaoCode, 'AFR23QF');
          assert.equal(json.flight.origin?.iata, 'CDG');
          assert.equal(json.flight.destination?.iata, 'LHR');
        } else if (code.startsWith('EJ') || code.startsWith('EC')) {
          assert.equal(json.flight.icaoCode, 'EJU72TJ');
          assert.equal(json.flight.airlineName, 'easyJet Europe');
          assert.equal(json.flight.origin?.iata, 'CDG');
        } else {
          assert.equal(json.flight.icaoCode, 'SJO445');
          assert.equal(json.flight.airlineName, 'Spring Airlines Japan');
        }
      }
      assert.ok(adsbdbLookups.some((p) => p.endsWith('/AFR23QF')));
      assert.ok(adsbdbLookups.some((p) => p.endsWith('/EJU72TJ')));
      assert.ok(adsbdbLookups.some((p) => p.endsWith('/SJO445')));

      // Registration callsigns still return 400
      assert.equal((await fetch(`${baseUrl}/api/flight-lookup?code=N172SP&preview=1`)).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/flight-lookup?code=EI-EBA&preview=1`)).status, 400);
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://api.adsbdb.com') {
            adsbdbLookups.push(parsed.pathname);
            if (parsed.pathname.endsWith('/AFR23QF') || parsed.pathname.endsWith('/EJU72TJ')) {
              return new Response(
                JSON.stringify({
                  response: {
                    flightroute: {
                      callsign: parsed.pathname.split('/').pop(),
                      origin: {
                        iata_code: 'CDG',
                        icao_code: 'LFPG',
                        name: 'Paris Charles de Gaulle',
                        municipality: 'Paris',
                        country_iso_name: 'FR',
                        latitude: 49.0097,
                        longitude: 2.5479,
                      },
                      destination: {
                        iata_code: 'LHR',
                        icao_code: 'EGLL',
                        name: 'London Heathrow',
                        municipality: 'London',
                        country_iso_name: 'GB',
                        latitude: 51.47,
                        longitude: -0.4543,
                      },
                    },
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
            return new Response(JSON.stringify({ response: 'unknown callsign' }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return null;
        },
      }),
    }
  );
});

test('API contract (QA-030): /api/airport-activity and /api/destination-weather support African hubs and high-elevation AGL', async () => {
  await withServer(
    async ({ baseUrl }) => {
      const actRes = await fetch(`${baseUrl}/api/airport-activity?iata=JNB`);
      assert.equal(actRes.status, 200, 'Expected 200 for /api/airport-activity?iata=JNB');
      const actJson = await actRes.json();
      assert.equal(actJson.ok, true);
      assert.equal(actJson.airport.iata, 'JNB');
      assert.equal(actJson.airport.elevationFt, 5558);
      assert.equal(actJson.takingOff.length, 1, 'JNB liftoff at 6,650 ft MSL (1,092 ft AGL) must classify as takingOff');
      assert.equal(actJson.approaching.length, 1, 'JNB approach at 6,400 ft MSL (842 ft AGL) must classify as approaching');

      const wxRes = await fetch(`${baseUrl}/api/destination-weather?iata=JNB`);
      assert.equal(wxRes.status, 200, 'Expected 200 for /api/destination-weather?iata=JNB');
      const wxJson = await wxRes.json();
      assert.equal(wxJson.ok, true);
      assert.equal(wxJson.weather.iata, 'JNB');

      for (const code of ['CPT', 'CAI', 'ADD', 'NBO', 'HLA']) {
        const res = await fetch(`${baseUrl}/api/destination-weather?iata=${code}`);
        assert.equal(res.status, 200, `Expected 200 for /api/destination-weather?iata=${code}`);
      }
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://api.adsb.lol') {
            return new Response(
              JSON.stringify({
                ac: [
                  {
                    hex: '00a001',
                    flight: 'SAA204  ',
                    lat: -26.105,
                    lon: 28.255,
                    alt_baro: 6650,
                    baro_rate: 1700,
                    gs: 185,
                    track: 20,
                    category: 'A3',
                  },
                  {
                    hex: '00a002',
                    flight: 'ETH809  ',
                    lat: -26.185,
                    lon: 28.235,
                    alt_baro: 6400,
                    baro_rate: -700,
                    gs: 145,
                    track: 15,
                    category: 'A3',
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return null;
        },
      }),
    }
  );
});

test('API contract (Option 1 ATC Radio): /api/atis proxies US FAA D-ATIS, fast-paths non-US hubs, and serves media-src CSP', async () => {
  let atisUpstreamCalls = 0;

  await withServer(
    async ({ baseUrl }) => {
      // Static HTML security headers include media-src https: blob: for BYO HTTPS audio
      const indexRes = await fetch(`${baseUrl}/`);
      assert.equal(indexRes.status, 200);
      assert.match(indexRes.headers.get('content-security-policy') || '', /media-src 'self' https: blob:/);

      // Validation & method/CORS guards
      assert.equal((await fetch(`${baseUrl}/api/atis?icao=123`)).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/atis?iata=ZZZ`)).status, 404);
      assert.equal((await fetch(`${baseUrl}/api/atis?icao=KSFO`, { method: 'POST' })).status, 405);
      assert.equal(
        (await fetch(`${baseUrl}/api/atis?icao=KSFO`, { headers: { Origin: 'https://evil.example' } })).status,
        403
      );

      // Non-US hub (HND / RJTT) fast-paths with available=false without touching upstream
      const hndRes = await fetch(`${baseUrl}/api/atis?iata=HND`);
      assert.equal(hndRes.status, 200);
      const hndJson = await hndRes.json();
      assert.equal(hndJson.ok, true);
      assert.equal(hndJson.available, false);
      assert.equal(hndJson.reason, 'us_datis_only');
      assert.equal(hndJson.icao, 'RJTT');
      assert.equal(atisUpstreamCalls, 0);

      // US hub (SFO / KSFO) fetches and normalizes FAA D-ATIS JSON
      const sfoRes = await fetch(`${baseUrl}/api/atis?iata=SFO`);
      assert.equal(sfoRes.status, 200);
      assert.match(sfoRes.headers.get('cache-control') || '', /s-maxage=120/);
      const sfoJson = await sfoRes.json();
      assert.equal(sfoJson.ok, true);
      assert.equal(sfoJson.available, true);
      assert.equal(sfoJson.icao, 'KSFO');
      assert.equal(sfoJson.atis.code, 'A');
      assert.equal(sfoJson.atis.time, '0456Z');
      assert.equal(sfoJson.atis.wind, '10007KT');
      assert.equal(sfoJson.atis.altimeter, '29.92');
      assert.deepEqual(sfoJson.atis.runways, ['19L', '10L', '10R']);
      assert.equal(atisUpstreamCalls, 1);

      // Upstream 404 returns clean available=false
      const missingRes = await fetch(`${baseUrl}/api/atis?icao=KSQL`);
      assert.equal(missingRes.status, 200);
      const missingJson = await missingRes.json();
      assert.equal(missingJson.available, false);
      assert.equal(missingJson.reason, 'not_published');
    },
    {
      FETCH_FN: createMockFetch({
        customHandler: async (_u, _init, parsed) => {
          if (parsed.origin === 'https://atis.info' && parsed.pathname === '/api/ksfo') {
            atisUpstreamCalls += 1;
            return new Response(
              JSON.stringify([
                {
                  airport: 'KSFO',
                  type: 'combined',
                  code: 'A',
                  time: '0456',
                  datis:
                    'SFO ATIS INFO A 0456Z. 10007KT 4SM RA BR A2992. ILS RY 19L APP IN USE. DEPG RWYS 10L, 10R.',
                },
              ]),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (parsed.origin === 'https://atis.info' && parsed.pathname === '/api/ksql') {
            return new Response('Not Found', { status: 404 });
          }
          return null;
        },
      }),
    }
  );

  // Upstream network failure returns clean 503
  await withServer(
    async ({ baseUrl }) => {
      const res = await fetch(`${baseUrl}/api/atis?icao=KJFK`);
      assert.equal(res.status, 503);
      const json = await res.json();
      assert.equal(json.ok, false);
    },
    {
      FETCH_FN: async () => {
        throw new Error('Upstream offline');
      },
    }
  );
});
