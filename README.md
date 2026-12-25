# Skyline — Free Mobile Flight Tracker & Offline Radar PWA

[![CI](https://github.com/teruhisa/skyline-flight-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/teruhisa/skyline-flight-tracker/actions/workflows/ci.yml)
[![Live App](https://img.shields.io/badge/Live_App-skyline--flight--tracker.pages.dev-D9531E)](https://skyline-flight-tracker.pages.dev)

Track your flight from **runway takeoff queue to touchdown** — **free, with zero extra dependencies**, no paid inflight Wi-Fi, no subscriptions, and no API keys required.

Skyline is a fast, installable **mobile Progressive Web App (PWA)** hosted live at **[skyline-flight-tracker.pages.dev](https://skyline-flight-tracker.pages.dev)** and built for free self-hosting on Cloudflare Pages. Watch live airport departures at the gate, import trips from Google Calendar, cache smart offline maps, and follow your live position in **Airplane Mode** on any phone.

**[Try Live App ↗](https://skyline-flight-tracker.pages.dev)** · [01 · At the Airport](#step-1--at-the-airport) · [02 · Before Boarding](#step-2--before-boarding) · [03 · At 35,000 ft (Offline)](#step-3--at-35000-ft-airplane-mode) · [Free API Keys](#live-flight-route--schedule-api-keys-optional-free-tier) · [Deploy Free](#deploying-free-on-cloudflare-pages)

---

## Step 1 · At the Airport
### See Live Runway Queues & Watch Your Plane Taxi

<table>
  <tr>
    <td width="290" align="center">
      <img src="docs/screenshots/airport-radar.jpg" alt="Skyline live airport takeoff radar, runway queue, and electronic ATC strips on mobile" width="260" />
    </td>
    <td valign="middle">
      <p>Open Skyline at the terminal to automatically detect your nearest airport and zoom straight into active runways.</p>
      <ul>
        <li><strong>Live Electronic ATC Strip Bay</strong> — Follow who is <em>Taking Off</em>, <em>Holding Short (#1 Next)</em>, and <em>Approaching</em> on each runway (<code>01R</code>, <code>28R</code>, <code>28L</code>) in real time.</li>
        <li><strong>Track Your Own Flight</strong> — Pin your flight number (e.g., <code>UA1947</code>, <code>JL01</code>) to watch it push back, taxi to the runway, and lift off.</li>
        <li><strong>Decluttered Radar Map</strong> — Hides idle parked aircraft by default, filters private/GA planes in one tap, and displays 42 bundled official airline logos.</li>
        <li><strong>3-State Sliding Sheet</strong> — Pull down for full-screen radar, scroll up to browse queues, or tap any strip to focus the aircraft on the map.</li>
      </ul>
    </td>
  </tr>
</table>

---

## Step 2 · Before Boarding
### Sync Google Calendar & Cache Your Flight Map in 1 Tap

Import upcoming trips from **Google Calendar** (zero-key private `.ics` link, `.ics` upload, pasted confirmation text, or optional OAuth) or type any flight code + date manually (`UA1947`, `JL01`) — then tap **Cache Map** before turning on Airplane Mode.

Skyline saves phone storage by caching crisp airport detail only where you need it and a lightweight overview in between:

<p align="center">
  <img src="docs/diagrams/offline-map-tiers.svg" alt="Smart Offline Map Cache: High detail z10-13 at origin and destination airports, zoomed-out z3-5 route corridor in between, auto-expiring 6 hours after landing" width="760" />
</p>

---

## Step 3 · At 35,000 ft (Airplane Mode)
### Track Live Position Without Paying for Inflight Wi-Fi

<table>
  <tr>
    <td valign="middle">
      <p>No cellular signal, no paid Wi-Fi pass — Skyline switches seamlessly across free live telemetry sources right on top of your cached offline map.</p>
      <ul>
        <li><strong>United Free Wi-Fi Telemetry Bridge</strong> — Reads live GPS position, altitude, ground speed, and arrival gate directly from the free <code>unitedwifi.com</code> entertainment portal (via one-tap bookmarklet or JSON paste).</li>
        <li><strong>Airplane-Mode Mobile GPS</strong> — Uses your phone's built-in GPS receiver near a window seat to plot live location with zero cellular or Wi-Fi data.</li>
        <li><strong>Dual-Clock Timezone Strip</strong> — Automatically compares your local clock with your arrival airport (<code>+17h</code>, <code>+1D</code>) whenever your route crosses time zones.</li>
        <li><strong>Bi-Compax Pilot Chronograph</strong> — Glanceable altitude, climb rate, and ground-speed dial paired with scheduled local departure/arrival times and gate info.</li>
      </ul>
    </td>
    <td width="290" align="center">
      <img src="docs/screenshots/route-chronograph.jpg" alt="Skyline route ledger, local vs destination dual-clock strip, and Bi-Compax pilot chronograph on mobile" width="260" />
    </td>
  </tr>
</table>

---

## Live Flight Route & Schedule API Keys (Optional Free Tier)

Skyline works out of the box in **Free Keyless Mode** using community ADS-B and static callsign feeds:

| Capability | Default Free Keyless Provider | Optional Free-Tier Key Upgrade |
| :--- | :--- | :--- |
| **Live Airport Radar & Aircraft Position** | `adsb.lol` (automatic failover to `adsb.fi`) | None needed |
| **Flight Route Origin → Destination** | `adsbdb.com` (with live-position stale-route validation) | **AirLabs** (primary) or **AviationStack** (fallback) |
| **Live Gates, Terminals, Delays & Scheduled Times** | — | **AirLabs** (1,000 req/mo free) or **AviationStack** (100 req/mo free) |

> **Why add a free AirLabs key?** Airlines reuse flight numbers across legs, so static callsign databases (`adsbdb.com`) can occasionally report an older leg. Skyline automatically rejects routes that conflict with an aircraft's live takeoff/approach position, and adding a free AirLabs key upgrades route lookups to live same-day schedules with terminals, gates, and delay minutes.

### Option 1: AirLabs Free Tier (Recommended — 1,000 requests/month)
1. Create a free account at [https://airlabs.co/signup](https://airlabs.co/signup) (no credit card required).
2. Confirm your email and open your **AirLabs Dashboard** (`Account → API Key`).
3. Copy your free-tier API key.

### Option 2: AviationStack Free Tier (Fallback — 100 requests/month)
1. Sign up for the Free plan at [https://aviationstack.com/signup/free](https://aviationstack.com/signup/free).
2. Copy your **API Access Key** from the AviationStack dashboard.

### How to Configure API Keys (Never Hard-Code Keys)
Choose whichever method fits your deployment:

1. **Local Development (`.env`, gitignored)**:
   ```bash
   cp .env.example .env
   # Edit .env and set AIRLABS_KEY=your_key_here (and/or AVIATIONSTACK_KEY)
   npm run dev
   ```
   `server/dev.mjs` injects server-side keys into `/api/flight-lookup` without exposing secret values to the browser.
2. **Cloudflare Pages Production (Environment Secrets)**:
   In the Cloudflare Dashboard → **Workers & Pages → your project → Settings → Variables and Secrets**, add `AIRLABS_KEY` (and optionally `AVIATIONSTACK_KEY` and `GOOGLE_CLIENT_ID`) as **Encrypted Secrets**.
3. **In-App Runtime Settings (Per Device)**:
   Open **Settings (`⚙`) → Advanced · Optional OAuth & Gate/Delay Keys** inside Skyline and paste your key. It is stored only in your device's `localStorage` and sent via request headers (`X-Airlabs-Key` / `X-Aviationstack-Key`).

---

## Quick Start (Local Development)

Requires **Node.js >= 20** (Node **>= 22.8** recommended for coverage gates and headless Chrome E2E).

```bash
# 1. (Optional) Configure local free-tier API keys
cp .env.example .env

# 2. Start zero-dependency local dev server (static public/ + Cloudflare Pages Functions)
npm run dev
# Open http://localhost:8788
```

## Deploying Free on Cloudflare Pages

Skyline is designed to host for free on **Cloudflare Pages** (required for HTTPS + Service Worker + mobile Home Screen install):

1. Fork or push this repository to GitHub.
2. In **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**:
   - **Framework preset**: `None`
   - **Build command**: *(leave empty)*
   - **Build output directory**: `public`
   - **Functions directory**: automatically detected from `functions/`
3. *(Optional)* Add `AIRLABS_KEY` / `GOOGLE_CLIENT_ID` under **Settings → Variables and Secrets**.
4. Open your deployed `https://<your-project>.pages.dev` URL in your mobile browser → tap **Add to Home Screen** (or **Install App**).

Or deploy directly via Wrangler CLI:
```bash
npm run deploy:cf
```

## Google Calendar Import Setup

- **Zero-Key `.ics` Link (Fastest)**: In Google Calendar (web) → **Settings → Integrate calendar**, copy the *Secret address in iCal format* and paste it into Skyline's Calendar Import modal (or Settings).
- **Optional 1-Tap Google OAuth**: Create a free Web OAuth 2.0 Client ID in [Google Cloud Console](https://console.cloud.google.com/) with **Google Calendar API** enabled, add your site origin under *Authorized JavaScript origins*, and set `GOOGLE_CLIENT_ID` (or paste it in Settings).

---

## Testing & CI

Skyline ships with a zero-dependency multi-layer CI suite (`.github/workflows/ci.yml`):

```bash
# Fast unit, client, Service Worker & HTTP/security contract tests (Node 20+)
npm test

# Syntax, manifest, SW offline shell & API route parity lint
npm run lint:syntax

# Coverage-gated suite (Node 22.8+: lines >= 75%, branches >= 65%, functions >= 75%)
npm run test:coverage

# Real headless Chrome E2E via zero-dep CDP (Node 22.4+ with Chrome/Chromium installed)
npm run test:e2e

# Full CI pipeline locally
npm run test:ci
```

## Project Architecture

```text
public/
  index.html                  # Mobile PWA shell (Braun Atelier theme)
  styles.css                  # Responsive mobile-first styles & ATC strip motion
  sw.js                       # Offline shell + tiered flight tile cache Service Worker
  icons/airlines/*.png        # 42 vendored 64x64 official airline logos
  js/
    data/                     # Offline airport, airline & runway threshold catalogs
    domain/                   # Pure single-responsibility domain services & SDUI presenter
    client/                   # Thin DOM/map/curtain/storage/GPS/tile-cache adapters
    main.js                   # Thin application coordinator
functions/api/                # Cloudflare Pages Functions (/api/health, config, airport-activity, flight-lookup, calendar-ics)
server/dev.mjs                # Zero-dependency local HTTP + Pages Functions server
scripts/lint-syntax.mjs       # Syntax, manifest, SW precache & route-parity linter
tests/                        # Domain unit, client/SW, HTTP/security contract & headless Chrome E2E suites
docs/
  screenshots/                # Mobile PWA screenshots featured in README
  diagrams/                   # Custom SVG feature diagrams
```
