const SHELL_CACHE = 'skyline-shell-v89';
const RUNTIME_TILE_CACHE = 'skyline-tiles-runtime-v3';
const AIRLINE_LOGO_CACHE = 'skyline-airlines-v1';
const MAX_RUNTIME_TILES = 250;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/manifest.webmanifest',
  '/icons/apple-touch-icon.png',
  '/icons/icon-512.png',
  '/icons/icon-192.svg',
  '/icons/icon-512.svg',
  '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/leaflet.js',
  '/js/main.js',
  '/js/data/appVersion.js',
  '/js/data/airlines.js',
  '/js/data/airports.js',
  '/js/data/atcFrequencies.js',
  '/js/data/runways.js',
  '/js/domain/geoMath.js',
  '/js/domain/airportLocator.js',
  '/js/domain/flightCodeParser.js',
  '/js/domain/airportActivityClassifier.js',
  '/js/domain/aircraftClusterer.js',
  '/js/domain/radarUpdatePolicy.js',
  '/js/domain/airlineIcon.js',
  '/js/domain/phaseIcon.js',
  '/js/domain/airportTimezone.js',
  '/js/domain/atcRadio.js',
  '/js/domain/pilotChronograph.js',
  '/js/domain/routeBriefing.js',
  '/js/domain/routeValidator.js',
  '/js/domain/runwayQueueManager.js',
  '/js/domain/towerHandoffTracker.js',
  '/js/domain/tileCachePlanner.js',
  '/js/domain/calendarFlightExtractor.js',
  '/js/domain/icsCalendarParser.js',
  '/js/domain/unitedInflightParser.js',
  '/js/domain/flightProgressEstimator.js',
  '/js/domain/presenter.js',
  '/js/client/stateStore.js',
  '/js/client/apiClient.js',
  '/js/client/audioRadioController.js',
  '/js/client/mapController.js',
  '/js/client/tileCacheManager.js',
  '/js/client/gpsTracker.js',
  '/js/client/googleCalendarClient.js',
  '/js/client/stripMotion.js',
  '/js/client/sheetCurtain.js',
  '/js/client/sduiRenderer.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter(
            (key) =>
              (key.startsWith('skyline-shell-') && key !== SHELL_CACHE) ||
              (key.startsWith('skyline-tiles-runtime-') && key !== RUNTIME_TILE_CACHE)
          )
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

async function trimRuntimeTileCache(cache) {
  if (typeof cache.keys !== 'function') return;
  const keys = await cache.keys();
  if (keys.length <= MAX_RUNTIME_TILES) return;
  const excess = keys.length - MAX_RUNTIME_TILES;
  for (let i = 0; i < excess; i += 1) {
    await cache.delete(keys[i]).catch(() => {});
  }
}

async function handleTileRequest(event, request) {
  const cached = await caches.match(request, { ignoreVary: true });
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && (response.ok || response.type === 'opaque')) {
      const copy = response.clone();
      const cacheWork = caches
        .open(RUNTIME_TILE_CACHE)
        .then((runtimeCache) =>
          runtimeCache.put(request, copy).then(() => trimRuntimeTileCache(runtimeCache))
        )
        .catch(() => {});
      if (typeof event?.waitUntil === 'function') event.waitUntil(cacheWork);
    }
    return response;
  } catch {
    return new Response(
      Uint8Array.from([
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1,
        0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 11, 73, 68, 65, 84,
        120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73,
        69, 78, 68, 174, 66, 96, 130,
      ]),
      {
        headers: {
          'Content-Type': 'image/png',
          'X-Skyline-Offline-Tile': '1',
        },
      }
    );
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Map tiles: Cache-First across flight-tiles-* and bounded runtime tile cache
  if (
    url.hostname === 'server.arcgisonline.com' ||
    url.hostname.endsWith('.tile.openstreetmap.fr')
  ) {
    event.respondWith(handleTileRequest(event, request));
    return;
  }

  // Self-hosted airline logos: Cache-First with safe offline fallback
  if (url.origin === self.location.origin && url.pathname.startsWith('/icons/airlines/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request)
            .then((res) => {
              if (res && res.ok) {
                const copy = res.clone();
                const saveWork = caches
                  .open(AIRLINE_LOGO_CACHE)
                  .then((c) => c.put(request, copy))
                  .catch(() => {});
                if (typeof event.waitUntil === 'function') event.waitUntil(saveWork);
              }
              return res;
            })
            .catch(() => new Response('', { status: 404 }))
      )
    );
    return;
  }

  // API endpoints: Network-First (never serve stale live radar silently)
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(
            JSON.stringify({ ok: false, offline: true, error: 'Offline mode active' }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          )
      )
    );
    return;
  }

  // Vendored static assets & icons: Cache-First for instant offline loads
  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/icons/'))
  ) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request)
            .then((res) => {
              if (res && res.ok) {
                const copy = res.clone();
                const saveWork = caches
                  .open(SHELL_CACHE)
                  .then((c) => c.put(request, copy))
                  .catch(() => {});
                if (typeof event.waitUntil === 'function') event.waitUntil(saveWork);
              }
              return res;
            })
            .catch(() => new Response('Offline', { status: 503 }))
      )
    );
    return;
  }

  // App shell HTML/JS/CSS: Network-First so new deployments appear immediately, falling back to cache offline
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            const saveWork = caches
              .open(SHELL_CACHE)
              .then((c) => c.put(request, copy))
              .catch(() => {});
            if (typeof event.waitUntil === 'function') event.waitUntil(saveWork);
          }
          return res;
        })
        .catch(() =>
          caches.match(request).then((cached) => cached || new Response('Offline', { status: 503 }))
        )
    );
  }
});
