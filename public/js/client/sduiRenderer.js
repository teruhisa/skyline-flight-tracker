import { renderAirlineIconSvg } from '../domain/airlineIcon.js';
import { renderPhaseIconSvg } from '../domain/phaseIcon.js';
import { formatClockInTimeZone } from '../domain/airportTimezone.js';
import { renderBiCompaxChronographSvg } from '../domain/pilotChronograph.js';
import { renderAircraftSilhouetteSvg, renderWeatherIconSvg } from '../domain/routeBriefing.js';
import { renderAnimatedStripBay } from './stripMotion.js';

/**
 * Pure thin DOM renderer for uibuilder.v1 view models produced by presenter.js.
 * Styled with Braun Atelier typography, flat airline emblem icons & Boarding Stub dividers.
 */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderAzimuthScopeSvg(size = 'lg') {
  if (size === 'sm') {
    return `<svg class="l2-scope-svg-sm" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="rgba(24,23,21,0.22)" stroke-width="1.2"/>
      <g class="l2-needle-sm">
        <line x1="8" y1="8" x2="8" y2="2" stroke="#D9531E" stroke-width="1.6" stroke-linecap="round"/>
      </g>
      <circle cx="8" cy="8" r="1.3" fill="#181715"/>
    </svg>`;
  }
  return `<svg class="l2-scope-svg" width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
    <circle cx="18" cy="18" r="16" fill="#FFFFFF" stroke="rgba(24,23,21,0.18)" stroke-width="1.2"/>
    <circle cx="18" cy="18" r="10" fill="none" stroke="rgba(24,23,21,0.12)" stroke-width="1" stroke-dasharray="2 2"/>
    <line x1="18" y1="3" x2="18" y2="33" stroke="rgba(24,23,21,0.1)" stroke-width="1"/>
    <line x1="3" y1="18" x2="33" y2="18" stroke="rgba(24,23,21,0.1)" stroke-width="1"/>
    <circle cx="24" cy="12" r="1.8" fill="#D9531E" class="l2-blip-1"/>
    <circle cx="12" cy="23" r="1.6" fill="#2E6F5E" class="l2-blip-2"/>
    <g class="l2-needle">
      <path d="M18 18 L18 3 A15 15 0 0 1 30 9 Z" fill="rgba(217,83,30,0.18)"/>
      <line x1="18" y1="18" x2="18" y2="3.5" stroke="#D9531E" stroke-width="1.8" stroke-linecap="round"/>
    </g>
    <circle cx="18" cy="18" r="2" fill="#181715"/>
  </svg>`;
}

export function renderAirportView(vm, elements, handlers) {
  elements.airportTitle.textContent = vm.header.title;
  elements.airportSubtitle.textContent = vm.header.subtitle;

  elements.activityChips.innerHTML = vm.summaryChips
    .map(
      (chip) => `
      <button class="chip ${chip.active ? 'active' : ''}" data-filter="${escapeHtml(chip.filter)}" data-tone="${escapeHtml(chip.tone || 'neutral')}" aria-label="${escapeHtml(chip.ariaLabel || chip.label)}">
        ${chip.iconPhase ? `<span class="chip-icon">${renderPhaseIconSvg(chip.iconPhase, 14)}</span>` : ''}
        <span>${escapeHtml(chip.label)}</span>
        <span class="chip-count">${chip.count}</span>
      </button>`
    )
    .join('');

  elements.activityChips.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => handlers.onFilterChange(btn.dataset.filter));
  });

  // Render active runways & runway queue filter pills
  if (elements.runwayBar && vm.runwaySummary) {
    const depStr = vm.runwaySummary.departures.length ? vm.runwaySummary.departures.join('·') : '—';
    const arrStr = vm.runwaySummary.arrivals.length ? vm.runwaySummary.arrivals.join('·') : '—';
    const pills = ['ALL', ...vm.runwaySummary.availableRunways];
    elements.runwayBar.innerHTML = `
      <div class="rwy-config mono">DEP ${escapeHtml(depStr)} · ARR ${escapeHtml(arrStr)}</div>
      <div class="rwy-pills">
        ${pills
          .map(
            (id) => `
          <button class="rwy-pill ${vm.runwaySummary.selectedRunway === id ? 'active' : ''}" data-rwy="${escapeHtml(id)}">
            ${id === 'ALL' ? 'All RWY' : `RWY ${escapeHtml(id)}`}
          </button>`
          )
          .join('')}
      </div>`;
    elements.runwayBar.querySelectorAll('.rwy-pill').forEach((btn) => {
      btn.addEventListener('click', () => handlers.onRunwayChange?.(btn.dataset.rwy));
    });
  }

  const updatedLabel = vm.isInitialLoading
    ? 'Scanning 25 NM…'
    : vm.header.updatedAt
      ? `Live ${new Date(vm.header.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
      : 'Not polled yet';
  const cadenceLabel = vm.header.liveCadenceLabel || (vm.header.provider ? `Feed: ${vm.header.provider}` : '');
  const refreshingBadge =
    vm.isRefreshing && !vm.isInitialLoading
      ? `<span class="meta-refreshing" data-testid="radar-refresh-indicator">${renderAzimuthScopeSvg('sm')}<span>Updating</span></span>`
      : '';
  elements.activityMeta.innerHTML = `<span class="meta-left">${escapeHtml(updatedLabel)}${refreshingBadge}</span><span>${escapeHtml(cadenceLabel)}</span>`;

  if (vm.isInitialLoading && !vm.rows.length) {
    elements.activityList.innerHTML = `
      <div class="atc-strip-bay atc-loading-bay" data-testid="airport-loading-indicator" role="status" aria-live="polite" aria-busy="true">
        <div class="l2-scope-card">
          ${renderAzimuthScopeSvg('lg')}
          <div class="l2-scope-copy">
            <div class="mono l2-scope-title">${escapeHtml(vm.loadingMessage || 'SCANNING 25 NM')}</div>
            <div class="l2-scope-sub">Reading live ADS-B transponders…</div>
          </div>
        </div>
        ${[0, 1]
          .map(
            () => `
          <div class="atc-skeleton-strip l2-slot" aria-hidden="true">
            <div class="atc-bar"></div>
            <div class="atc-cell"><div class="skel-line skel-w-lg"></div></div>
            <div class="atc-rule"></div>
            <div class="atc-cell"><div class="skel-line skel-w-md"></div></div>
            <div class="atc-rule"></div>
            <div class="atc-cell atc-cell-metric"><div class="skel-line skel-w-md skel-right"></div></div>
          </div>`
          )
          .join('')}
      </div>`;
    return;
  }

  if (!vm.rows.length) {
    const es = vm.emptyState || { kind: 'empty', title: null, message: vm.emptyMessage, action: null };
    const isUnavailable = es.kind === 'unavailable';
    const renderActionBtn = (act, testId, extraClass = '') =>
      act
        ? `<button type="button" class="pill-btn small-btn empty-state-btn ${extraClass}" data-testid="${testId}" data-action-type="${escapeHtml(act.type)}"${act.filter ? ` data-action-filter="${escapeHtml(act.filter)}"` : ''}>${escapeHtml(act.label)}</button>`
        : '';
    const primaryBtn = renderActionBtn(es.action, 'empty-state-action');
    const secondaryBtn = renderActionBtn(es.secondaryAction, 'empty-state-secondary-action', 'accent');
    const actionsRow =
      primaryBtn || secondaryBtn
        ? `<div class="empty-state-actions">${primaryBtn}${secondaryBtn}</div>`
        : '';
    elements.activityList.innerHTML = `
      <div class="empty-state ${isUnavailable ? 'is-unavailable' : ''}" data-testid="airport-empty-state" data-empty-kind="${escapeHtml(es.kind || 'empty')}">
        ${es.title ? `<div class="empty-state-title mono">${escapeHtml(es.title)}</div>` : ''}
        <div class="empty-state-msg">${escapeHtml(es.message || vm.emptyMessage)}</div>
        ${actionsRow}
      </div>`;
    const bindAction = (sel, act) => {
      const btn = elements.activityList.querySelector?.(sel);
      if (!btn || !act) return;
      btn.addEventListener('click', () => {
        if (act.type === 'retry') handlers.onRetryRadar?.();
        else if (act.type === 'show_all') handlers.onShowAllTraffic?.();
        else if (act.type === 'clear_runway') handlers.onRunwayChange?.('ALL');
        else if (act.type === 'use_airlabs') handlers.onUseAirlabsRadar?.();
        else if (act.type === 'use_free_adsb') handlers.onUseFreeRadar?.();
        else if (act.type === 'switch_filter' && act.filter) {
          handlers.onFilterChange?.(act.filter);
        }
      });
    };
    bindAction('[data-testid="empty-state-action"]', es.action);
    bindAction('[data-testid="empty-state-secondary-action"]', es.secondaryAction);
    return;
  }

  // Render A2 / C2 Recessed Electronic ATC Strip Bay with keyed FLIP motion
  const bayKey = `${vm.runwaySummary?.selectedRunway || 'ALL'}:${vm.summaryChips?.find((c) => c.active)?.filter || 'queue_dep'}`;
  renderAnimatedStripBay(
    elements.activityList,
    vm.rows,
    bayKey,
    (row, diff) => {
      const iconSvg = renderAirlineIconSvg(row.icaoCode || row.callsign, row.airlineName, 22);
      const rwyText = row.runwayId ? `RWY ${escapeHtml(row.runwayId)}` : 'AIRFIELD';
      const rankText = row.queueLabel ? escapeHtml(row.queueLabel) : escapeHtml(row.phaseLabel || '');
      const rankTick = diff.rankChanged || diff.phaseChanged ? ' metric-tick' : '';
      const valTick = diff.metricChanged ? ' metric-tick' : '';
      return `
        <div class="atc-bar"></div>
        <div class="atc-cell atc-cell-id">
          <div class="atc-id-top">
            ${iconSvg}
            <span class="mono atc-callsign">${escapeHtml(row.callsign)}</span>
            ${row.isRegional ? '<span class="atc-reg-tag mono" data-testid="atc-reg-tag">REG</span>' : ''}
            ${row.isWatched ? '<span class="atc-you-pill mono">YOU</span>' : ''}
          </div>
          <div class="atc-sub mono">${escapeHtml(row.aircraftType || 'ACFT')} · ${escapeHtml(row.phaseLabel || '')}</div>
        </div>
        <div class="atc-rule"></div>
        <div class="atc-cell atc-cell-rwy">
          <div class="atc-rwy-id mono">${rwyText}</div>
          <div class="atc-rank mono${rankTick}">${rankText}</div>
        </div>
        <div class="atc-rule"></div>
        <div class="atc-cell atc-cell-metric">
          <div class="atc-metric-val mono${valTick}">${escapeHtml(row.altText)}</div>
          <div class="atc-sub mono${valTick}">${escapeHtml(row.vrateText)}</div>
        </div>`;
    },
    (callsign, phase) => handlers.onTrackCallsign(callsign, phase),
    {
      onSwipeDequeue: (stripId, callsign) => handlers.onSwipeDequeue?.(stripId, callsign),
    }
  );
}

export function renderFlightDetailCard(vm, container, handlers, cacheProgress = null) {
  if (!container) return;
  if (!vm || vm.screen === 'flight_detail_empty') {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  container.classList.remove('hidden');
  const pos = vm.position;
  const plan = vm.offlineMap.planSummary;
  const isCached = vm.offlineMap.isCached;
  const gpsActive = Boolean(vm.inflightTools?.gpsActive);
  const airlineIcon = renderAirlineIconSvg(vm.icaoCode || vm.flightCode, vm.airlineName, 24);

  const depTime = formatClockInTimeZone(
    vm.schedule?.depTimeUtc || vm.schedule?.departureTime || vm.route?.departureIso,
    vm.route.originTimeZone
  );
  const arrTime = formatClockInTimeZone(
    vm.schedule?.arrTimeUtc || vm.schedule?.arrivalTime || vm.route?.arrivalIso,
    vm.route.destTimeZone
  );
  const depGateParts = [
    vm.schedule?.depTerminal ? `T${vm.schedule.depTerminal}` : '',
    vm.schedule?.depGate ? `Gate ${vm.schedule.depGate}` : '',
  ].filter(Boolean);
  const arrGateParts = [
    vm.schedule?.arrTerminal ? `T${vm.schedule.arrTerminal}` : '',
    vm.schedule?.arrGate ? `Gate ${vm.schedule.arrGate}` : '',
  ].filter(Boolean);
  const depGateText = depGateParts.join(' · ');
  const arrGateText = arrGateParts.join(' · ');

  const statusParts = [
    vm.displayStatus ||
      (vm.schedule?.status ? vm.schedule.status : vm.isTemporaryPreview ? 'Airport Preview' : 'Tracked'),
    vm.schedule?.delayMin > 0 ? `+${vm.schedule.delayMin}m` : '',
    vm.route.distanceKm ? `${vm.route.distanceKm.toLocaleString()} km` : '',
  ].filter(Boolean);

  const offlineShortText = isCached
    ? 'Cached ✓'
    : plan
      ? `${plan.totalTiles} tiles`
      : 'Online';

  const headerRight = vm.isTemporaryPreview
    ? `<button id="btn-save-preview" class="primary-btn small-btn r2-track-btn" data-testid="save-preview-btn">Track</button>`
    : `<div class="r2-saved-actions">
        <span class="badge emerald">SAVED</span>
        <button id="btn-remove-flight" class="r2-icon-x" aria-label="Remove saved flight" title="Remove">✕</button>
      </div>`;

  const cacheBtnDisabled = !plan || Boolean(cacheProgress);

  const dc = vm.dualClock;
  const dualClockHtml =
    dc && dc.showDualClock
      ? `
      <!-- T1-A · Braun Two-Row Lock Dual-Clock Strip -->
      <div class="t1a-chrono-bar" data-testid="t1a-dual-clock">
        <div class="t1a-col">
          <div class="t1a-eyebrow mono">LOCAL · ${escapeHtml(dc.localTzAbbr)}</div>
          <div class="t1a-time mono">${escapeHtml(dc.localTime)}</div>
        </div>
        <div class="t1a-offset-pill mono">${escapeHtml(dc.offsetLabel)}</div>
        <div class="t1a-col t1a-col-right">
          <div class="t1a-eyebrow mono">
            <span>${escapeHtml(dc.destIata)} · ${escapeHtml(dc.destTzAbbr)}</span>
            ${dc.dayDeltaLabel ? `<span class="t1a-day-delta">${escapeHtml(dc.dayDeltaLabel)}</span>` : ''}
          </div>
          <div class="t1a-time mono">${escapeHtml(dc.destTime)}</div>
        </div>
      </div>`
      : '';

  const chronoSvg = renderBiCompaxChronographSvg({
    altFt: pos?.altFt ?? null,
    groundSpeedKt: pos?.groundSpeedKt ?? null,
    verticalRateFpm: vm.verticalRateFpm,
  });

  const br = vm.briefing;
  const briefingHtml = br
    ? `
    <!-- D2-C · Time-Indexed Arrival Milestone Rail -->
    <div class="r2-card d2c-card" data-testid="d2c-arrival-timetable">
      <div class="d2c-head">
        <span class="d2c-head-title mono">ARRIVAL TIMETABLE · ${escapeHtml(br.destIata)}</span>
        <span class="d2c-head-meta mono ${br.opsTone === 'amber' ? 'is-amber' : ''}">${escapeHtml(br.headerMeta)}</span>
      </div>
      <div class="d2c-rows">
        <!-- Row 1: Airframe -->
        <div class="d2c-row" data-testid="d2c-row-airframe">
          <div class="d2c-clock mono">${escapeHtml(br.airframe.clockLabel)}</div>
          <div class="d2c-spine" aria-hidden="true">
            <span class="d2c-dot is-carbon"></span>
            <span class="d2c-line"></span>
          </div>
          <div class="d2c-body">
            <div class="d2c-title">${escapeHtml(br.airframe.model)}</div>
            ${br.airframe.subLine ? `<div class="d2c-meta mono">${escapeHtml(br.airframe.subLine)}</div>` : ''}
            <div class="d2c-sub">${escapeHtml(br.airframe.comfortLine)}</div>
          </div>
          <div class="d2c-anchor">
            <div class="d2c-anchor-val mono">${escapeHtml(br.airframe.regLabel)}</div>
            <div class="d2c-anchor-visual">${renderAircraftSilhouetteSvg(br.airframe.isWidebody)}</div>
          </div>
        </div>

        <!-- Row 2: Destination Weather at Arrival -->
        <div class="d2c-row" data-testid="d2c-row-weather">
          <div class="d2c-clock mono is-accent">${escapeHtml(br.weather.clockLabel)}</div>
          <div class="d2c-spine" aria-hidden="true">
            <span class="d2c-dot ${br.weather.rulesTone === 'amber' ? 'is-amber' : 'is-accent'}"></span>
            <span class="d2c-line"></span>
          </div>
          <div class="d2c-body">
            <div class="d2c-title-row">
              <span class="d2c-title">${escapeHtml(br.weather.cond)}</span>
              ${br.weather.flightRules ? `<span class="d2c-pill mono ${br.weather.rulesTone === 'amber' ? 'is-amber' : 'is-sage'}">${escapeHtml(br.weather.flightRules)}</span>` : ''}
            </div>
            <div class="d2c-meta mono">${escapeHtml(br.weather.metaLine)}</div>
            ${br.weather.wearCue ? `<div class="d2c-sub is-ink">${escapeHtml(br.weather.wearCue)}</div>` : ''}
          </div>
          <div class="d2c-anchor">
            <button id="btn-d2c-temp-unit" type="button" class="d2c-temp-btn mono" data-testid="d2c-temp-unit-btn" title="Switch °F / °C">
              ${escapeHtml(br.weather.tempDisplay)}
            </button>
            <div class="d2c-anchor-visual">
              ${br.weather.isLoading ? renderAzimuthScopeSvg('sm') : renderWeatherIconSvg(br.weather.icon, 16)}
            </div>
          </div>
        </div>

        <!-- Row 3: Arrival Airport, Gate & City Curb -->
        <div class="d2c-row" data-testid="d2c-row-arrival">
          <div class="d2c-clock mono is-sage">${escapeHtml(br.arrival.clockLabel)}</div>
          <div class="d2c-spine" aria-hidden="true">
            <span class="d2c-dot is-sage"></span>
          </div>
          <div class="d2c-body">
            <div class="d2c-title">${escapeHtml(br.arrival.airportName)}</div>
            <div class="d2c-meta mono">${escapeHtml(br.arrival.metaLine)}</div>
            <div class="d2c-sub is-ink">${escapeHtml(br.arrival.transitLine)}</div>
          </div>
          <div class="d2c-anchor">
            <div class="d2c-anchor-val mono is-sage">${escapeHtml(br.arrival.gateShort)}</div>
            <div class="d2c-anchor-sub mono">${escapeHtml(br.arrival.curbEtaLabel)}</div>
          </div>
        </div>
      </div>
    </div>`
    : '';

  const routeLoadingHtml = vm.isLoadingRoute
    ? `
    <div class="r2-route-loading l2-route-loading" data-testid="route-loading-indicator" role="status" aria-live="polite" aria-busy="true">
      ${renderAzimuthScopeSvg('sm')}
      <span class="mono l2-route-loading-text">RESOLVING FLIGHT PLAN · ${escapeHtml(vm.flightCode)}</span>
    </div>`
    : '';

  const isSimplified = Boolean(!vm.hasKnownDestination && vm.simplifiedRoute);
  const sr = vm.simplifiedRoute;
  const headerRouteText = isSimplified
    ? sr.originIata && sr.originIata !== 'LIVE' && sr.originIata !== 'SCHED'
      ? `from ${sr.originIata}`
      : sr.isScheduled
        ? 'Scheduled'
        : 'Live Radar'
    : `${vm.route.originIata} → ${vm.route.destIata}`;
  const regionalBadgeHtml = vm.isRegional
    ? '<span class="r2-reg-pill mono" data-testid="route-regional-badge">REGIONAL</span>'
    : '';
  const stripBarClass = vm.isTemporaryPreview
    ? vm.isRegional
      ? 'preview regional'
      : 'preview'
    : 'saved';

  const leftGridCardHtml = isSimplified
    ? `
      <!-- R1 Simplified Single-Anchor Origin + Heading + Airframe Card -->
      <div class="r2-card r1-origin-card" data-testid="r1-simplified-route">
        <div class="r1-origin-top">
          <div class="r1-origin-head">
            <span class="r1-eyebrow mono">${escapeHtml(sr.anchorLabel)}</span>
            <span class="r1-live-pill mono">${escapeHtml(sr.statusPillLabel || 'LIVE RADAR')}</span>
          </div>
          <div class="r1-origin-iata mono">${escapeHtml(sr.originIata)}</div>
          ${sr.originCity ? `<div class="r1-origin-city">${escapeHtml(sr.originCity)}</div>` : ''}
          <div class="r1-telemetry mono">${escapeHtml(sr.telemetryLine)}</div>
        </div>
        <div class="r1-airframe-foot">
          <div class="r1-airframe-head">
            <span class="r1-airframe-model">${escapeHtml(sr.airframeModel)}</span>
            <span class="r1-airframe-reg mono">${escapeHtml(sr.airframeReg)}</span>
          </div>
          ${sr.airframeComfort ? `<div class="r1-airframe-note">${escapeHtml(sr.airframeComfort)}</div>` : ''}
        </div>
      </div>`
    : `
      <div class="r2-card r2-leg-card">
        <div class="r2-leg-body">
          <div class="r2-leg-spine" aria-hidden="true">
            <span class="r2-dot-origin"></span>
            <span class="r2-line-dashed"></span>
            <span class="r2-dot-dest"></span>
          </div>
          <div class="r2-leg-stops">
            <div class="r2-stop">
              <div class="r2-stop-top">
                <strong class="r2-iata mono">${escapeHtml(vm.route.originIata)}</strong>
                ${depTime ? `<span class="r2-time mono">${escapeHtml(depTime)}</span>` : ''}
              </div>
              <div class="r2-city">${escapeHtml(vm.route.originCity || 'Origin airport')}</div>
              ${depGateText ? `<div class="r2-gate mono">${escapeHtml(depGateText)}</div>` : ''}
            </div>
            <div class="r2-stop">
              <div class="r2-stop-top">
                <strong class="r2-iata mono">${escapeHtml(vm.route.destIata)}</strong>
                ${arrTime ? `<span class="r2-time mono">${escapeHtml(arrTime)}</span>` : ''}
              </div>
              <div class="r2-city">${escapeHtml(vm.route.destCity || 'Destination TBD')}</div>
              ${arrGateText ? `<div class="r2-gate mono">${escapeHtml(arrGateText)}</div>` : ''}
            </div>
          </div>
        </div>
        <div class="r2-leg-foot mono">
          <span>${escapeHtml(vm.date)}</span>
          <span>${escapeHtml(vm.aircraftType || (vm.route.distanceKm ? `${vm.route.distanceKm.toLocaleString()} km` : 'Flight'))}</span>
        </div>
      </div>`;

  const simplifiedNoticeHtml = isSimplified
    ? `
      <div class="r2-card r1-dest-bar" data-testid="r1-dest-notice">
        <div class="r1-dest-copy">
          <strong>Destination unavailable.</strong> ${escapeHtml(sr.reasonNote)}
        </div>
        ${sr.showKeyCta ? '<button id="btn-r1-open-settings" type="button" class="r1-key-btn mono" data-testid="r1-open-settings-btn">⚙ Key</button>' : ''}
      </div>`
    : '';

  const actionRailHtml = isSimplified
    ? `
    <!-- Simplified Action Rail (drops disabled Cache Map when destination is unknown) -->
    <div class="r2-action-rail">
      <button id="btn-gps-toggle" class="pill-btn small-btn r2-rail-btn ${gpsActive ? 'accent' : ''}" type="button" data-testid="gps-toggle-btn">
        ${gpsActive ? 'Stop GPS' : 'Inflight GPS'}
      </button>
    </div>`
    : `
    <!-- R2 Compact Action Rail -->
    <div class="r2-action-rail">
      <div class="r2-cache-action-group">
        <button id="btn-cache-flight-map" class="pill-btn accent small-btn r2-rail-btn" type="button" ${cacheBtnDisabled ? 'disabled' : ''}>
          ${isCached ? 'Refresh Cache' : 'Cache Map'}
        </button>
        ${isCached ? '<button id="btn-delete-flight-cache" class="pill-btn danger small-btn r2-del-cache" type="button" title="Remove cached map" aria-label="Remove cached map">✕</button>' : ''}
      </div>
      <button id="btn-gps-toggle" class="pill-btn small-btn r2-rail-btn ${gpsActive ? 'accent' : ''}" type="button" data-testid="gps-toggle-btn">
        ${gpsActive ? 'Stop GPS' : 'Inflight GPS'}
      </button>
    </div>`;

  container.innerHTML = `
    <!-- R2 Recessed ATC Flight Strip Header -->
    <div class="r2-strip-bay" data-testid="r2-flight-ledger">
      <div class="r2-strip-card">
        <div class="r2-strip-bar ${stripBarClass}"></div>
        <div class="r2-strip-main">
          ${airlineIcon}
          <div class="r2-strip-titles">
            <div class="r2-strip-top mono">
              <strong>${escapeHtml(vm.flightCode)}</strong>
              <span class="r2-strip-route ${vm.isLoadingRoute && !vm.hasKnownDestination ? 'is-shimmer' : ''}">${escapeHtml(headerRouteText)}</span>
              ${regionalBadgeHtml}
            </div>
            <div class="r2-strip-sub mono">${escapeHtml(statusParts.join(' · '))}</div>
          </div>
        </div>
        <div class="r2-strip-cta">${headerRight}</div>
      </div>
      ${routeLoadingHtml}
    </div>

    ${dualClockHtml}

    <!-- Balanced Dual-Column Card: Route Timeline (or R1 Single-Anchor) + D2 Pilot Chronograph -->
    <div class="r2-dual-grid">
      ${leftGridCardHtml}

      <div class="r2-card d2-chrono-card">
        <div class="d2-chrono-stage">
          ${chronoSvg}
        </div>
        <div class="d2-chrono-foot mono">
          <span class="d2-feed-label">${escapeHtml(pos?.sourceLabel || 'Standby')}</span>
          <span class="d2-offline-label ${isCached ? 'is-cached' : ''}">${escapeHtml(isSimplified ? 'Dest unknown' : offlineShortText)}</span>
        </div>
      </div>
    </div>

    ${briefingHtml}
    ${simplifiedNoticeHtml}

    ${
      cacheProgress
        ? `<div class="r2-cache-progress">
            <div class="progress-track" style="margin:4px 0;"><div class="progress-fill" style="width:${cacheProgress.pct}%"></div></div>
            <div class="muted small mono">Downloading ${cacheProgress.completed}/${cacheProgress.total} tiles (${cacheProgress.pct}%)…</div>
          </div>`
        : ''
    }

    ${
      !isSimplified && vm.route.routeNote
        ? `<div class="toast-inline" style="margin-top:8px;margin-bottom:0;">${escapeHtml(vm.route.routeNote)}</div>`
        : ''
    }

    ${actionRailHtml}
  `;

  container.querySelector('#btn-cache-flight-map')?.addEventListener('click', handlers.onCacheMap);
  container.querySelector('#btn-delete-flight-cache')?.addEventListener('click', handlers.onDeleteCache);
  container.querySelector('#btn-gps-toggle')?.addEventListener('click', handlers.onToggleGps);
  container.querySelector('#btn-remove-flight')?.addEventListener('click', handlers.onRemoveFlight);
  container.querySelector('#btn-save-preview')?.addEventListener('click', handlers.onSavePreview);
  container.querySelector('#btn-d2c-temp-unit')?.addEventListener('click', handlers.onToggleTempUnit);
  container.querySelector('#btn-r1-open-settings')?.addEventListener('click', handlers.onOpenSettings);
}

export function renderInflightHud() {
  // Consolidated into Route tab R2 Ledger (Inflight tab removed).
}
