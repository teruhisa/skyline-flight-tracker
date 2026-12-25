import { renderAirlineIconSvg } from '../domain/airlineIcon.js';
import { renderPhaseIconSvg } from '../domain/phaseIcon.js';
import { formatClockInTimeZone } from '../domain/airportTimezone.js';
import { renderBiCompaxChronographSvg } from '../domain/pilotChronograph.js';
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
    ? 'Fetching live radar…'
    : vm.header.updatedAt
      ? `Live ${new Date(vm.header.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
      : 'Not polled yet';
  const cadenceLabel = vm.header.liveCadenceLabel || (vm.header.provider ? `Feed: ${vm.header.provider}` : '');
  const refreshingBadge =
    vm.isRefreshing && !vm.isInitialLoading
      ? `<span class="meta-refreshing" data-testid="radar-refresh-indicator"><span class="braun-spinner braun-spinner-xs" aria-hidden="true"></span>Updating</span>`
      : '';
  elements.activityMeta.innerHTML = `<span class="meta-left">${escapeHtml(updatedLabel)}${refreshingBadge}</span><span>${escapeHtml(cadenceLabel)}</span>`;

  if (vm.isInitialLoading && !vm.rows.length) {
    elements.activityList.innerHTML = `
      <div class="atc-strip-bay atc-loading-bay" data-testid="airport-loading-indicator" role="status" aria-live="polite" aria-busy="true">
        <div class="atc-loading-header">
          <span class="braun-spinner" aria-hidden="true"></span>
          <span class="mono atc-loading-text">${escapeHtml(vm.loadingMessage || 'Fetching live flights…')}</span>
        </div>
        <div class="radar-sweep-track" aria-hidden="true"><div class="radar-sweep-bar"></div></div>
        ${[0, 1, 2]
          .map(
            () => `
          <div class="atc-skeleton-strip" aria-hidden="true">
            <div class="atc-bar"></div>
            <div class="atc-cell">
              <div class="skel-line skel-w-lg"></div>
              <div class="skel-line skel-w-sm"></div>
            </div>
            <div class="atc-rule"></div>
            <div class="atc-cell">
              <div class="skel-line skel-w-md"></div>
              <div class="skel-line skel-w-sm"></div>
            </div>
            <div class="atc-rule"></div>
            <div class="atc-cell atc-cell-metric">
              <div class="skel-line skel-w-md skel-right"></div>
              <div class="skel-line skel-w-sm skel-right"></div>
            </div>
          </div>`
          )
          .join('')}
      </div>`;
    return;
  }

  if (!vm.rows.length) {
    elements.activityList.innerHTML = `<div class="empty-state">${escapeHtml(vm.emptyMessage)}</div>`;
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
    (callsign, phase) => handlers.onTrackCallsign(callsign, phase)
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
    vm.schedule?.status ? vm.schedule.status : vm.isTemporaryPreview ? 'Airport Preview' : 'Tracked',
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

  const routeLoadingHtml = vm.isLoadingRoute
    ? `
    <div class="r2-route-loading" data-testid="route-loading-indicator" role="status" aria-live="polite" aria-busy="true">
      <div class="r2-route-loading-row">
        <span class="braun-spinner braun-spinner-xs" aria-hidden="true"></span>
        <span class="mono">Fetching route &amp; schedule…</span>
      </div>
      <div class="radar-sweep-track" aria-hidden="true"><div class="radar-sweep-bar"></div></div>
    </div>`
    : '';

  container.innerHTML = `
    <!-- R2 Recessed ATC Flight Strip Header -->
    <div class="r2-strip-bay" data-testid="r2-flight-ledger">
      <div class="r2-strip-card">
        <div class="r2-strip-bar ${vm.isTemporaryPreview ? 'preview' : 'saved'}"></div>
        <div class="r2-strip-main">
          ${airlineIcon}
          <div class="r2-strip-titles">
            <div class="r2-strip-top mono">
              <strong>${escapeHtml(vm.flightCode)}</strong>
              <span class="r2-strip-route ${vm.isLoadingRoute && (vm.route.originIata === 'TBD' || vm.route.destIata === 'TBD') ? 'is-shimmer' : ''}">${escapeHtml(vm.route.originIata)} → ${escapeHtml(vm.route.destIata)}</span>
            </div>
            <div class="r2-strip-sub mono">${escapeHtml(statusParts.join(' · '))}</div>
          </div>
        </div>
        <div class="r2-strip-cta">${headerRight}</div>
      </div>
      ${routeLoadingHtml}
    </div>

    ${dualClockHtml}

    <!-- R2 Balanced Dual-Column Card: Route Timeline (Left) + D2 Pilot Chronograph (Right) -->
    <div class="r2-dual-grid">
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
      </div>

      <div class="r2-card d2-chrono-card">
        <div class="d2-chrono-stage">
          ${chronoSvg}
        </div>
        <div class="d2-chrono-foot mono">
          <span class="d2-feed-label">${escapeHtml(pos?.sourceLabel || 'Standby')}</span>
          <span class="d2-offline-label ${isCached ? 'is-cached' : ''}">${escapeHtml(offlineShortText)}</span>
        </div>
      </div>
    </div>

    ${
      cacheProgress
        ? `<div class="r2-cache-progress">
            <div class="progress-track" style="margin:4px 0;"><div class="progress-fill" style="width:${cacheProgress.pct}%"></div></div>
            <div class="muted small mono">Downloading ${cacheProgress.completed}/${cacheProgress.total} tiles (${cacheProgress.pct}%)…</div>
          </div>`
        : ''
    }

    ${
      vm.route.routeNote
        ? `<div class="toast-inline" style="margin-top:8px;margin-bottom:0;">${escapeHtml(vm.route.routeNote)}</div>`
        : ''
    }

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
    </div>
  `;

  container.querySelector('#btn-cache-flight-map')?.addEventListener('click', handlers.onCacheMap);
  container.querySelector('#btn-delete-flight-cache')?.addEventListener('click', handlers.onDeleteCache);
  container.querySelector('#btn-gps-toggle')?.addEventListener('click', handlers.onToggleGps);
  container.querySelector('#btn-remove-flight')?.addEventListener('click', handlers.onRemoveFlight);
  container.querySelector('#btn-save-preview')?.addEventListener('click', handlers.onSavePreview);
}

export function renderInflightHud() {
  // Consolidated into Route tab R2 Ledger (Inflight tab removed).
}
