const SHELL_CACHE = 'skyline-shell-v30';
const RUNTIME_TILE_CACHE = 'skyline-tiles-runtime-v3';
const AIRLINE_LOGO_CACHE = 'skyline-airlines-v1';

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
  '/js/data/airlines.js',
  '/js/data/airports.js',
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
  '/js/domain/pilotChronograph.js',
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

async function handleTileRequest(request) {
  // Search all flight tile packs and runtime tile cache first (works offline in Airplane Mode)
  const cached = await caches.match(request, { ignoreVary: true });
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && (response.ok || response.type === 'opaque')) {
      const runtimeCache = await caches.open(RUNTIME_TILE_CACHE);
      runtimeCache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    // Return transparent 1x1 PNG fallback when uncached tile is requested offline
    return new Response(
      Uint8Array.from([
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1,
        0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 11, 73, 68, 65, 84,
        120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73,
        69, 78, 68, 174, 66, 96, 130,
      ]),
      { headers: { 'Content-Type': 'image/png' } }
    );
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Map tiles: Cache-First across flight-tiles-* and runtime caches
  if (url.hostname === 'server.arcgisonline.com') {
    event.respondWith(handleTileRequest(request));
    return;
  }

  // Airline logos (self-hosted /icons/airlines/* or pics.avs.io): Cache-First with safe offline fallback
  if (url.pathname.startsWith('/icons/airlines/') || url.hostname === 'pics.avs.io') {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request)
            .then((res) => {
              if (res && res.ok) {
                const copy = res.clone();
                caches.open(AIRLINE_LOGO_CACHE).then((c) => c.put(request, copy)).catch(() => {});
              }
              return res;
            })
            .catch(() => new Response('', { status: 404 }))
      )
    );
    return;
  }

  // API endpoints: Network-First (never serve stale live radar silently)
  if (url.pathname.startsWith('/api/')) {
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

  // App shell & vendored assets: Cache-First with background refresh and safe offline fallback
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(SHELL_CACHE).then((c) => c.put(request, copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => cached || new Response('Offline', { status: 503 }));
        return cached || networkFetch;
      })
    );
  }
});
