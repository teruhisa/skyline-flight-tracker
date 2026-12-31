import test from 'node:test';
import assert from 'node:assert/strict';

import { createAppServer } from '../server/dev.mjs';
import { clearAdsbCache } from '../functions/api/_shared/adsbClient.js';
import { createMockFetch } from './helpers/mockFetch.mjs';
import { FIXED_E2E_EPOCH_MS, launchHeadlessChrome } from './helpers/cdpClient.mjs';

test('Headless Chrome E2E: full iPhone PWA user journeys across all 12 UI states with zero runtime errors', async () => {
  clearAdsbCache();
  const server = createAppServer({
    env: {
      GOOGLE_CLIENT_ID: '',
      AVIATIONSTACK_KEY: '',
      AIRLABS_KEY: 'TEST_KEY',
      NOW_MS: FIXED_E2E_EPOCH_MS,
      FETCH_FN: createMockFetch(),
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let browser = null;

  try {
    browser = await launchHeadlessChrome({ baseUrl });

    // 1. Cold boot at SFO: Airport tab active, strips populated, Route tab DISABLED until user selects or saves a flight
    await browser.navigate(baseUrl);
    await browser.waitFor(`document.querySelectorAll('.atc-strip').length >= 3`, {
      label: 'initial SFO ATC strips',
    });
    const airportTitle = await browser.evalJs(`document.querySelector('#airport-title').textContent.trim()`);
    assert.ok(airportTitle.includes('SFO'), `Expected SFO primary airport, got: ${airportTitle}`);
    assert.equal(
      await browser.evalJs(`document.querySelector('[data-testid="nav-route-tab"]').disabled`),
      true,
      'Route tab must be disabled on cold boot with no selected or saved flight'
    );

    // 2. Commercial-only defaults to ON (GA tail N172SP hidden on launch); toggling OFF reveals N172SP, toggling ON hides it again
    assert.equal(
      await browser.evalJs(`document.querySelector('#toggle-commercial-only').checked`),
      true,
      'Commercial-only toggle must default to ON on app launch'
    );
    const initialCallsigns = await browser.evalJs(
      `Array.from(document.querySelectorAll('.atc-callsign')).map((n) => n.textContent.trim())`
    );
    assert.equal(initialCallsigns.includes('N172SP'), false, `GA tail N172SP must be hidden by default: ${initialCallsigns}`);

    await browser.click('#toggle-commercial-only');
    await browser.waitFor(
      `Array.from(document.querySelectorAll('.atc-callsign')).some((n) => n.textContent.trim() === 'N172SP')`,
      { label: 'turning commercial-only OFF reveals N172SP' }
    );

    // QA-010: Commercial-only OFF must persist across page reload instead of resetting to ON
    await browser.navigate(baseUrl);
    await browser.waitFor(
      `Array.from(document.querySelectorAll('.atc-callsign')).some((n) => n.textContent.trim() === 'N172SP')`,
      { label: 'reloading with commercial-only OFF preserves N172SP visibility' }
    );
    assert.equal(
      await browser.evalJs(`document.querySelector('#toggle-commercial-only').checked`),
      false,
      'Commercial-only toggle must stay OFF after page reload'
    );

    await browser.click('#toggle-commercial-only');
    await browser.waitFor(
      `!Array.from(document.querySelectorAll('.atc-callsign')).some((n) => n.textContent.trim() === 'N172SP')`,
      { label: 'turning commercial-only back ON hides N172SP' }
    );

    // 3. Phase chips (DEP -> ARR -> Parked -> DEP) AND Runway filter pills (RWY 01R -> All RWY)
    //    Also verify top-bar ATC Radio pill auto-tracks DEP (120.50) -> ARR (135.10) -> Parked (121.80) + live FAA D-ATIS
    await browser.waitFor(
      `document.querySelector('[data-testid="atc-radio-pill"]')?.textContent?.includes('120.50') && document.querySelector('[data-testid="atc-radio-pill"]')?.textContent?.includes('A')`,
      { label: 'top-bar ATC pill shows SFO DEP 120.50 + live INFO A' }
    );
    await browser.click('.chip[data-filter="queue_arr"]');
    await browser.waitFor(
      `Array.from(document.querySelectorAll('.atc-callsign')).some((n) => n.textContent.trim() === 'JL1') && document.querySelector('[data-testid="atc-radio-pill"]')?.textContent?.includes('135.10')`,
      { label: 'ARR chip shows JL1 and auto-selects APP 135.10 in top-bar ATC pill' }
    );
    await browser.click('.chip[data-filter="ground"]');
    await browser.waitFor(
      `Array.from(document.querySelectorAll('.atc-callsign')).some((n) => n.textContent.trim() === 'UA2818') && document.querySelector('[data-testid="atc-radio-pill"]')?.textContent?.includes('121.80')`,
      { label: 'Parked chip shows UA2818 and auto-selects GND 121.80 in top-bar ATC pill' }
    );
    await browser.click('.chip[data-filter="queue_dep"]');
    await browser.waitFor(
      `Array.from(document.querySelectorAll('.atc-callsign')).some((n) => n.textContent.trim() === 'UA1947') && document.querySelector('[data-testid="atc-radio-pill"]')?.textContent?.includes('120.50')`,
      { label: 'DEP chip shows UA1947 and returns ATC pill to TWR 120.50' }
    );

    // 3b. Option 1 LiveATC Comms Deck E2E: open deck, switch channel (verifying drum spin + dynamic guide), preserve D-ATIS details on refresh, close via backdrop
    await browser.click('[data-testid="atc-radio-pill"]');
    await browser.waitFor(
      `!document.querySelector('[data-testid="atc-deck-modal"]').classList.contains('hidden') && Boolean(document.querySelector('[data-testid="atc-liveatc-link"]')) && !document.querySelector('[data-testid="atc-tts-btn"]')`,
      { label: 'SFO Comms Deck opens with LiveATC CTA and no Read TTS button' }
    );
    await browser.click('.atc-ch-btn[data-atc-channel="app"]');
    await browser.waitFor(
      `Boolean(document.querySelector('[data-testid="atc-freq-drum"]')) && Boolean(document.querySelector('[data-testid="atc-name-drum"]')) && document.querySelector('[data-testid="atc-liveatc-guide"]')?.textContent?.includes('NorCal Approach (APP)')`,
      { label: 'switching to APP spins frequency + channel name drums and updates LiveATC guide' }
    );
    await browser.evalJs(`document.querySelector('.atc-datis-details').open = true`);
    await browser.click('[data-atc-action="refresh-atis"]');
    await browser.waitFor(
      `document.querySelector('.atc-datis-details')?.open === true && document.querySelector('[data-testid="atc-datis-card"]')?.textContent?.includes('2156Z')`,
      { label: 'refreshing FAA D-ATIS preserves expanded details state and shows 2156Z' }
    );
    await browser.click('#atc-deck-backdrop');
    await browser.waitFor(
      `document.querySelector('[data-testid="atc-deck-modal"]').classList.contains('hidden')`,
      { label: 'backdrop closes Comms Deck' }
    );

    // A1 Regional Jet Distinction in Airport Queue: OO5508 (SkyWest E75L) marked is-regional + REG tag; UA1947 mainline is NOT
    const a1Check = await browser.evalJs(`(() => {
      const oo = document.querySelector('.atc-strip[data-callsign="OO5508"]');
      const ua = document.querySelector('.atc-strip[data-callsign="UA1947"]');
      return {
        ooRegionalClass: Boolean(oo?.classList.contains('is-regional')),
        ooRegTag: Boolean(oo?.querySelector('[data-testid="atc-reg-tag"]')),
        uaRegionalClass: Boolean(ua?.classList.contains('is-regional')),
      };
    })()`);
    assert.equal(a1Check.ooRegionalClass, true, 'OO5508 SkyWest E75L must have is-regional class');
    assert.equal(a1Check.ooRegTag, true, 'OO5508 must show A1 REG tag');
    assert.equal(a1Check.uaRegionalClass, false, 'Mainline UA1947 must not be marked regional');

    // R1 Simplified Route View: tap OO5508 (no destination in mock DB) -> shows R1 simplified card without -> TBD
    await browser.click('.atc-strip[data-callsign="OO5508"]');
    await browser.click('[data-testid="nav-route-tab"]');
    await browser.waitFor(
      `Boolean(document.querySelector('[data-testid="r1-simplified-route"]')) && Boolean(document.querySelector('[data-testid="route-regional-badge"]'))`,
      { label: 'OO5508 without destination renders R1 simplified Route view + REGIONAL badge' }
    );
    const r1Text = await browser.evalJs(`document.querySelector('#active-flight-card')?.textContent || ''`);
    assert.ok(r1Text.includes('from SFO'), `Expected 'from SFO' in R1 header, got: ${r1Text}`);
    assert.equal(r1Text.includes('→ TBD'), false, 'R1 simplified Route view must never display → TBD');
    await browser.click('.nav-btn[data-tab="airport"]');
    await browser.waitFor(`document.querySelector('#panel-airport').classList.contains('active')`, {
      label: 'returned to Airport tab after R1 check',
    });

    await browser.click('.rwy-pill[data-rwy="01R"]');
    await browser.waitFor(
      `document.querySelector('.rwy-pill[data-rwy="01R"]').classList.contains('active')`,
      { label: 'RWY 01R filter pill activates' }
    );
    await browser.click('.rwy-pill[data-rwy="ALL"]');
    await browser.waitFor(
      `document.querySelector('.rwy-pill[data-rwy="ALL"]').classList.contains('active')`,
      { label: 'All RWY filter pill activates' }
    );

    // 4. Quick Watch form highlights UA1947 in banner and marks YOU pill
    await browser.fill('#quick-watch-input', 'UA1947');
    await browser.evalJs(`document.querySelector('#quick-watch-form').requestSubmit()`);
    await browser.waitFor(
      `!document.querySelector('#watched-flight-banner').classList.contains('hidden') && document.querySelector('#watched-flight-banner').textContent.includes('UA1947')`,
      { label: 'quick watch banner for UA1947' }
    );

    // 5. Real Leaflet popupclose regression: Click UA1947 strip -> F3 micro-card opens & Route tab unlocks ->
    //    switch to Route tab -> wait for hydrated R2 schedule times (08:00 & 16:15) -> switch back to Airport -> UA1947 stays selected!
    await browser.click('.atc-strip[data-callsign="UA1947"]');
    await browser.waitFor(`Boolean(document.querySelector('.atc-strip.selected[data-callsign="UA1947"]'))`, {
      label: 'UA1947 strip selected',
    });
    await browser.waitFor(`Boolean(document.querySelector('.f3-micro-card'))`, {
      label: 'F3 focused flight micro-card opens on map',
    });
    await browser.waitFor(
      `document.querySelector('[data-testid="highlighted-runway-tag"]')?.textContent?.includes('RWY 01R')`,
      { label: 'assigned departure runway 01R highlights on map when departure flight is selected' }
    );
    assert.equal(
      await browser.evalJs(`document.querySelector('[data-testid="nav-route-tab"]').disabled`),
      false,
      'Selecting UA1947 must unlock the Route tab'
    );

    await browser.click('[data-testid="nav-route-tab"]');
    await browser.waitFor(`document.querySelector('#panel-flights').classList.contains('active')`, {
      label: 'Route tab becomes active',
    });
    await browser.waitFor(
      `(() => {
        const t = document.querySelector('#active-flight-card')?.textContent || '';
        return t.includes('UA1947') && t.includes('08:00') && t.includes('16:15');
      })()`,
      { label: 'R2 ledger renders UA1947 with hydrated 08:00 / 16:15 schedule times' }
    );
    // D2-C Time-Indexed Arrival Milestone Rail hydrates EWR weather (39°F IFR) and supports °F <-> °C toggle
    await browser.waitFor(
      `(() => {
        const card = document.querySelector('[data-testid="d2c-arrival-timetable"]');
        if (!card) return false;
        const txt = card.textContent || '';
        return txt.includes('ARRIVAL TIMETABLE · EWR') && txt.includes('B737-900ER') && txt.includes('39°F') && txt.includes('IFR') && txt.includes('NJ Transit');
      })()`,
      { label: 'D2-C Arrival Timetable renders B737-900ER, EWR 39°F IFR weather, and NJ Transit guide' }
    );
    await browser.click('[data-testid="d2c-temp-unit-btn"]');
    await browser.waitFor(
      `document.querySelector('[data-testid="d2c-temp-unit-btn"]')?.textContent?.includes('4°C')`,
      { label: 'D2-C temp button toggles live from 39°F to 4°C' }
    );
    await browser.click('[data-testid="d2c-temp-unit-btn"]');
    assert.equal(
      await browser.evalJs(`Boolean(document.querySelector('[data-testid="save-preview-btn"]'))`),
      true,
      'Temporary preview must show Track button'
    );

    // Switch back to Airport tab -> real Leaflet teardown must NOT have wiped UA1947 selection!
    await browser.click('.nav-btn[data-tab="airport"]');
    await browser.waitFor(`document.querySelector('#panel-airport').classList.contains('active')`, {
      label: 'Airport tab active again',
    });
    await browser.waitFor(`Boolean(document.querySelector('.atc-strip.selected[data-callsign="UA1947"]'))`, {
      label: 'UA1947 remains selected after Airport -> Route -> Airport',
    });

    // 6. Switch to Route tab and explicitly save UA1947 via Track button
    await browser.click('[data-testid="nav-route-tab"]');
    await browser.waitFor(`Boolean(document.querySelector('[data-testid="save-preview-btn"]'))`, {
      label: 'Track button ready',
    });
    await browser.click('[data-testid="save-preview-btn"]');
    await browser.waitFor(
      `document.querySelector('#active-flight-card').textContent.includes('SAVED')`,
      { label: 'UA1947 transitions to SAVED badge' }
    );

    // 7. Manual flight entry: Add JL01 -> verifies T1-A dual clock (+17h, +1D at frozen 2026-12-24T22:07Z) + D2 Bi-Compax Chronograph SVG
    await browser.evalJs(`document.querySelector('#add-flight-drawer').open = true`);
    await browser.fill('#input-flight-code', 'JL01');
    await browser.fill('#input-flight-date', '2026-12-24');
    await browser.evalJs(`document.querySelector('#manual-flight-form').requestSubmit()`);
    await browser.waitFor(
      `document.querySelector('[data-testid="r2-flight-ledger"]')?.textContent.includes('JL1')`,
      { label: 'R2 ledger switches to JL1' }
    );
    const dualClockText = await browser.evalJs(
      `document.querySelector('[data-testid="t1a-dual-clock"]')?.textContent || ''`
    );
    assert.ok(dualClockText.includes('+17h'), `Expected +17h in T1-A dual clock, got: ${dualClockText}`);
    assert.ok(dualClockText.includes('+1D'), `Expected +1D in T1-A dual clock, got: ${dualClockText}`);
    assert.equal(
      await browser.evalJs(`Boolean(document.querySelector('[data-testid="d2-pilot-chronograph"]'))`),
      true,
      'D2 Bi-Compax Chronograph SVG must render'
    );

    // 8. Offline Map Caching button caches tiles cleanly using intercepted CORS 1x1 PNG tiles
    await browser.click('#btn-cache-flight-map');
    await browser.waitFor(
      `document.querySelector('#active-flight-card').textContent.includes('Cached ✓')`,
      { timeoutMs: 20000, label: 'offline map pack finishes caching' }
    );

    // 9. Calendar Import Modal: open, extract 3rd flight via paste, verify modal closes AND 3rd trip appears in saved list
    await browser.click('[data-testid="gcal-sync-btn"]');
    await browser.waitFor(`!document.querySelector('#calendar-modal').classList.contains('hidden')`, {
      label: 'Calendar import modal opens',
    });
    await browser.fill('#cal-paste-input', 'United UA1947 SFO -> EWR on 2026-12-26');
    await browser.click('#btn-import-paste');
    await browser.waitFor(
      `document.querySelector('#calendar-modal').classList.contains('hidden') && document.querySelector('#saved-flights-list').textContent.includes('2026-12-26')`,
      { label: 'Calendar modal closes and adds 2026-12-26 trip to saved list' }
    );
    await browser.waitFor(
      `!document.querySelector('#flight-lookup-feedback').classList.contains('hidden') && document.querySelector('#flight-lookup-feedback').textContent.includes('Imported 1 flight(s) from pasted itinerary.')`,
      { label: 'Calendar import displays transient Route feedback banner' }
    );

    // QA-028: Switching to a different saved flight (JL1) clears the stale Calendar import toast
    await browser.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('#saved-flights-list .trip-card')).find((el) => el.textContent.includes('JL1'));
      if (btn) btn.click();
    })()`);
    await browser.waitFor(
      `document.querySelector('#flight-lookup-feedback').classList.contains('hidden') && document.querySelector('#flight-lookup-feedback').textContent === ''`,
      { label: 'QA-028: selecting a different saved flight clears stale feedback banner' }
    );

    // 10. United Free Wi-Fi Demo Fix: select UA1947 and verify strict 'United Free Wi-Fi' source on active flight card
    await browser.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('#saved-flights-list .trip-card')).find((el) => el.textContent.includes('UA1947'));
      if (btn) btn.click();
    })()`);
    await browser.waitFor(
      `document.querySelector('[data-testid="r2-flight-ledger"]')?.textContent.includes('UA1947')`,
      { label: 'switched active flight to UA1947 for United Wi-Fi bridge' }
    );
    await browser.evalJs(`document.querySelector('#united-wifi-drawer').open = true`);
    await browser.click('#btn-demo-united');
    await browser.waitFor(
      `document.querySelector('#active-flight-card').textContent.includes('United Free Wi-Fi') && !document.querySelector('#flight-lookup-feedback').classList.contains('hidden')`,
      { label: 'United Free Wi-Fi telemetry strictly reflected in active flight card with transient feedback' }
    );

    // 11. Settings Modal: open, save a custom ICS URL, verify modal closes AND persists in localStorage
    await browser.click('[data-testid="flat-settings-icon"]');
    await browser.waitFor(`!document.querySelector('#settings-modal').classList.contains('hidden')`, {
      label: 'Settings modal opens',
    });
    const testIcsUrl = 'https://calendar.google.com/calendar/ical/test/basic.ics';
    await browser.fill('#setting-google-ics-url', testIcsUrl);
    await browser.click('#btn-save-settings');
    await browser.waitFor(`document.querySelector('#settings-modal').classList.contains('hidden')`, {
      label: 'Settings modal closes after save',
    });
    const savedIcs = await browser.evalJs(
      `JSON.parse(localStorage.getItem('skyline_flight_tracker_v1') || '{}').settings?.googleIcsUrl`
    );
    assert.equal(savedIcs, testIcsUrl, 'Settings save must persist googleIcsUrl');

    // 12. Airport Switcher (SFO -> HND via top-bar SFO pill), wait for HND strips, AND exact M3 Curtain transition (default -> min)
    await browser.click('#btn-locate');
    await browser.waitFor(
      `document.querySelector('#panel-airport').classList.contains('active') && !document.querySelector('#airport-picker').classList.contains('hidden')`,
      { label: 'top-bar airport pill switches to Airport tab and opens airport selector' }
    );
    await browser.fill('#airport-search-input', 'HND');
    await browser.waitFor(`document.querySelectorAll('#airport-search-results .search-item').length >= 1`, {
      label: 'HND search result renders',
    });
    await browser.click('#airport-search-results .search-item');
    await browser.waitFor(
      `document.querySelector('#airport-title').textContent.includes('HND') && document.querySelector('#activity-list').textContent.includes('NH851')`,
      { label: 'Airport switches to HND and loads HND traffic (NH851)' }
    );
    // QA-028: Switching primary airport from SFO -> HND clears the stale United demo feedback banner
    const feedbackAfterHubSwitch = await browser.evalJs(`({
      hidden: document.querySelector('#flight-lookup-feedback').classList.contains('hidden'),
      text: document.querySelector('#flight-lookup-feedback').textContent
    })`);
    assert.equal(feedbackAfterHubSwitch.hidden, true, 'QA-028: switching primary airport must hide stale Route feedback');
    assert.equal(feedbackAfterHubSwitch.text, '', 'QA-028: switching primary airport must clear stale Route feedback text');

    assert.equal(
      await browser.evalJs(`document.querySelector('#sheet-curtain').dataset.curtainState`),
      'default'
    );
    await browser.click('[data-testid="curtain-handle"]');
    await browser.waitFor(
      `document.querySelector('#sheet-curtain').dataset.curtainState === 'min'`,
      { label: 'M3 sheet curtain transitions strictly from default -> min' }
    );

    // Reload and verify UI hydrates persisted HND primary airport and all 3 saved trips!
    await browser.navigate(baseUrl);
    await browser.waitFor(
      `document.querySelector('#airport-title').textContent.includes('HND') && document.querySelector('#activity-list').textContent.includes('NH851')`,
      { label: 'post-reload hydrates persisted HND airport & live strips' }
    );

    // R3 Swipe-to-Reveal Sideways Flight Dequeue on departure strip (NH851)
    await browser.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    const swipeResult = await browser.evalJs(`(() => {
      const strip = document.querySelector('.atc-strip.is-swipeable[data-callsign="NH851"]');
      if (!strip) return { found: false };
      const rect = strip.getBoundingClientRect();
      const y = Math.round(rect.top + rect.height / 2);
      const x0 = Math.round(rect.left + 20);
      strip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: x0, clientY: y }));
      strip.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: x0 + 28, clientY: y }));
      strip.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: x0 + 86, clientY: y }));
      const recessDuringDrag = Boolean(document.querySelector('[data-testid="atc-recess-runway"] [data-recess-plane="1"]'));
      strip.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: x0 + 86, clientY: y }));
      const recessRolling = Boolean(document.querySelector('[data-testid="atc-recess-runway"][data-rolling="1"] .atc-recess-plane.is-rolling'));
      return { found: true, recessDuringDrag, recessRolling };
    })()`);
    assert.equal(swipeResult.found, true, 'Departure strip NH851 must be swipeable');
    assert.equal(swipeResult.recessDuringDrag, true, 'Swiping right must reveal recessed aircraft underneath');
    assert.equal(swipeResult.recessRolling, true, 'Releasing swipe must trigger R3 horizontal aircraft rollout');
    await browser.waitFor(
      `!document.querySelector('.atc-strip[data-callsign="NH851"]')`,
      { label: 'swiped departure strip NH851 cleanly dequeues after R3 rollout' }
    );
    await browser.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });

    await browser.click('[data-testid="nav-route-tab"]');
    await browser.waitFor(
      `document.querySelectorAll('#saved-flights-list .trip-card').length >= 3`,
      { label: 'post-reload hydrates all 3 saved trips in Route tab UI' }
    );

    // Strict zero-error & zero-network-leakage assertions
    assert.deepEqual(browser.pageErrors, [], `Unexpected uncaught page errors: ${browser.pageErrors.join('\n')}`);
    assert.deepEqual(browser.consoleErrors, [], `Unexpected console.error calls: ${browser.consoleErrors.join('\n')}`);
    assert.deepEqual(
      browser.unexpectedExternalRequests,
      [],
      `Unexpected external network requests leaked: ${browser.unexpectedExternalRequests.join(', ')}`
    );
  } catch (err) {
    if (browser) await browser.captureFailureDiagnostics('e2e-failure');
    throw err;
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
