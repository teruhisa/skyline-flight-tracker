import { APP_VERSION_LABEL } from './data/appVersion.js';
import { findAirportByCode, findPrimaryAirport, searchAirports } from './domain/airportLocator.js';
import {
  isFlightDateWithinLiveWindow,
  normalizeFlightDate,
  parseFlightCode,
} from './domain/flightCodeParser.js';
import {
  buildUnitedBookmarklet,
  buildUnitedSampleTelemetry,
  decodeInflightHashPayload,
  parseUnitedInflightPayload,
} from './domain/unitedInflightParser.js';
import {
  buildAirportViewModel,
  buildFlightDetailViewModel,
  isRouteTabEnabled,
  resolveRouteTabViewMode,
  resolveSelectedAirportAircraft,
  resolveUnitedTelemetryTarget,
} from './domain/presenter.js';
import {
  hydrateKnownArrivalMap,
  mergeKnownArrivalObject,
  recordArrivingAircraft,
  serializeKnownArrivalMap,
  shouldRecordArrivingFromLookup,
} from './domain/towerHandoffTracker.js';
import { isDepartureLineupOrRoll } from './domain/runwayQueueManager.js';
import { clampAltitudeFt, filterAirportActivity } from './domain/airportActivityClassifier.js';
import {
  buildRouteRefreshContext,
  getAirbornePollIntervalMs,
  mergeAirportActivity,
  mergeRefreshedRouteFlight,
  POLL_POLICY,
  shouldRefreshRouteTelemetry,
} from './domain/radarUpdatePolicy.js';
import { renderAirlineIconSvg } from './domain/airlineIcon.js';
import { formatRouteHeaderLabel } from './domain/routeBriefing.js';
import {
  buildAtcRadioViewModel,
  isUsDatisAirport,
  validateByoStreamUrl,
} from './domain/atcRadio.js';

import { loadPersistedState, savePersistedState } from './client/stateStore.js';
import {
  fetchAirportActivity,
  fetchAirportAtis,
  fetchDestinationWeather,
  fetchFlightsFromIcsUrl,
  fetchRuntimeConfig,
  lookupFlight,
} from './client/apiClient.js';
import { AudioRadioController } from './client/audioRadioController.js';
import { extractFlightsFromIcs, extractFlightsFromPastedText } from './domain/icsCalendarParser.js';
import { getPhaseBadgeMeta, MapController, resolveSurfaceStatus } from './client/mapController.js';
import {
  cacheFlightMapPack,
  clearAllFlightCaches,
  deleteFlightMapPack,
  pruneExpiredFlightCaches,
} from './client/tileCacheManager.js';
import { getCurrentLocationOnce, GpsWatcher } from './client/gpsTracker.js';
import { syncFlightsFromGoogleCalendar } from './client/googleCalendarClient.js';
import {
  renderAirportView,
  renderAtcRadioUi,
  renderAzimuthScopeSvg,
  renderFlightDetailCard,
} from './client/sduiRenderer.js';
import { SheetCurtainController } from './client/sheetCurtain.js';

function detectIosStandalone() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints) > 1);
  const isStandalone =
    navigator.standalone === true ||
    Boolean(typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches);
  return isIos && isStandalone;
}

const isIosStandaloneMode = detectIosStandalone();
if (isIosStandaloneMode) {
  document.documentElement.classList.add('ios-standalone');
}

const persisted = loadPersistedState();

const state = {
  ...persisted,
  settings: {
    ...persisted.settings,
  },
  activeTab: 'airport',
  activityFilter: 'queue_dep',
  selectedRunway: 'ALL',
  selectedStripCallsign: '',
  previewFlight: null,
  previewRequestSeq: 0,
  routeViewMode: 'saved',
  airportActivity: null,
  airportLoading: true,
  airportUpdatedAt: null,
  airportProvider: null,
  liveCadenceLabel: null,
  lastGroundSyncMs: 0,
  lastRadarFetchMs: 0,
  lastActivityMs: Date.now(),
  radarUpstreamUnavailable: false,
  radarSource: 'free',
  radarPollTimer: null,
  radarPollInFlight: false,
  routeLookupInFlight: false,
  routeLookupFlightId: null,
  routeClockTimer: null,
  destinationWeatherByIata: {},
  atisByIcao: {},
  isIosStandalone: isIosStandaloneMode,
  atcDeckOpen: false,
  atcSelectedChannelId: null,
  atcLastPhaseFilter: 'queue_dep',
  atcPlayback: {
    status: 'idle',
    error: '',
    streamUrl: '',
    airportIata: null,
    airportIcao: null,
    channelRole: null,
    channelName: null,
    frequency: null,
  },
  routeRefreshAtByFlightId: {},
  routeAdsbClearedAtByFlightId: {},
  airborneSeenMap: new Map(),
  knownArrivalMap: hydrateKnownArrivalMap(
    persisted.knownArrivalsByAirport?.[String(persisted.primaryAirport?.iata || '').toUpperCase()]
  ),
  dismissedDepartureIds: new Set(),
  handoffExpiryTimer: null,
  watchedFlightCode: persisted.watchedFlightCode || '',
  gpsFix: null,
  gpsWatchActive: false,
  lastUnitedTelemetry: null,
  cacheDownloadProgress: null,
  runtimeConfig: { keylessMode: true, googleClientId: '', hasServerScheduleKeys: false },
};

const mapCtrl = new MapController('map');
const gpsWatcher = new GpsWatcher();
const audioRadio = new AudioRadioController({
  onStateChange: (playback) => {
    state.atcPlayback = playback;
    renderAtcRadio();
  },
});
const sheetCurtain = new SheetCurtainController({
  stageEl: document.getElementById('workspace-stage'),
  mapSectionEl: document.getElementById('map-section'),
  mapParallaxEl: document.getElementById('map-parallax-wrap'),
  mapFabsEl: document.getElementById('map-fabs'),
  sheetCurtainEl: document.getElementById('sheet-curtain'),
  sheetScrollEl: document.getElementById('sheet-scroll'),
  handleEl: document.getElementById('curtain-handle'),
  onStateChange: () => {
    if (state.activeTab !== 'airport') {
      mapCtrl.fitLastBounds();
    }
  },
});

const els = {
  networkDot: document.getElementById('network-dot'),
  networkStatus: document.getElementById('network-status'),
  primaryAirportPill: document.getElementById('primary-airport-pill'),
  mapBadge: document.getElementById('map-badge'),
  mapModeLabel: document.getElementById('map-mode-label'),
  btnRefreshRadar: document.getElementById('btn-refresh-radar'),
  airportTitle: document.getElementById('airport-title'),
  airportSubtitle: document.getElementById('airport-subtitle'),
  atcRadioPill: document.getElementById('btn-atc-radio-pill'),
  atcMiniTuner: document.getElementById('atc-mini-tuner'),
  atcDeckModal: document.getElementById('atc-deck-modal'),
  atcDeckBackdrop: document.getElementById('atc-deck-backdrop'),
  atcDeckSheet: document.getElementById('atc-deck-sheet'),
  airportPicker: document.getElementById('airport-picker'),
  airportSearchInput: document.getElementById('airport-search-input'),
  airportSearchResults: document.getElementById('airport-search-results'),
  activityChips: document.getElementById('activity-chips'),
  runwayBar: document.getElementById('runway-bar'),
  activityMeta: document.getElementById('activity-meta'),
  activityList: document.getElementById('activity-list'),
  toggleCommercialOnly: document.getElementById('toggle-commercial-only'),
  quickWatchForm: document.getElementById('quick-watch-form'),
  quickWatchInput: document.getElementById('quick-watch-input'),
  watchedFlightBanner: document.getElementById('watched-flight-banner'),
  manualForm: document.getElementById('manual-flight-form'),
  inputFlightCode: document.getElementById('input-flight-code'),
  inputFlightDate: document.getElementById('input-flight-date'),
  lookupFeedback: document.getElementById('flight-lookup-feedback'),
  activeFlightCard: document.getElementById('active-flight-card'),
  savedTripsSection: document.getElementById('saved-trips-section'),
  savedFlightsList: document.getElementById('saved-flights-list'),
  addFlightDrawer: document.getElementById('add-flight-drawer'),
  navRouteTab: document.querySelector('[data-testid="nav-route-tab"]'),
  unitedJsonInput: document.getElementById('united-json-input'),
  settingsModal: document.getElementById('settings-modal'),
  settingsHintDot: document.getElementById('settings-hint-dot'),
  settingsHintBubble: document.getElementById('settings-hint-bubble'),
  settingsModePill: document.getElementById('settings-mode-pill'),
  btnToggleAirlabsVis: document.getElementById('btn-toggle-airlabs-vis'),
  settingGoogleIcsUrl: document.getElementById('setting-google-ics-url'),
  settingGoogleClientId: document.getElementById('setting-google-client-id'),
  settingAirlabsKey: document.getElementById('setting-airlabs-key'),
  settingAviationstackKey: document.getElementById('setting-aviationstack-key'),
  settingsAtcAirportTag: document.getElementById('settings-atc-airport-tag'),
  settingsAtcAirportName: document.getElementById('settings-atc-airport-name'),
  settingAtcStreamUrl: document.getElementById('setting-atc-stream-url'),
  settingAtcStreamLabel: document.getElementById('setting-atc-stream-label'),
  settingAtcStreamError: document.getElementById('setting-atc-stream-error'),
  btnClearAtcStream: document.getElementById('btn-clear-atc-stream'),
  cacheStorageSummary: document.getElementById('cache-storage-summary'),
  settingsVersionLabel: document.getElementById('settings-version-label'),
  btnReloadApp: document.getElementById('btn-reload-app'),
  calendarModal: document.getElementById('calendar-modal'),
  calIcsUrlInput: document.getElementById('cal-ics-url-input'),
  calIcsFileInput: document.getElementById('cal-ics-file-input'),
  calPasteInput: document.getElementById('cal-paste-input'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showFeedback(message, isError = false, options = {}) {
  const isLoading = Boolean(options?.loading);
  els.lookupFeedback.classList.remove('hidden', 'error', 'loading');
  if (isError) els.lookupFeedback.classList.add('error');
  if (isLoading) {
    els.lookupFeedback.classList.add('loading');
    els.lookupFeedback.innerHTML = `${renderAzimuthScopeSvg('sm')}<span>${escapeHtml(message)}</span>`;
  } else {
    els.lookupFeedback.textContent = message;
  }
}

function clearFeedback() {
  if (!els.lookupFeedback) return;
  els.lookupFeedback.classList.add('hidden');
  els.lookupFeedback.classList.remove('error', 'loading');
  els.lookupFeedback.textContent = '';
}

function syncLoadingChrome() {
  const fetchingRadar = Boolean(state.radarPollInFlight || state.airportLoading);
  const fetchingAny = Boolean(fetchingRadar || state.routeLookupInFlight);
  if (els.btnRefreshRadar) {
    els.btnRefreshRadar.classList.toggle('is-loading', fetchingRadar);
    els.btnRefreshRadar.setAttribute('aria-busy', String(fetchingRadar));
  }
  if (els.mapBadge) {
    els.mapBadge.classList.toggle('is-loading', fetchingAny);
  }
}

function getActiveFlight() {
  if (state.routeViewMode === 'preview' && state.previewFlight) {
    return state.previewFlight;
  }
  const saved = state.trips.find((t) => t.id === state.activeFlightId) || state.trips[0] || null;
  return saved || state.previewFlight || null;
}

function updateRouteTabState() {
  const enabled = isRouteTabEnabled(state);
  if (els.navRouteTab) {
    els.navRouteTab.disabled = !enabled;
    els.navRouteTab.classList.toggle('disabled', !enabled);
    els.navRouteTab.setAttribute('aria-disabled', String(!enabled));
  }
  if (!enabled && state.activeTab === 'flights') {
    state.activeTab = 'airport';
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.dataset.panel === 'airport');
    });
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === 'airport');
    });
  }
}

function expandCodeCandidates(codeRaw, ac = null) {
  const parsed = codeRaw ? parseFlightCode(codeRaw) : null;
  return Array.from(
    new Set(
      [
        codeRaw ? String(codeRaw).trim().toUpperCase() : null,
        parsed?.iataCode,
        parsed?.icaoCode,
        ...(parsed?.callsignCandidates || []),
        ac?.iataCode,
        ac?.icaoCode,
        ac?.callsign,
        ac?.hex,
      ].filter(Boolean)
    )
  );
}

function persist() {
  savePersistedState(state);
}

function hydrateKnownArrivalsForAirport(iataRaw) {
  const iata = String(iataRaw || '').trim().toUpperCase();
  state.knownArrivalMap = hydrateKnownArrivalMap(
    iata ? state.knownArrivalsByAirport?.[iata] : null
  );
}

function persistKnownArrivalsForAirport(iataRaw) {
  const iata = String(iataRaw || '').trim().toUpperCase();
  if (!iata) return;
  const serialized = serializeKnownArrivalMap(state.knownArrivalMap);
  const next = { ...(state.knownArrivalsByAirport || {}) };
  if (Object.keys(serialized).length > 0) next[iata] = serialized;
  else delete next[iata];
  state.knownArrivalsByAirport = next;
  persist();
}

function hasConfiguredScheduleKey() {
  return Boolean(
    state.settings.airlabsKey ||
      state.settings.aviationstackKey ||
      state.runtimeConfig.hasServerScheduleKeys
  );
}

function syncKeyHintUi() {
  const hasKey = hasConfiguredScheduleKey();
  const modalOpen = els.settingsModal && !els.settingsModal.classList.contains('hidden');
  if (els.settingsHintDot) {
    els.settingsHintDot.classList.toggle('hidden', hasKey);
  }
  if (els.settingsHintBubble) {
    const showBubble = !hasKey && !state.settings.keyHintDismissed && !modalOpen;
    els.settingsHintBubble.classList.toggle('hidden', !showBubble);
  }
  if (els.settingsModePill) {
    const airlabsActive = Boolean(
      state.settings.airlabsKey || state.runtimeConfig.hasServerScheduleKeys
    );
    els.settingsModePill.textContent = airlabsActive
      ? 'AIRLABS ACTIVE'
      : state.settings.aviationstackKey
        ? 'KEY ACTIVE'
        : 'FREE KEYLESS';
    els.settingsModePill.classList.toggle('is-active', hasKey);
  }
}

function updateNetworkBadge() {
  const online = navigator.onLine;
  const airlabsActive = Boolean(
    state.settings.airlabsKey || state.runtimeConfig.hasServerScheduleKeys
  );
  els.networkDot.classList.toggle('offline', !online);
  els.networkStatus.textContent = online
    ? airlabsActive
      ? 'Online · AirLabs Active'
      : 'Online · Free Tier'
    : 'Offline · Cached Map Mode';
  syncKeyHintUi();
}

function switchTab(tabName) {
  if (tabName === 'flights' && !isRouteTabEnabled(state)) {
    return;
  }
  state.activeTab = tabName;
  if (tabName === 'flights') {
    state.routeViewMode = resolveRouteTabViewMode(state);
  }
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.dataset.panel === tabName);
  });
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  sheetCurtain.expand(true);
  renderAll();
  scheduleLiveRadarPoll();
  syncRouteClockTimer();
}

function syncRouteClockTimer() {
  if (state.routeClockTimer) {
    clearInterval(state.routeClockTimer);
    state.routeClockTimer = null;
  }
  if (state.activeTab === 'flights') {
    state.routeClockTimer = setInterval(() => {
      if (state.activeTab === 'flights' && !document.hidden) {
        renderAll();
      }
    }, 30000);
  }
}

function renderSavedTripsList() {
  if (els.savedTripsSection) {
    els.savedTripsSection.classList.toggle('hidden', state.trips.length === 0);
  }
  if (!state.trips.length) {
    els.savedFlightsList.innerHTML = '';
    return;
  }

  els.savedFlightsList.innerHTML = state.trips
    .map((t) => {
      const selected = state.routeViewMode !== 'preview' && t.id === state.activeFlightId;
      const cached = Boolean(state.cachedPacks?.[t.id]?.completed);
      const routeText =
        (t.origin?.iata || t.originIata) && (t.destination?.iata || t.destIata)
          ? `${t.origin?.iata || t.originIata} → ${t.destination?.iata || t.destIata}`
          : 'Route pending';
      const iconSvg = renderAirlineIconSvg(t.icaoCode || t.flightCode, t.airlineName, 26);
      return `
      <div class="trip-card ${selected ? 'selected' : ''}" data-flight-id="${escapeHtml(t.id)}">
        <div class="aircraft-card-left">
          ${iconSvg}
          <div>
            <div class="callsign-row">
              <span>${escapeHtml(t.flightCode)}</span>
              ${cached ? '<span class="badge emerald">OFFLINE READY</span>' : ''}
            </div>
            <div class="muted small mono">${escapeHtml(routeText)} · ${escapeHtml(t.date)}</div>
          </div>
        </div>
        <div class="metrics-col">
          <div class="muted small">${t.source === 'google_calendar' ? 'Calendar' : 'Manual'}</div>
        </div>
      </div>`;
    })
    .join('');

  els.savedFlightsList.querySelectorAll('.trip-card').forEach((card) => {
    card.addEventListener('click', () => {
      const nextFlightId = card.dataset.flightId;
      if (state.routeViewMode === 'preview' || nextFlightId !== state.activeFlightId) {
        clearFeedback();
      }
      state.activeFlightId = nextFlightId;
      state.routeViewMode = 'saved';
      sheetCurtain.expand(true);
      persist();
      renderAll();
    });
  });
}

function findWatchedAircraftInActivity(activity, codeRaw) {
  if (!activity || !codeRaw) return null;
  const parsed = parseFlightCode(codeRaw);
  const candidates = new Set(
    [codeRaw.trim().toUpperCase(), parsed?.iataCode, parsed?.icaoCode, ...(parsed?.callsignCandidates || [])]
      .filter(Boolean)
      .map((c) => c.toUpperCase())
  );
  const all = [
    ...(activity.takingOff || []),
    ...(activity.taxiing || []),
    ...(activity.approaching || []),
    ...(activity.ground || []),
    ...(activity.overflight || []),
  ];
  return (
    all.find(
      (a) =>
        candidates.has((a.iataCode || '').toUpperCase()) ||
        candidates.has((a.icaoCode || '').toUpperCase()) ||
        candidates.has((a.callsign || '').toUpperCase())
    ) || null
  );
}

function renderWatchedFlightBanner(watchedAc) {
  if (!els.watchedFlightBanner) return;
  if (!state.watchedFlightCode) {
    els.watchedFlightBanner.classList.add('hidden');
    els.watchedFlightBanner.innerHTML = '';
    return;
  }

  els.watchedFlightBanner.classList.remove('hidden');
  const parsed = parseFlightCode(state.watchedFlightCode);
  const displayCode = parsed?.iataCode || state.watchedFlightCode.toUpperCase();
  const iconSvg = renderAirlineIconSvg(parsed?.icaoCode || displayCode, parsed?.airlineName, 22);

  if (watchedAc) {
    const surface = resolveSurfaceStatus(watchedAc);
    const badge = getPhaseBadgeMeta(watchedAc.phase, watchedAc);
    const rwyMeta = watchedAc.runwayId
      ? `RWY ${watchedAc.runwayId}${watchedAc.queueLabel ? ` · ${watchedAc.queueLabel}` : ''}${watchedAc.estWaitMin > 0 ? ` (~${watchedAc.estWaitMin}m)` : ''} · `
      : '';
    const watchedAltFt = clampAltitudeFt(watchedAc.altFt);
    const detail = surface.isArrivingTaxi
      ? `${rwyMeta}Taxiing In · ${watchedAc.groundSpeedKt ?? 0} kt`
      : watchedAc.phase === 'taxiing'
        ? `${rwyMeta}${watchedAc.groundSpeedKt ?? 0} kt`
        : watchedAc.onGround
          ? 'At Gate · Waiting for pushback/taxi'
          : `${rwyMeta}${watchedAltFt?.toLocaleString() ?? '?'} ft · ${watchedAc.groundSpeedKt ?? '?'} kt`;
    els.watchedFlightBanner.innerHTML = `
      <div class="aircraft-card-left">
        ${iconSvg}
        <div>
          <div class="callsign-row" style="font-size:13px;">
            <span>${escapeHtml(displayCode)}</span>
            <span class="popup-phase-badge" style="background:${badge.bg};color:${badge.color};">${escapeHtml(badge.label)}</span>
          </div>
          <div class="muted small mono">${escapeHtml(detail)}</div>
        </div>
      </div>
      <div class="btn-row" style="margin-top:0;gap:5px;">
        <button id="btn-focus-watched" class="pill-btn small-btn" style="min-height:28px;padding:0 8px;">Locate</button>
        <button id="btn-clear-watched" class="pill-btn small-btn" style="min-height:28px;padding:0 8px;">✕</button>
      </div>`;
    els.watchedFlightBanner.querySelector('#btn-focus-watched')?.addEventListener('click', () => {
      state.selectedStripCallsign = displayCode;
      sheetCurtain.expand(true);
      renderAll();
      mapCtrl.focusAircraft(watchedAc);
    });
  } else {
    els.watchedFlightBanner.innerHTML = `
      <div class="aircraft-card-left">
        ${iconSvg}
        <div>
          <div class="callsign-row" style="font-size:13px;">
            <span>${escapeHtml(displayCode)}</span>
            <span class="badge">WATCHING</span>
          </div>
          <div class="muted small">Waiting for transponder / taxi activity near ${escapeHtml(state.primaryAirport?.iata || 'airport')}…</div>
        </div>
      </div>
      <button id="btn-clear-watched" class="pill-btn small-btn" style="min-height:28px;padding:0 8px;">✕</button>`;
  }

  els.watchedFlightBanner.querySelector('#btn-clear-watched')?.addEventListener('click', () => {
    state.watchedFlightCode = '';
    if (els.quickWatchInput) els.quickWatchInput.value = '';
    persist();
    renderAll();
  });
}

function scheduleTowerHandoffTimer(nextMs) {
  if (state.handoffExpiryTimer) {
    clearTimeout(state.handoffExpiryTimer);
    state.handoffExpiryTimer = null;
  }
  if (nextMs === null || nextMs === undefined || state.activeTab !== 'airport') return;
  state.handoffExpiryTimer = setTimeout(() => {
    state.handoffExpiryTimer = null;
    renderAll();
  }, Math.max(120, nextMs + 60));
}

async function loadTransientRoutePreview(callsign, dateRaw, context = {}, liveAircraft = null) {
  const parsed = parseFlightCode(callsign);
  const date = normalizeFlightDate(dateRaw);
  const displayCode = parsed?.iataCode || String(callsign || '').trim().toUpperCase();
  if (!displayCode) return;

  clearFeedback();

  // Monotonic sequence immediately invalidates any prior flight's in-flight lookup
  state.previewRequestSeq += 1;
  const reqSeq = state.previewRequestSeq;
  const inferredOrigin =
    context.phase === 'taking_off' || context.phase === 'taxiing'
      ? state.primaryAirport || null
      : null;
  const inferredDest = context.phase === 'approaching' ? state.primaryAirport || null : null;

  const stampedLiveAircraft = liveAircraft
    ? {
        ...liveAircraft,
        updatedAt: liveAircraft.updatedAt || state.airportUpdatedAt || new Date().toISOString(),
        provider: liveAircraft.provider || state.airportProvider || 'live_radar',
      }
    : null;

  const primaryIata = state.primaryAirport?.iata?.toUpperCase() || null;
  const effectivePhase = context.phase || stampedLiveAircraft?.phase || null;
  const isHoldingShortLineup = Boolean(
    stampedLiveAircraft &&
      effectivePhase === 'taxiing' &&
      (stampedLiveAircraft.holdingShort ||
        isDepartureLineupOrRoll(stampedLiveAircraft, primaryIata))
  );
  const isDepartureLineup = Boolean(
    isHoldingShortLineup || effectivePhase === 'taking_off'
  );
  const contextAirportIata = context.airportIata
    ? String(context.airportIata).trim().toUpperCase()
    : primaryIata;
  const previewContext = {
    ...(contextAirportIata ? { airportIata: contextAirportIata } : {}),
    ...(effectivePhase ? { phase: effectivePhase } : {}),
    ...(isHoldingShortLineup || (effectivePhase === 'taxiing' && context.holdingShort === true)
      ? { holdingShort: true }
      : {}),
    ...(stampedLiveAircraft?.runwayId || context.runwayId
      ? { runwayId: stampedLiveAircraft?.runwayId || context.runwayId }
      : {}),
  };

  // Drop previous temporary preview immediately and replace with the newly selected flight (never persisted)
  state.previewFlight = {
    id: `preview_${displayCode}_${date}`,
    isTemporaryPreview: true,
    source: 'airport_preview',
    flightCode: displayCode,
    icaoCode: parsed?.icaoCode || stampedLiveAircraft?.icaoCode || displayCode,
    airlineName: parsed?.airlineName || stampedLiveAircraft?.airlineName || 'Flight',
    isUnited: Boolean(parsed?.isUnited || stampedLiveAircraft?.isUnited),
    date,
    origin: inferredOrigin,
    destination: inferredDest,
    liveAdsb: stampedLiveAircraft,
    previewContext,
  };
  state.routeViewMode = 'preview';
  delete state.routeAdsbClearedAtByFlightId[state.previewFlight.id];
  state.routeLookupInFlight = Boolean(parsed);
  state.routeLookupFlightId = parsed ? state.previewFlight.id : null;
  syncLoadingChrome();
  updateRouteTabState();
  renderAtcRadio();

  if (!parsed) return;
  renderAll();
  try {
    const res = await lookupFlight(parsed.iataCode, date, state.settings, {
      ...context,
      ...(isHoldingShortLineup ? { holdingShort: true } : {}),
      preview: Boolean(liveAircraft),
    });
    // Drop stale response if user switched to a different flight or cleared selection
    if (state.previewRequestSeq !== reqSeq || !state.selectedStripCallsign) return;
    // Only confirmed live-schedule arrivals (never stale static adsbdb legs or departure lineups)
    // may move a taxiing aircraft into knownArrivalMap and out of the Departure Queue.
    if (shouldRecordArrivingFromLookup(res.flight, primaryIata, { isDepartureLineup })) {
      recordArrivingAircraft(state.knownArrivalMap, [
        {
          hex: res.flight.liveAdsb?.hex || stampedLiveAircraft?.hex || null,
          iataCode: res.flight.flightCode,
          icaoCode: res.flight.icaoCode,
          callsign: stampedLiveAircraft?.callsign || res.flight.icaoCode,
        },
      ]);
      persistKnownArrivalsForAirport(primaryIata);
    }

    state.previewFlight = {
      ...res.flight,
      liveAdsb: res.flight.liveAdsb || stampedLiveAircraft || null,
      id: `preview_${res.flight.flightCode}_${date}`,
      isTemporaryPreview: true,
      source: 'airport_preview',
      previewContext,
    };
  } catch {
    // Keep immediate transient preview if lookup fails
  } finally {
    if (state.previewRequestSeq === reqSeq) {
      state.routeLookupInFlight = false;
      state.routeLookupFlightId = null;
      syncLoadingChrome();
      renderAll();
    }
  }
}

function handleToggleTempUnit() {
  state.settings.tempUnit = state.settings.tempUnit === 'C' ? 'F' : 'C';
  persist();
  renderAll();
}

const WEATHER_TTL_MS = 10 * 60 * 1000;
const ATIS_TTL_MS = 2 * 60 * 1000;

async function ensureAirportAtis(airport, { force = false } = {}) {
  if (!airport || !isUsDatisAirport(airport) || !navigator.onLine) return;
  const icao = String(airport.icao || '').trim().toUpperCase();
  if (!icao) return;
  const existing = state.atisByIcao[icao];
  const now = Date.now();
  if (existing?.loading) return;
  if (!force && existing?.fetchedAtMs && now - existing.fetchedAtMs < ATIS_TTL_MS) return;

  state.atisByIcao[icao] = {
    data: existing?.data || null,
    loading: true,
    error: null,
    fetchedAtMs: existing?.fetchedAtMs || 0,
  };
  renderAtcRadio();
  try {
    const res = await fetchAirportAtis(airport);
    state.atisByIcao[icao] = {
      data: res?.available && res?.atis ? res.atis : null,
      loading: false,
      error: null,
      fetchedAtMs: Date.now(),
    };
  } catch (err) {
    state.atisByIcao[icao] = {
      data: existing?.data || null,
      loading: false,
      error: err?.message || 'FAA D-ATIS unavailable',
      fetchedAtMs: Date.now() - ATIS_TTL_MS + 30 * 1000,
    };
  }
  renderAtcRadio();
}

function renderAtcRadio() {
  if (state.atcLastPhaseFilter !== state.activityFilter) {
    state.atcLastPhaseFilter = state.activityFilter;
    state.atcSelectedChannelId = null;
  }
  const radioVm = buildAtcRadioViewModel(state);
  renderAtcRadioUi(radioVm, els, {
    onOpenDeck: () => {
      state.atcDeckOpen = true;
      renderAtcRadio();
      ensureAirportAtis(state.primaryAirport);
    },
    onCloseDeck: () => {
      state.atcDeckOpen = false;
      renderAtcRadio();
    },
    onSelectChannel: (channelId) => {
      state.atcSelectedChannelId = channelId;
      renderAtcRadio();
    },
    onRefreshAtis: () => {
      ensureAirportAtis(state.primaryAirport, { force: true });
    },
    onToggleByoPlay: () => {
      if (radioVm.deck.playback.isPlaying || radioVm.deck.playback.isBuffering) {
        audioRadio.stop();
        return;
      }
      const ch = radioVm.deck.activeChannel;
      audioRadio.play(radioVm.deck.byo.url, {
        airportIata: radioVm.airportIata,
        airportIcao: radioVm.airportIcao,
        channelRole: ch.role,
        channelName: ch.name,
        frequency: ch.freq,
      });
    },
    onStopAudio: () => {
      audioRadio.stop();
    },
    onCopyLiveAtcUrl: async (url, btnEl) => {
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        if (btnEl) {
          btnEl.textContent = '✓ Copied';
          setTimeout(() => {
            btnEl.textContent = 'Copy Link';
          }, 1600);
        }
      } catch {
        prompt('Copy LiveATC URL to open in Safari:', url);
      }
    },
    onConfigureByo: () => {
      state.atcDeckOpen = false;
      renderAtcRadio();
      openSettingsModal({ focusAtcInput: true });
    },
  });
}

async function ensureFreshRoute(flight) {
  const now = Date.now();
  if (
    !shouldRefreshRouteTelemetry(flight, {
      isOnline: navigator.onLine,
      routeLookupInFlight: state.routeLookupInFlight,
      routeLookupFlightId: state.routeLookupFlightId,
      routeRefreshAtByFlightId: state.routeRefreshAtByFlightId,
      nowMs: now,
    })
  ) {
    return;
  }

  const isPreview = Boolean(flight.isTemporaryPreview);
  const flightId = flight.id;
  const reqSeq = state.previewRequestSeq;
  state.routeRefreshAtByFlightId[flightId] = now;
  try {
    // Omit preview=1 so /api/flight-lookup fetches live ADS-B telemetry,
    // while preserving originating radar context for preview flights.
    const refreshContext = buildRouteRefreshContext(flight);
    const res = await lookupFlight(flight.flightCode, flight.date, state.settings, refreshContext);
    if (!res?.flight) return;

    if (isPreview) {
      if (!state.previewFlight || state.previewFlight.id !== flightId || state.previewRequestSeq !== reqSeq) {
        return;
      }
      state.previewFlight = mergeRefreshedRouteFlight(state.previewFlight, res.flight);
    } else {
      const idx = state.trips.findIndex((t) => t.id === flightId);
      if (idx < 0) return;
      state.trips[idx] = mergeRefreshedRouteFlight(state.trips[idx], res.flight);
      persist();
    }

    if (res.flight.liveAdsb) {
      delete state.routeAdsbClearedAtByFlightId[flightId];
    } else {
      state.routeAdsbClearedAtByFlightId[flightId] = now;
    }

    if (state.activeTab === 'flights') {
      renderAll();
    }
  } catch {
    // Keep existing live telemetry offline or during transient lookup failure
  }
}

async function ensureDestinationWeather(destIata, destAirport = null) {
  const code = String(destIata || '').trim().toUpperCase();
  if (!code || code === 'TBD' || !navigator.onLine) return;
  const fallbackCoords =
    !findAirportByCode(code) &&
    destAirport &&
    Number.isFinite(destAirport.lat) &&
    Number.isFinite(destAirport.lon)
      ? { lat: destAirport.lat, lon: destAirport.lon }
      : null;
  const existing = state.destinationWeatherByIata[code];
  const now = Date.now();
  if (existing?.loading) return;
  const canRetryWithCoords = Boolean(fallbackCoords && !existing?.data && !existing?.withCoords);
  if (existing?.fetchedAtMs && now - existing.fetchedAtMs < WEATHER_TTL_MS && !canRetryWithCoords) {
    return;
  }

  state.destinationWeatherByIata[code] = {
    data: existing?.data || null,
    loading: true,
    fetchedAtMs: existing?.fetchedAtMs || 0,
    withCoords: Boolean(fallbackCoords),
  };
  if (state.activeTab === 'flights') {
    renderAll();
  }
  try {
    const weather = await fetchDestinationWeather(code, fallbackCoords);
    state.destinationWeatherByIata[code] = {
      data: weather || existing?.data || null,
      loading: false,
      fetchedAtMs: Date.now(),
      withCoords: Boolean(fallbackCoords),
    };
  } catch {
    state.destinationWeatherByIata[code] = {
      data: existing?.data || null,
      loading: false,
      fetchedAtMs: Date.now() - WEATHER_TTL_MS + 60 * 1000,
      withCoords: Boolean(fallbackCoords),
    };
  }
  if (state.activeTab === 'flights') {
    renderAll();
  }
}

function handleSavePreviewFlight() {
  const preview = state.previewFlight;
  if (!preview) return;
  const { isTemporaryPreview: _ignored, previewContext: _ignoredContext, ...rest } = preview;
  const savedTrip = {
    ...rest,
    id: `flt_${preview.flightCode}_${normalizeFlightDate(preview.date)}`,
    source: 'manual',
  };
  state.previewFlight = null;
  state.previewRequestSeq += 1;
  state.routeViewMode = 'saved';
  upsertTrip(savedTrip);
  showFeedback(`Saved ${savedTrip.flightCode} to Route.`);
  renderAll();
}

function handleToggleGps() {
  if (gpsWatcher.active) {
    gpsWatcher.stop();
    state.gpsWatchActive = false;
    renderAll();
  } else {
    const ok = gpsWatcher.start(
      (fix) => {
        state.gpsFix = fix;
        state.gpsWatchActive = true;
        renderAll();
      },
      (err) => {
        showFeedback(err.message, true);
      }
    );
    state.gpsWatchActive = ok;
    renderAll();
  }
}

function renderAll() {
  els.primaryAirportPill.textContent = state.primaryAirport?.iata || 'Locate';

  // Reconcile previously selected Airport flight against live Airport activity ONLY while on Airport tab:
  // reselect if still present, or fall back cleanly to unselected state if it left the queue.
  // Never clear an active Route preview mid-view while the user is inspecting the Route tab!
  const preAirportVm = buildAirportViewModel(state);
  const preEnriched = preAirportVm.enrichedActivity || state.airportActivity;
  let selectedAirportAc = null;
  if (state.selectedStripCallsign && preEnriched) {
    selectedAirportAc = resolveSelectedAirportAircraft(preEnriched, state.selectedStripCallsign);
    if (!selectedAirportAc && state.activeTab === 'airport') {
      state.selectedStripCallsign = '';
      state.previewFlight = null;
      state.previewRequestSeq += 1;
    }
  }

  const airportVm = selectedAirportAc ? preAirportVm : buildAirportViewModel(state);
  scheduleTowerHandoffTimer(airportVm.nextTowerHandoffMs);
  renderAirportView(airportVm, els, {
    onFilterChange: (filter) => {
      state.activityFilter = filter;
      if (filter === 'ground') {
        state.selectedRunway = 'ALL';
      }
      renderAll();
    },
    onRunwayChange: (rwy) => {
      state.selectedRunway = state.activityFilter === 'ground' ? 'ALL' : rwy || 'ALL';
      renderAll();
    },
    onRetryRadar: () => {
      state.dismissedDepartureIds.clear();
      refreshAirportActivity({ forceGround: true });
    },
    onUseAirlabsRadar: async () => {
      state.radarSource = 'airlabs';
      state.radarUpstreamUnavailable = false;
      state.airportActivity = null;
      state.airportUpdatedAt = null;
      state.airportLoading = true;
      syncLoadingChrome();
      renderAll();
      await refreshAirportActivity({ forceGround: true });
      scheduleLiveRadarPoll();
    },
    onUseFreeRadar: async () => {
      state.radarSource = 'free';
      state.radarUpstreamUnavailable = false;
      state.airportActivity = null;
      state.airportUpdatedAt = null;
      state.airportLoading = true;
      syncLoadingChrome();
      renderAll();
      await refreshAirportActivity({ forceGround: true });
      scheduleLiveRadarPoll();
    },
    onShowAllTraffic: () => {
      state.settings.commercialOnly = false;
      persist();
      renderAll();
    },
    onSwipeDequeue: (stripId, callsign) => {
      if (stripId) {
        state.dismissedDepartureIds.add(String(stripId));
      }
      if (
        state.selectedStripCallsign &&
        callsign &&
        state.selectedStripCallsign.toUpperCase() === String(callsign).trim().toUpperCase()
      ) {
        state.selectedStripCallsign = '';
        state.previewFlight = null;
        state.previewRequestSeq += 1;
      }
      renderAll();
    },
    onTrackCallsign: async (callsign, phase) => {
      // Drop any previous flight's temporary preview immediately when selecting a different flight
      const prevCode = state.selectedStripCallsign;
      if (prevCode && prevCode.toUpperCase() !== String(callsign || '').trim().toUpperCase()) {
        state.previewFlight = null;
        state.previewRequestSeq += 1;
      }
      state.selectedStripCallsign = callsign;
      sheetCurtain.toDefault(true);
      const enriched = airportVm.enrichedActivity || state.airportActivity;
      const found =
        resolveSelectedAirportAircraft(enriched, callsign) ||
        findWatchedAircraftInActivity(enriched, callsign) ||
        findWatchedAircraftInActivity(state.airportActivity, callsign);
      els.inputFlightCode.value = callsign;
      renderAll();
      if (found) {
        mapCtrl.focusAircraft(found);
      }
      await loadTransientRoutePreview(
        callsign,
        normalizeFlightDate(),
        {
          airportIata: state.primaryAirport?.iata || null,
          phase: found?.phase || phase || null,
        },
        found
      );
    },
  });

  updateRouteTabState();
  renderAtcRadio();

  const activeFlight = getActiveFlight();
  const activeDestIata = activeFlight?.destination?.iata || activeFlight?.destIata || null;
  const shouldFetchWeather =
    Boolean(activeDestIata) &&
    (isFlightDateWithinLiveWindow(activeFlight?.date) || Boolean(activeFlight?.arrivalIso));
  if (state.activeTab === 'flights' && shouldFetchWeather) {
    ensureDestinationWeather(activeDestIata, activeFlight?.destination);
  }
  if (state.activeTab === 'flights' && activeFlight) {
    ensureFreshRoute(activeFlight);
  }
  const flightVm = buildFlightDetailViewModel(activeFlight, state);

  renderFlightDetailCard(
    flightVm,
    els.activeFlightCard,
    {
      onCacheMap: () => handleCacheFlightMap(activeFlight),
      onDeleteCache: () => handleDeleteFlightCache(activeFlight),
      onToggleGps: () => handleToggleGps(),
      onRemoveFlight: () => handleRemoveFlight(activeFlight),
      onSavePreview: () => handleSavePreviewFlight(),
      onToggleTempUnit: () => handleToggleTempUnit(),
      onOpenSettings: () => openSettingsModal({ focusKeyInput: true }),
    },
    state.cacheDownloadProgress
  );

  renderSavedTripsList();

  if (els.toggleCommercialOnly) {
    els.toggleCommercialOnly.checked = Boolean(state.settings.commercialOnly);
  }

  // Sync map with current tab context
  if (state.activeTab === 'airport' && state.primaryAirport) {
    const enriched = airportVm.enrichedActivity || state.airportActivity;
    const watchedAc = findWatchedAircraftInActivity(enriched, state.watchedFlightCode);
    renderWatchedFlightBanner(watchedAc);

    const watchedCodes = expandCodeCandidates(state.watchedFlightCode, watchedAc);
    const selectedCodes = expandCodeCandidates(state.selectedStripCallsign, selectedAirportAc);

    const effectiveRunway = airportVm.runwaySummary?.selectedRunway || 'ALL';
    const rwyTag = effectiveRunway !== 'ALL' ? ` · RWY ${effectiveRunway}` : '';
    els.mapModeLabel.textContent = state.settings.commercialOnly
      ? `${state.primaryAirport.iata}${rwyTag} · Commercial`
      : `${state.primaryAirport.iata}${rwyTag} Runways`;

    mapCtrl.renderAirportRadar(
      state.primaryAirport,
      enriched,
      (ac) => {
        const code = ac.iataCode || ac.callsign;
        if (
          state.selectedStripCallsign &&
          state.selectedStripCallsign.toUpperCase() !== String(code || '').trim().toUpperCase()
        ) {
          state.previewFlight = null;
          state.previewRequestSeq += 1;
        }
        state.selectedStripCallsign = code;
        els.inputFlightCode.value = code;
        loadTransientRoutePreview(
          code,
          normalizeFlightDate(),
          {
            airportIata: state.primaryAirport?.iata || null,
            phase: ac.phase || null,
          },
          ac
        );
        renderAll();
      },
      {
        includeParked: state.activityFilter === 'ground',
        watchedAircraft: watchedAc,
        watchedCodes,
        selectedAircraft: selectedAirportAc,
        selectedCodes,
        selectedRunway: effectiveRunway,
        activeRunways: airportVm.runwaySummary,
        onSelectionClear: () => {
          if (state.selectedStripCallsign || state.previewFlight) {
            state.selectedStripCallsign = '';
            state.previewFlight = null;
            state.previewRequestSeq += 1;
            renderAll();
          }
        },
      }
    );
  } else if (activeFlight) {
    els.mapModeLabel.textContent = `${activeFlight.flightCode} · ${formatRouteHeaderLabel(flightVm)}`;
    mapCtrl.renderFlightRoute(activeFlight, flightVm.position);
  }
}

function clearLiveRadarTimer() {
  if (state.radarPollTimer) {
    clearTimeout(state.radarPollTimer);
    state.radarPollTimer = null;
  }
}

function scheduleLiveRadarPoll() {
  clearLiveRadarTimer();
  const idleMs = Math.max(0, Date.now() - (state.lastActivityMs || Date.now()));
  const intervalMs = getAirbornePollIntervalMs({
    zoom: mapCtrl.getZoom(),
    activeTab: state.activeTab,
    isVisible: typeof document !== 'undefined' ? !document.hidden : true,
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    idleMs,
    upstreamUnavailable: state.radarUpstreamUnavailable,
    radarSource: state.radarSource,
  });

  if (!intervalMs || !state.primaryAirport) {
    const isIdlePaused =
      state.activeTab === 'airport' && idleMs >= POLL_POLICY.idlePauseAfterMs;
    const nextLabel = isIdlePaused ? 'Paused (idle) · Tap to resume' : null;
    const changed = state.liveCadenceLabel !== nextLabel;
    state.liveCadenceLabel = nextLabel;
    if (changed && isIdlePaused) renderAll();
    return;
  }

  state.liveCadenceLabel = state.radarUpstreamUnavailable
    ? `Retry ${Math.round(intervalMs / 1000)}s`
    : state.radarSource === 'airlabs'
      ? `AirLabs ${Math.round(intervalMs / 1000)}s`
      : `Air ${Math.round(intervalMs / 1000)}s · Gnd 30s`;
  state.radarPollTimer = setTimeout(async () => {
    await refreshAirportActivity({ forceGround: false });
    scheduleLiveRadarPoll();
  }, intervalMs);
}

async function refreshAirportActivity({ forceGround = true, providerOverride = null, silent = false } = {}) {
  if (!state.primaryAirport || state.radarPollInFlight) return false;
  const effectiveProvider = providerOverride || state.radarSource;
  state.radarPollInFlight = true;
  if (!state.airportActivity) state.airportLoading = true;
  syncLoadingChrome();
  if (!silent && (!state.airportActivity || forceGround)) {
    renderAll();
  }
  let succeeded = false;
  try {
    const fresh = await fetchAirportActivity(state.primaryAirport, 25, {
      provider: effectiveProvider,
      airlabsKey: state.settings.airlabsKey,
    });
    state.lastRadarFetchMs = Date.now();
    if (fresh.provider === 'unavailable') {
      state.radarUpstreamUnavailable = true;
      if (state.airportActivity) {
        // Retain last good live radar (e.g. initial AirLabs fix) during transient ADS-B outage
        if (state.airportProvider !== 'airlabs') {
          state.airportProvider = 'unavailable (showing last fix)';
        }
        return false;
      }
    } else {
      state.radarUpstreamUnavailable = false;
      succeeded = true;
    }
    const nowMs = Date.now();
    const { activity, groundUpdated } = mergeAirportActivity(state.airportActivity, fresh, {
      nowMs,
      lastGroundSyncMs: state.lastGroundSyncMs,
      forceGround,
    });
    if (groundUpdated) state.lastGroundSyncMs = nowMs;
    state.airportActivity = activity;
    state.airportUpdatedAt = fresh.fetchedAt;
    state.airportProvider = fresh.provider;
    const activeIata = state.primaryAirport?.iata?.toUpperCase() || null;
    if (activeIata) {
      let arrivalsChanged = mergeKnownArrivalObject(state.knownArrivalMap, fresh.recentArrivals, nowMs);
      if (activity?.approaching?.length) {
        recordArrivingAircraft(state.knownArrivalMap, activity.approaching, nowMs);
        arrivalsChanged = true;
      }
      if (arrivalsChanged) {
        persistKnownArrivalsForAirport(activeIata);
      }
    }
  } catch (err) {
    state.radarUpstreamUnavailable = true;
    if (!state.airportActivity) {
      state.airportProvider = err.message;
    }
  } finally {
    state.radarPollInFlight = false;
    state.airportLoading = false;
    syncLoadingChrome();
    renderAll();
  }
  return succeeded;
}

/**
 * Initial airport load strategy:
 * When the user has saved a personal AirLabs key, load first via AirLabs for instant
 * rate-limit-free startup (1 credit), then refresh Free ADS-B in the background so
 * ongoing polling stays free and picks up full ground-taxi telemetry.
 */
async function loadInitialAirportRadar() {
  if (!state.primaryAirport) return;
  const hasPersonalAirlabs = Boolean(state.settings.airlabsKey?.trim());
  if (hasPersonalAirlabs && state.radarSource !== 'airlabs') {
    const airlabsOk = await refreshAirportActivity({
      forceGround: true,
      providerOverride: 'airlabs',
    });
    // Kick off Free ADS-B silently in the background to hydrate ground taxi & keep ongoing polling free
    refreshAirportActivity({
      forceGround: true,
      providerOverride: 'free',
      silent: airlabsOk,
    }).catch(() => {});
    return;
  }
  await refreshAirportActivity({ forceGround: true });
}

async function locatePrimaryAirport() {
  state.airportLoading = true;
  syncLoadingChrome();
  renderAll();
  try {
    els.airportSubtitle.textContent = 'Locating nearest airport…';
    const coords = await getCurrentLocationOnce(4000);
    const nearest = findPrimaryAirport(coords.lat, coords.lon);
    if (nearest) {
      if (state.primaryAirport?.iata !== nearest.iata) {
        state.airportActivity = null;
        state.airportUpdatedAt = null;
        hydrateKnownArrivalsForAirport(nearest.iata);
        clearFeedback();
      }
      state.primaryAirport = nearest;
      state.atcSelectedChannelId = null;
      persist();
      renderAll();
      ensureAirportAtis(nearest);
      await loadInitialAirportRadar();
    } else {
      state.airportLoading = false;
      syncLoadingChrome();
      renderAll();
    }
  } catch (err) {
    if (!state.primaryAirport) {
      // Fallback to SFO if location denied so user still has immediate usable radar
      state.primaryAirport = findAirportByCode('SFO');
      persist();
    }
    els.airportSubtitle.textContent = `${err.message} Using ${state.primaryAirport.iata}.`;
    renderAll();
    ensureAirportAtis(state.primaryAirport);
    await loadInitialAirportRadar();
  }
}

function renderAirportSearchResults(query) {
  const matches = searchAirports(query, 6);
  els.airportSearchResults.innerHTML = matches
    .map(
      (a) => `
      <button class="search-item" data-iata="${escapeHtml(a.iata)}">
        <span><strong>${escapeHtml(a.iata)}</strong> · ${escapeHtml(a.city)}</span>
        <span class="muted small">${escapeHtml(a.name)}</span>
      </button>`
    )
    .join('');

  els.airportSearchResults.querySelectorAll('.search-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.primaryAirport = findAirportByCode(btn.dataset.iata);
      state.airportActivity = null;
      state.airportUpdatedAt = null;
      state.airportProvider = null;
      state.airportLoading = true;
      state.selectedRunway = 'ALL';
      state.atcSelectedChannelId = null;
      state.selectedStripCallsign = '';
      state.previewFlight = null;
      state.previewRequestSeq += 1;
      state.routeLookupInFlight = false;
      state.routeLookupFlightId = null;
      state.airborneSeenMap.clear();
      hydrateKnownArrivalsForAirport(state.primaryAirport?.iata);
      state.dismissedDepartureIds.clear();
      clearFeedback();
      els.airportPicker.classList.add('hidden');
      document.getElementById('btn-switch-airport')?.setAttribute('aria-expanded', 'false');
      document.getElementById('btn-locate')?.setAttribute('aria-expanded', 'false');
      persist();
      syncLoadingChrome();
      renderAll();
      ensureAirportAtis(state.primaryAirport);
      await loadInitialAirportRadar();
    });
  });
}

function upsertTrip(newTrip) {
  const idx = state.trips.findIndex((t) => t.id === newTrip.id);
  if (idx >= 0) {
    state.trips[idx] = { ...state.trips[idx], ...newTrip };
  } else {
    state.trips.unshift(newTrip);
  }
  state.activeFlightId = newTrip.id;
  persist();
}

async function handleManualFlightAdd(codeRaw, dateRaw, context = {}) {
  const parsed = parseFlightCode(codeRaw);
  const date = normalizeFlightDate(dateRaw);
  if (!parsed) {
    showFeedback('Enter a valid flight code like UA1947 or JL01.', true);
    return;
  }

  const submitBtn = els.manualForm?.querySelector('button[type="submit"]');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Adding…';
  }
  showFeedback(`Looking up ${parsed.iataCode} (${date}) via live radar & route feeds…`, false, { loading: true });
  try {
    const res = await lookupFlight(parsed.iataCode, date, state.settings, context);
    const flight = {
      ...res.flight,
      source: 'manual',
    };
    upsertTrip(flight);
    state.routeViewMode = 'saved';
    if (els.addFlightDrawer) els.addFlightDrawer.open = false;
    if (flight.routeNote) {
      showFeedback(flight.routeNote);
    } else {
      const routeLabel =
        flight.origin && flight.destination
          ? `${flight.origin.iata} → ${flight.destination.iata}`
          : flight.origin
            ? `${flight.origin.iata} → TBD`
            : 'Route not found in free DB yet';
      showFeedback(`Added ${flight.flightCode} (${routeLabel}). Tap "Cache Map" before boarding.`);
    }
    renderAll();
  } catch (err) {
    // Allow saving offline even if network is unavailable
    const offlineTrip = {
      id: `flt_${parsed.iataCode}_${date}`,
      source: 'manual',
      flightCode: parsed.iataCode,
      icaoCode: parsed.icaoCode,
      airlineName: parsed.airlineName,
      isUnited: parsed.isUnited,
      date,
      origin: null,
      destination: null,
    };
    upsertTrip(offlineTrip);
    showFeedback(`Saved ${parsed.iataCode} offline (${err.message}).`, true);
    renderAll();
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Add';
    }
  }
}

async function handleCacheFlightMap(flight) {
  if (!flight) return;
  try {
    state.cacheDownloadProgress = { completed: 0, total: 1, pct: 0 };
    renderAll();
    let lastProgressPct = -1;
    const pack = await cacheFlightMapPack(flight, (progress) => {
      state.cacheDownloadProgress = progress;
      if (progress.pct === lastProgressPct && progress.completed < progress.total) return;
      if (progress.pct - lastProgressPct < 5 && progress.completed < progress.total) return;
      lastProgressPct = progress.pct;
      const bar = els.activeFlightCard?.querySelector('.r2-cache-progress .progress-fill');
      const label = els.activeFlightCard?.querySelector('.r2-cache-progress .muted');
      if (bar && label) {
        bar.style.width = `${progress.pct}%`;
        label.textContent = `Downloading ${progress.completed}/${progress.total} tiles (${progress.pct}%)…`;
      }
    });
    state.cacheDownloadProgress = null;
    if (pack.completed) {
      state.cachedPacks[flight.id] = pack;
      persist();
      showFeedback(
        `Cached ${pack.cachedTiles} tiles for ${flight.flightCode} (detailed ${flight.origin.iata}/${flight.destination.iata} + zoomed-out corridor).`
      );
    } else if (pack.quotaExceeded) {
      showFeedback('Device storage full — could not finish caching offline map.', true);
    } else if (pack.rateLimited) {
      showFeedback('Map tile server rate-limited — try caching again in a minute.', true);
    } else {
      showFeedback(`Map cache incomplete (${pack.cachedTiles}/${pack.totalTiles} tiles) — try again on Wi-Fi.`, true);
    }
    renderAll();
  } catch (err) {
    state.cacheDownloadProgress = null;
    showFeedback(err.message, true);
    renderAll();
  }
}

async function handleDeleteFlightCache(flight) {
  if (!flight) return;
  await deleteFlightMapPack(flight.id);
  delete state.cachedPacks[flight.id];
  persist();
  renderAll();
}

async function handleRemoveFlight(flight) {
  if (!flight) return;
  const wasActive = state.routeViewMode !== 'preview' && flight.id === state.activeFlightId;
  await deleteFlightMapPack(flight.id).catch(() => {});
  delete state.cachedPacks[flight.id];
  delete state.unitedTelemetryByFlight[flight.id];
  state.trips = state.trips.filter((t) => t.id !== flight.id);
  state.activeFlightId = state.trips[0]?.id || null;
  if (wasActive) clearFeedback();
  persist();
  renderAll();
}

async function importResolvedCalendarFlights(imported, label = 'Google Calendar') {
  if (!imported.length) {
    showFeedback(`No upcoming flights found in ${label}.`);
    return;
  }

  for (const item of imported) {
    let origin = item.originIata ? findAirportByCode(item.originIata) : null;
    let destination = item.destIata ? findAirportByCode(item.destIata) : null;

    if (!origin || !destination) {
      try {
        const lookedUp = await lookupFlight(item.flightCode, item.date, state.settings);
        origin = origin || lookedUp.flight.origin;
        destination = destination || lookedUp.flight.destination;
      } catch {
        // Keep calendar-only metadata if route lookup fails
      }
    }

    upsertTrip({
      ...item,
      origin,
      destination,
    });
  }

  showFeedback(`Imported ${imported.length} flight(s) from ${label}.`);
  renderAll();
}

function openCalendarModal() {
  els.calIcsUrlInput.value = state.settings.googleIcsUrl || '';
  els.calendarModal.classList.remove('hidden');
}

function closeCalendarModal() {
  els.calendarModal.classList.add('hidden');
}

async function runGoogleOAuthSync() {
  const clientId = (state.settings.googleClientId || state.runtimeConfig.googleClientId || '').trim();
  if (!clientId) {
    closeCalendarModal();
    openSettingsModal();
    showFeedback('Optional: paste a Google OAuth Client ID under Advanced, or use the zero-key .ics link.', false);
    return;
  }

  closeCalendarModal();
  showFeedback('Connecting to Google Calendar (read-only)…', false, { loading: true });
  try {
    const imported = await syncFlightsFromGoogleCalendar(clientId);
    await importResolvedCalendarFlights(imported, 'Google Calendar OAuth');
  } catch (err) {
    showFeedback(err.message, true);
  }
}

async function handleGoogleCalendarSync() {
  const oauthClientId = (state.settings.googleClientId || state.runtimeConfig.googleClientId || '').trim();
  if (oauthClientId) {
    await runGoogleOAuthSync();
    return;
  }

  if (state.settings.googleIcsUrl) {
    showFeedback('Syncing Google Calendar (.ics feed, zero API keys)…', false, { loading: true });
    try {
      const imported = await fetchFlightsFromIcsUrl(state.settings.googleIcsUrl);
      await importResolvedCalendarFlights(imported, 'Google Calendar');
    } catch (err) {
      showFeedback(err.message, true);
      openCalendarModal();
    }
    return;
  }

  openCalendarModal();
}

function applyUnitedTelemetry(telemetry, { isDemo = false, previousFlightCode = null } = {}) {
  if (!telemetry) {
    showFeedback('Could not recognize United/Panasonic flight telemetry JSON.', true);
    return;
  }

  const target = resolveUnitedTelemetryTarget(state, telemetry, {
    today: normalizeFlightDate(),
  });
  if (!target) {
    showFeedback(
      'Select a United (UA) flight or include a UA flight number in the telemetry JSON.',
      true
    );
    return;
  }

  const trip = target.trip;
  const hasTripOriginCoords = Boolean(
    trip.origin && Number.isFinite(trip.origin.lat) && Number.isFinite(trip.origin.lon)
  );
  const hasTripDestCoords = Boolean(
    trip.destination && Number.isFinite(trip.destination.lat) && Number.isFinite(trip.destination.lon)
  );
  if (!hasTripOriginCoords || !hasTripDestCoords) {
    const telOrigin = telemetry.originIata ? findAirportByCode(telemetry.originIata) : null;
    const telDest = telemetry.destIata ? findAirportByCode(telemetry.destIata) : null;
    if (telOrigin && telDest) {
      trip.origin = telOrigin;
      trip.destination = telDest;
    } else {
      if (!trip.origin && telOrigin) trip.origin = telOrigin;
      if (!trip.destination && telDest) trip.destination = telDest;
    }
  }
  if (isDemo && target.created) {
    trip.isDemoSample = true;
  }

  if (target.created) {
    upsertTrip(trip);
  } else {
    state.activeFlightId = trip.id;
  }

  state.lastUnitedTelemetry = telemetry;
  state.unitedTelemetryByFlight[trip.id] = telemetry;
  state.routeViewMode = 'saved';
  persist();
  const routeSuffix =
    trip.origin?.iata && trip.destination?.iata
      ? ` (${trip.origin.iata} → ${trip.destination.iata})`
      : '';
  if (isDemo && previousFlightCode && previousFlightCode !== trip.flightCode) {
    showFeedback(
      `Switched to sample ${trip.flightCode}${routeSuffix} because ${previousFlightCode} is not a United flight.`
    );
  } else {
    showFeedback(`Applied United Free Wi-Fi fix to ${trip.flightCode}${routeSuffix}.`);
  }
  switchTab('flights');
}

function checkUrlHashForUnitedTelemetry() {
  if (!window.location.hash || !window.location.hash.includes('inflight=')) return;
  const decoded = decodeInflightHashPayload(window.location.hash);
  if (decoded) {
    applyUnitedTelemetry(decoded);
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
}

function openSettingsModal({ focusKeyInput = false, focusAtcInput = false } = {}) {
  els.settingGoogleIcsUrl.value = state.settings.googleIcsUrl || '';
  els.settingGoogleClientId.value = state.settings.googleClientId || '';
  els.settingAirlabsKey.value = state.settings.airlabsKey || '';
  els.settingAviationstackKey.value = state.settings.aviationstackKey || '';
  els.settingAirlabsKey.type = 'password';
  if (els.btnToggleAirlabsVis) els.btnToggleAirlabsVis.textContent = 'Show';

  const activeIata = String(state.primaryAirport?.iata || 'SFO').toUpperCase();
  const savedStream = state.settings.atcByoStreams?.[activeIata] || null;
  if (els.settingsAtcAirportTag) els.settingsAtcAirportTag.textContent = activeIata;
  if (els.settingsAtcAirportName) {
    els.settingsAtcAirportName.textContent = state.primaryAirport?.name
      ? `${activeIata} (${state.primaryAirport.city || state.primaryAirport.name})`
      : activeIata;
  }
  if (els.settingAtcStreamUrl) {
    els.settingAtcStreamUrl.value = typeof savedStream === 'string' ? savedStream : savedStream?.url || '';
  }
  if (els.settingAtcStreamLabel) {
    els.settingAtcStreamLabel.value = typeof savedStream === 'object' ? savedStream?.label || '' : '';
  }
  if (els.settingAtcStreamError) {
    els.settingAtcStreamError.classList.add('hidden');
    els.settingAtcStreamError.textContent = '';
  }
  const packCount = Object.keys(state.cachedPacks || {}).length;
  const totalTiles = Object.values(state.cachedPacks || {}).reduce(
    (sum, p) => sum + (p?.cachedTiles || 0),
    0
  );
  els.cacheStorageSummary.textContent = `${packCount} pack${packCount === 1 ? '' : 's'} · ${totalTiles} tiles`;
  if (els.settingsVersionLabel) {
    const modeTag =
      document.documentElement.classList.contains('ios-standalone') ||
      window.matchMedia?.('(display-mode: standalone)').matches
        ? ' · Home Screen'
        : '';
    els.settingsVersionLabel.textContent = `${APP_VERSION_LABEL}${modeTag}`;
  }
  els.settingsModal.classList.remove('hidden');
  syncKeyHintUi();
  if (focusKeyInput) {
    setTimeout(() => els.settingAirlabsKey?.focus(), 60);
  } else if (focusAtcInput) {
    setTimeout(() => {
      els.settingAtcStreamUrl?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      els.settingAtcStreamUrl?.focus();
    }, 60);
  }
}

function closeSettingsModal() {
  els.settingsModal.classList.add('hidden');
  syncKeyHintUi();
}

function bindEvents() {
  const markActive = (evt) => {
    const prevIdleMs = Date.now() - (state.lastActivityMs || 0);
    state.lastActivityMs = Date.now();
    if (state.activeTab !== 'airport') return;
    if (evt?.target?.closest?.('[data-tab="flights"]')) return;
    if (prevIdleMs >= POLL_POLICY.idlePauseAfterMs) {
      refreshAirportActivity({ forceGround: false });
      scheduleLiveRadarPoll();
    } else if (prevIdleMs >= POLL_POLICY.idleStepDownAfterMs) {
      scheduleLiveRadarPoll();
    }
  };
  window.addEventListener('pointerdown', markActive, { passive: true });
  window.addEventListener('keydown', markActive, { passive: true });

  window.addEventListener('online', () => {
    updateNetworkBadge();
    scheduleLiveRadarPoll();
  });
  window.addEventListener('offline', () => {
    updateNetworkBadge();
    clearLiveRadarTimer();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearLiveRadarTimer();
    else {
      state.lastActivityMs = Date.now();
      if (Date.now() - state.lastRadarFetchMs >= 10_000) {
        refreshAirportActivity({ forceGround: false });
      }
      scheduleLiveRadarPoll();
    }
  });
  window.addEventListener('hashchange', checkUrlHashForUnitedTelemetry);

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  const locateBtn = document.getElementById('btn-locate');
  const switchAirportBtn = document.getElementById('btn-switch-airport');
  const toggleAirportPicker = ({ forceOpen = false } = {}) => {
    if (state.activeTab !== 'airport') {
      switchTab('airport');
      forceOpen = true;
    }
    const willOpen = forceOpen ? true : els.airportPicker.classList.contains('hidden');
    els.airportPicker.classList.toggle('hidden', !willOpen);
    switchAirportBtn?.setAttribute('aria-expanded', String(willOpen));
    locateBtn?.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      sheetCurtain.toDefault(true);
      renderAirportSearchResults(els.airportSearchInput.value);
      els.airportSearchInput.focus();
    }
  };

  locateBtn?.addEventListener('click', () => {
    toggleAirportPicker();
  });
  document.getElementById('btn-locate-gps')?.addEventListener('click', () => {
    els.airportPicker.classList.add('hidden');
    switchAirportBtn?.setAttribute('aria-expanded', 'false');
    locateBtn?.setAttribute('aria-expanded', 'false');
    sheetCurtain.expand(true);
    locatePrimaryAirport();
  });
  document.getElementById('btn-refresh-radar').addEventListener('click', () => {
    state.dismissedDepartureIds.clear();
    refreshAirportActivity({ forceGround: true });
  });
  document.getElementById('btn-fit-map').addEventListener('click', () => {
    sheetCurtain.expand(true);
    mapCtrl.fitLastBounds();
  });

  els.toggleCommercialOnly?.addEventListener('change', (e) => {
    state.settings.commercialOnly = Boolean(e.target.checked);
    persist();
    renderAll();
  });

  els.quickWatchForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = els.quickWatchInput.value.trim();
    if (!raw) return;
    const parsed = parseFlightCode(raw);
    state.watchedFlightCode = parsed ? parsed.iataCode : raw.toUpperCase();
    state.selectedStripCallsign = state.watchedFlightCode;
    persist();
    renderAll();
    const found = findWatchedAircraftInActivity(state.airportActivity, state.watchedFlightCode);
    if (found) {
      mapCtrl.focusAircraft(found);
      await loadTransientRoutePreview(
        state.watchedFlightCode,
        normalizeFlightDate(),
        { airportIata: state.primaryAirport?.iata || null, phase: found.phase || null },
        found
      );
    } else {
      await refreshAirportActivity({ forceGround: true });
      const after = findWatchedAircraftInActivity(state.airportActivity, state.watchedFlightCode);
      if (after) {
        state.selectedStripCallsign = state.watchedFlightCode;
        renderAll();
        mapCtrl.focusAircraft(after);
        await loadTransientRoutePreview(
          state.watchedFlightCode,
          normalizeFlightDate(),
          { airportIata: state.primaryAirport?.iata || null, phase: after.phase || null },
          after
        );
      }
    }
  });

  switchAirportBtn?.addEventListener('click', () => {
    toggleAirportPicker();
  });

  els.airportSearchInput.addEventListener('input', (e) => {
    renderAirportSearchResults(e.target.value);
  });

  els.manualForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await handleManualFlightAdd(els.inputFlightCode.value, els.inputFlightDate.value);
  });

  document.getElementById('btn-gcal-sync').addEventListener('click', handleGoogleCalendarSync);

  document.getElementById('btn-copy-bookmarklet').addEventListener('click', async () => {
    const bm = buildUnitedBookmarklet(window.location.origin);
    try {
      await navigator.clipboard.writeText(bm);
      alert(
        'United Bookmarklet copied!\n\nOn iPhone Safari:\n1. Bookmark any page and edit its URL to paste this bookmarklet.\n2. While on United free Wi-Fi (unitedwifi.com), tap the bookmark to push live position here.'
      );
    } catch {
      prompt('Copy this United Bookmarklet:', bm);
    }
  });

  document.getElementById('btn-apply-united-json').addEventListener('click', () => {
    const parsed = parseUnitedInflightPayload(els.unitedJsonInput.value);
    applyUnitedTelemetry(parsed);
  });

  document.getElementById('btn-demo-united').addEventListener('click', () => {
    const active = getActiveFlight();
    const activeUnited = active?.isUnited ? active : null;
    const demoCode = activeUnited?.flightCode || 'UA1947';
    const target = resolveUnitedTelemetryTarget(
      state,
      { flightCode: demoCode },
      { today: normalizeFlightDate() }
    );
    const targetTrip = target?.trip || null;
    const sample = buildUnitedSampleTelemetry({
      flightCode: demoCode,
      origin: targetTrip?.origin || activeUnited?.origin || null,
      destination: targetTrip?.destination || activeUnited?.destination || null,
      defaultOrigin: findAirportByCode('SFO'),
      defaultDest: findAirportByCode('EWR'),
    });
    const previousFlightCode =
      active && !active.isUnited && active.flightCode ? active.flightCode : null;
    applyUnitedTelemetry(sample, { isDemo: true, previousFlightCode });
  });

  document.getElementById('btn-settings').addEventListener('click', () => openSettingsModal());
  els.atcRadioPill?.addEventListener('click', () => {
    state.atcDeckOpen = !state.atcDeckOpen;
    renderAtcRadio();
    if (state.atcDeckOpen) {
      ensureAirportAtis(state.primaryAirport);
    }
  });
  els.atcDeckBackdrop?.addEventListener('click', () => {
    state.atcDeckOpen = false;
    renderAtcRadio();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.atcDeckOpen) {
        state.atcDeckOpen = false;
        renderAtcRadio();
      } else if (els.airportPicker && !els.airportPicker.classList.contains('hidden')) {
        els.airportPicker.classList.add('hidden');
        switchAirportBtn?.setAttribute('aria-expanded', 'false');
        locateBtn?.setAttribute('aria-expanded', 'false');
      }
    }
  });
  els.btnClearAtcStream?.addEventListener('click', () => {
    if (els.settingAtcStreamUrl) els.settingAtcStreamUrl.value = '';
    if (els.settingAtcStreamLabel) els.settingAtcStreamLabel.value = '';
    if (els.settingAtcStreamError) {
      els.settingAtcStreamError.classList.add('hidden');
      els.settingAtcStreamError.textContent = '';
    }
  });
  document.getElementById('btn-open-key-hint')?.addEventListener('click', () => {
    openSettingsModal({ focusKeyInput: true });
  });
  document.getElementById('btn-dismiss-key-hint')?.addEventListener('click', () => {
    state.settings.keyHintDismissed = true;
    persist();
    syncKeyHintUi();
  });
  els.btnToggleAirlabsVis?.addEventListener('click', () => {
    const showing = els.settingAirlabsKey.type === 'text';
    els.settingAirlabsKey.type = showing ? 'password' : 'text';
    els.btnToggleAirlabsVis.textContent = showing ? 'Show' : 'Hide';
  });
  document.getElementById('btn-close-settings').addEventListener('click', closeSettingsModal);
  document.getElementById('settings-backdrop').addEventListener('click', closeSettingsModal);

  document.getElementById('btn-save-settings').addEventListener('click', () => {
    const activeIata = String(state.primaryAirport?.iata || 'SFO').toUpperCase();
    const rawStreamUrl = els.settingAtcStreamUrl?.value?.trim() || '';
    const rawStreamLabel = els.settingAtcStreamLabel?.value?.trim() || '';
    const streamCheck = validateByoStreamUrl(rawStreamUrl);
    if (!streamCheck.valid) {
      if (els.settingAtcStreamError) {
        els.settingAtcStreamError.textContent = streamCheck.error;
        els.settingAtcStreamError.classList.remove('hidden');
      }
      els.settingAtcStreamUrl?.focus?.({ preventScroll: true });
      els.settingAtcStreamError?.scrollIntoView?.({ block: 'center', behavior: 'auto' });
      return;
    }
    if (els.settingAtcStreamError) {
      els.settingAtcStreamError.classList.add('hidden');
      els.settingAtcStreamError.textContent = '';
    }

    const nextStreams = { ...(state.settings.atcByoStreams || {}) };
    if (streamCheck.url) {
      nextStreams[activeIata] = rawStreamLabel
        ? { url: streamCheck.url, label: rawStreamLabel.slice(0, 60) }
        : { url: streamCheck.url };
    } else {
      delete nextStreams[activeIata];
    }

    const prevAirlabsKey = state.settings.airlabsKey;
    state.settings.googleIcsUrl = els.settingGoogleIcsUrl.value.trim();
    state.settings.googleClientId = els.settingGoogleClientId.value.trim();
    state.settings.airlabsKey = els.settingAirlabsKey.value.trim();
    state.settings.aviationstackKey = els.settingAviationstackKey.value.trim();
    state.settings.atcByoStreams = nextStreams;
    if (state.settings.airlabsKey || state.settings.aviationstackKey) {
      state.settings.keyHintDismissed = true;
    }
    if (!state.settings.airlabsKey && !state.runtimeConfig.hasServerScheduleKeys && state.radarSource === 'airlabs') {
      state.radarSource = 'free';
    }
    persist();
    updateNetworkBadge();
    closeSettingsModal();
    renderAll();
    if (
      state.settings.airlabsKey &&
      state.settings.airlabsKey !== prevAirlabsKey &&
      state.primaryAirport &&
      (state.radarUpstreamUnavailable || !state.airportActivity || (state.airportActivity.counts?.total ?? 0) === 0)
    ) {
      loadInitialAirportRadar().catch(() => {});
    }
  });

  document.getElementById('btn-close-calendar').addEventListener('click', closeCalendarModal);
  document.getElementById('calendar-backdrop').addEventListener('click', closeCalendarModal);
  document.getElementById('btn-oauth-from-modal').addEventListener('click', runGoogleOAuthSync);

  document.getElementById('btn-sync-ics-url').addEventListener('click', async () => {
    const icsUrl = els.calIcsUrlInput.value.trim();
    if (!icsUrl) {
      showFeedback('Paste your Google Calendar Secret iCal (.ics) URL first.', true);
      return;
    }
    state.settings.googleIcsUrl = icsUrl;
    persist();
    closeCalendarModal();
    showFeedback('Syncing Google Calendar (.ics feed)…', false, { loading: true });
    try {
      const imported = await fetchFlightsFromIcsUrl(icsUrl);
      await importResolvedCalendarFlights(imported, 'Google Calendar');
    } catch (err) {
      showFeedback(err.message, true);
    }
  });

  els.calIcsFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showFeedback('Calendar .ics file exceeds 2 MB limit.', true);
      els.calIcsFileInput.value = '';
      return;
    }
    const text = await file.text();
    const imported = extractFlightsFromIcs(text, { includePast: true });
    closeCalendarModal();
    await importResolvedCalendarFlights(imported, file.name);
    els.calIcsFileInput.value = '';
  });

  document.getElementById('btn-import-paste').addEventListener('click', async () => {
    const rawPaste = (els.calPasteInput.value || '').slice(0, 65536);
    const imported = extractFlightsFromPastedText(
      rawPaste,
      normalizeFlightDate(els.inputFlightDate.value)
    );
    closeCalendarModal();
    els.calPasteInput.value = '';
    await importResolvedCalendarFlights(imported, 'pasted itinerary');
  });

  document.getElementById('btn-prune-caches').addEventListener('click', async () => {
    const { updatedPacks, removedCount } = await pruneExpiredFlightCaches(state.cachedPacks);
    state.cachedPacks = updatedPacks;
    persist();
    els.cacheStorageSummary.textContent = `Pruned ${removedCount} expired pack(s).`;
    renderAll();
  });

  document.getElementById('btn-clear-caches').addEventListener('click', async () => {
    await clearAllFlightCaches();
    state.cachedPacks = {};
    persist();
    els.cacheStorageSummary.textContent = 'All offline map caches cleared.';
    renderAll();
  });

  els.btnReloadApp?.addEventListener('click', async () => {
    const btn = els.btnReloadApp;
    btn.disabled = true;
    btn.textContent = 'Reloading…';
    try {
      if (navigator.onLine) {
        // Trigger SW update check and clear stale app-shell caches (preserving offline flight-tiles-* packs)
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
          await Promise.all(regs.map((r) => r.update().catch(() => {})));
        }
        if ('caches' in window) {
          const keys = await caches.keys().catch(() => []);
          await Promise.all(
            keys
              .filter((k) => k.startsWith('skyline-shell-'))
              .map((k) => caches.delete(k).catch(() => {}))
          );
        }
      }
    } finally {
      window.location.reload();
    }
  });
}

async function bootstrap() {
  els.inputFlightDate.value = normalizeFlightDate();
  updateNetworkBadge();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const initialAirport = state.primaryAirport || findAirportByCode('SFO');
  sheetCurtain.init();
  mapCtrl.setVisibleMapHeightProvider(() => sheetCurtain.getVisibleMapHeightPx());
  mapCtrl.init(initialAirport.lat, initialAirport.lon);
  mapCtrl.onZoomChange(() => scheduleLiveRadarPoll());

  bindEvents();
  checkUrlHashForUnitedTelemetry();
  syncLoadingChrome();
  renderAll();

  // Run non-critical startup housekeeping in parallel so live flight radar starts immediately
  fetchRuntimeConfig()
    .then((cfg) => {
      state.runtimeConfig = cfg;
      updateNetworkBadge();
    })
    .catch(() => {});

  pruneExpiredFlightCaches(state.cachedPacks)
    .then(({ updatedPacks, removedCount }) => {
      state.cachedPacks = updatedPacks;
      if (removedCount > 0) {
        persist();
        renderAll();
      }
    })
    .catch(() => {});

  if (!state.primaryAirport) {
    await locatePrimaryAirport();
  } else {
    ensureAirportAtis(state.primaryAirport);
    await loadInitialAirportRadar();
  }
  scheduleLiveRadarPoll();
}

bootstrap();
