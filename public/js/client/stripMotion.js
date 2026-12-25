/**
 * Single-responsibility FLIP, L1/P2-B Weighted Braun Detent, and R3 Recessed Runway Bay
 * swipe-to-reveal animator for the A2/C2 ATC Strip Bay.
 *
 * Choreography:
 * - Standard (ARR / Parked) Dequeue (P2-B):
 *   - Beat 1 (Unlatch 0-360ms): dim to 0.44, recede scale(0.976), desaturate(0.45)
 *   - Hold (360-440ms) -> Beat 2 (Pull Left 440-700ms): pull -108% left with tail fade
 * - Departure Queue Dequeue & Right-Swipe Reveal (R3 · Slowed):
 *   - Recessed runway lane (threshold bars + runway ID + dashed centerline + level aircraft)
 *     sits underneath the strip (z-index: 2 vs strip z-index: 6).
 *   - Swiping right peels the card away to uncover the aircraft in real time; releasing past
 *     threshold (or auto tower handoff) unlatches/slides the strip off right while the revealed
 *     aircraft rolls horizontally out across the bay before remaining strips glide smoothly up.
 */

export const P2B_MOTION_SPEC = Object.freeze({
  enterMs: 280,
  unlatchMs: 360,
  holdMs: 80,
  pullMs: 260,
  gapDelayMs: 520,
  gapCloseMs: 260,
  dimOpacity: 0.44,
  unlatchScale: 0.976,
  desaturate: 0.45,
});

export const R3_DEPARTURE_MOTION_SPEC = Object.freeze({
  unlatchCardMs: 700,
  swipeFinishCardMs: 520,
  planeRollMs: 1020,
  gapDelayMs: 780,
  gapCloseMs: 340,
  cleanupMs: 1180,
  swipeThresholdPx: 48,
  planeRestX: 42,
});

const PLANE_RIGHT_SVG = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M22 12 L15.2 10.2 L11.4 3.5 L9.3 3.5 L11.1 10.2 L6.2 10.2 L4.2 7.2 L2.6 7.2 L3.9 12 L2.6 16.8 L4.2 16.8 L6.2 13.8 L11.1 13.8 L9.3 20.5 L11.4 20.5 L15.2 13.8 Z" fill="#D9531E" stroke="#FFFFFF" stroke-width="1"/></svg>`;

function escapeText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildRecessedRunwayHtml(runwayId, { rolling = false, planeRollMs = R3_DEPARTURE_MOTION_SPEC.planeRollMs } = {}) {
  const rwyLabel = escapeText((runwayId || 'RWY').toUpperCase());
  const slipstreamHtml = rolling
    ? `<div class="atc-recess-slipstream is-top" style="animation-duration:${planeRollMs}ms;"></div>
       <div class="atc-recess-slipstream is-bottom" style="animation-duration:${planeRollMs}ms;animation-delay:65ms;"></div>`
    : '';
  const planeClass = rolling ? 'atc-recess-plane is-rolling' : 'atc-recess-plane';
  const planeStyle = rolling
    ? `animation-duration:${planeRollMs}ms;`
    : `transform:translate3d(${R3_DEPARTURE_MOTION_SPEC.planeRestX}px, 0, 0);`;
  return `
    <div class="atc-recess-track">
      <div class="atc-recess-piano" aria-hidden="true"><span></span><span></span><span></span></div>
      <span class="atc-recess-rwy mono">${rwyLabel}</span>
      <div class="atc-recess-centerline"></div>
    </div>
    ${slipstreamHtml}
    <div class="${planeClass}" data-recess-plane="1" style="${planeStyle}">${PLANE_RIGHT_SVG}</div>`;
}

export function computeStripDiff(prevMeta, nextRow) {
  if (!prevMeta) {
    return { isNew: true, promoted: false, phaseChanged: false, rankChanged: false, metricChanged: false };
  }
  const promoted =
    Number.isFinite(prevMeta.index) &&
    Number.isFinite(nextRow.index) &&
    nextRow.index < prevMeta.index;
  return {
    isNew: false,
    promoted,
    phaseChanged: prevMeta.phase !== nextRow.phase,
    rankChanged: prevMeta.queueLabel !== nextRow.queueLabel,
    metricChanged: prevMeta.altText !== nextRow.altText || prevMeta.vrateText !== nextRow.vrateText,
  };
}

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function createRecessSlot(bay, stripId, runwayId, rect, bayRect) {
  const slots = Array.from(bay.querySelectorAll('.atc-recess-slot'));
  const existing = slots.find((s) => s.dataset.forStrip === stripId);
  if (existing) return existing;

  const slot = document.createElement('div');
  slot.className = 'atc-recess-slot';
  slot.dataset.forStrip = stripId;
  slot.dataset.testid = 'atc-recess-runway';
  slot.setAttribute('aria-hidden', 'true');
  slot.style.top = `${rect.top - bayRect.top}px`;
  slot.style.left = `${rect.left - bayRect.left}px`;
  slot.style.width = `${rect.width}px`;
  slot.style.height = `${rect.height}px`;
  slot.innerHTML = buildRecessedRunwayHtml(runwayId, { rolling: false });
  bay.insertBefore(slot, bay.firstChild);
  return slot;
}

function removeIdleRecessSlot(bay, stripId) {
  const slots = Array.from(bay.querySelectorAll('.atc-recess-slot'));
  for (const s of slots) {
    if (s.dataset.forStrip === stripId && s.dataset.rolling !== '1') {
      s.remove();
    }
  }
}

function playR3DepartureExit(bay, el, rect, bayRect, startX = 0, onComplete = null) {
  const id = el.dataset.stripId || '';
  const runwayId = el.dataset.runwayId || 'RWY';
  const bayW = Math.max(220, Math.round(rect.width || bayRect.width || 300));
  const clampedStartX = Math.max(0, Math.round(startX));
  const origLeft =
    el.dataset.origLeft !== undefined
      ? Number(el.dataset.origLeft)
      : rect.left - bayRect.left - clampedStartX;
  const origTop =
    el.dataset.origTop !== undefined ? Number(el.dataset.origTop) : rect.top - bayRect.top;
  delete el.dataset.origLeft;
  delete el.dataset.origTop;

  const planeStart =
    clampedStartX > 60
      ? Math.round(R3_DEPARTURE_MOTION_SPEC.planeRestX + Math.min(22, (clampedStartX - 60) * 0.28))
      : R3_DEPARTURE_MOTION_SPEC.planeRestX;

  const slot = createRecessSlot(
    bay,
    id,
    runwayId,
    { top: bayRect.top + origTop, left: bayRect.left + origLeft, width: rect.width, height: rect.height },
    bayRect
  );
  slot.dataset.rolling = '1';
  slot.style.setProperty('--bay-w', `${bayW}px`);
  slot.style.setProperty('--plane-start', `${planeStart}px`);
  slot.innerHTML = buildRecessedRunwayHtml(runwayId, {
    rolling: true,
    planeRollMs: R3_DEPARTURE_MOTION_SPEC.planeRollMs,
  });

  el.dataset.exiting = '1';
  el.classList.remove('strip-dragging');
  el.classList.add('strip-exiting', 'strip-r3-exiting');
  el.style.position = 'absolute';
  el.style.top = `${origTop}px`;
  el.style.left = `${origLeft}px`;
  el.style.width = `${rect.width}px`;
  el.style.margin = '0';
  el.style.pointerEvents = 'none';
  el.style.zIndex = '6';
  el.style.transition = 'none';
  el.style.setProperty('--bay-w', `${bayW}px`);
  el.style.setProperty('--start-x', `${clampedStartX}px`);

  // Manual swipe continues smoothly right; auto-dequeue plays the tactile P2-B left unlatch first
  const cardAnim =
    clampedStartX > 8
      ? `r3CardSwipeRight ${R3_DEPARTURE_MOTION_SPEC.swipeFinishCardMs}ms cubic-bezier(0.28, 0.04, 0.22, 1) forwards`
      : `r3CardUnlatchRight ${R3_DEPARTURE_MOTION_SPEC.unlatchCardMs}ms cubic-bezier(0.36, 0, 0.2, 1) forwards`;
  el.style.animation = cardAnim;

  setTimeout(() => {
    el.remove();
    slot.remove();
    if (typeof onComplete === 'function') onComplete();
  }, R3_DEPARTURE_MOTION_SPEC.cleanupMs);
}

function bindDepartureSwipe(el, bay, onSwipeDequeue) {
  if (el.dataset.swipeBound === '1') return;
  el.dataset.swipeBound = '1';

  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let dragging = false;
  let horizontalLocked = false;
  let verticalCancelled = false;
  let lastDx = 0;
  let maxDrag = 160;
  let recessSlot = null;

  el.addEventListener('pointerdown', (e) => {
    if (el.dataset.exiting === '1' || el.dataset.swipeEnabled !== '1') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    lastDx = 0;
    dragging = true;
    horizontalLocked = false;
    verticalCancelled = false;
    recessSlot = null;
  });

  el.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== pointerId || verticalCancelled) return;
    const dxRaw = e.clientX - startX;
    const dyRaw = e.clientY - startY;

    if (!horizontalLocked) {
      if (Math.abs(dyRaw) > 10 && Math.abs(dyRaw) > Math.abs(dxRaw)) {
        verticalCancelled = true;
        dragging = false;
        return;
      }
      if (dxRaw > 10 && Math.abs(dxRaw) > Math.abs(dyRaw) * 1.4) {
        horizontalLocked = true;
        try {
          el.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore NotFoundError if pointer is synthetic or already released
        }
        el.classList.add('strip-dragging');
        el.style.transition = 'none';
        const rect = el.getBoundingClientRect();
        const bayRect = bay.getBoundingClientRect();
        el.dataset.origLeft = String(rect.left - bayRect.left);
        el.dataset.origTop = String(rect.top - bayRect.top);
        maxDrag = Math.max(120, Math.round(rect.width * 0.72));
        recessSlot = createRecessSlot(bay, el.dataset.stripId || '', el.dataset.runwayId || 'RWY', rect, bayRect);
      } else {
        return;
      }
    }

    const dx = Math.max(-8, Math.min(maxDrag, dxRaw));
    lastDx = dx;
    el.style.transform = `translate3d(${dx}px, 0, 0)`;

    const plane = recessSlot?.querySelector('[data-recess-plane="1"]');
    if (plane) {
      const nudge = dx > 60 ? Math.min(22, (dx - 60) * 0.28) : 0;
      plane.style.transform = `translate3d(${Math.round(R3_DEPARTURE_MOTION_SPEC.planeRestX + nudge)}px, 0, 0)`;
    }
  });

  const finishDrag = (e) => {
    if (!dragging || (e && e.pointerId !== pointerId)) return;
    dragging = false;
    pointerId = null;

    if (!horizontalLocked) return;
    horizontalLocked = false;
    el.dataset.suppressClickUntil = String(Date.now() + 360);

    const dx = lastDx;
    const id = el.dataset.stripId || '';
    const callsign = el.dataset.callsign || '';

    if (dx >= R3_DEPARTURE_MOTION_SPEC.swipeThresholdPx && typeof onSwipeDequeue === 'function') {
      const activeStrips = bay.querySelectorAll('.atc-strip:not([data-exiting="1"])');
      if (prefersReducedMotion()) {
        removeIdleRecessSlot(bay, id);
        onSwipeDequeue(id, callsign);
        return;
      }
      if (activeStrips.length <= 1) {
        // Last strip in bay: finish full R3 recessed rollout before empty state replaces bay
        const rect = el.getBoundingClientRect();
        const bayRect = bay.getBoundingClientRect();
        playR3DepartureExit(bay, el, rect, bayRect, dx, () => {
          onSwipeDequeue(id, callsign);
        });
      } else {
        // Multi-strip bay: hand off seamlessly to renderAnimatedStripBay so siblings glide up in sync
        el.dataset.swipeStartX = String(Math.round(dx));
        onSwipeDequeue(id, callsign);
      }
    } else {
      el.classList.remove('strip-dragging');
      delete el.dataset.origLeft;
      delete el.dataset.origTop;
      el.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = 'translate3d(0, 0, 0)';
      setTimeout(() => {
        if (el.dataset.exiting !== '1') {
          removeIdleRecessSlot(bay, id);
        }
      }, 230);
    }
  };

  el.addEventListener('pointerup', finishDrag);
  el.addEventListener('pointercancel', finishDrag);
}

/**
 * Reconciles and animates ATC strips inside `container` using keyed DOM + L1/P2-B & R3 choreography.
 */
export function renderAnimatedStripBay(
  container,
  rows,
  bayKey,
  buildStripInnerHtml,
  onStripClick,
  options = {}
) {
  if (!rows || !rows.length) return false;

  const reduced = prefersReducedMotion();
  const isDepartureBay = String(bayKey || '').endsWith(':queue_dep');
  const onSwipeDequeue = typeof options?.onSwipeDequeue === 'function' ? options.onSwipeDequeue : null;

  let bay = container.querySelector('.atc-strip-bay');
  const prevBayKey = bay?.dataset?.bayKey || '';
  const baySwitched = prevBayKey !== bayKey;

  const prevRects = new Map();
  const prevState = new Map();
  const existingNodes = new Map();
  let bayRect = null;

  if (bay && !baySwitched) {
    bayRect = bay.getBoundingClientRect();
    const children = Array.from(bay.querySelectorAll('.atc-strip:not([data-exiting="1"])'));
    children.forEach((el, index) => {
      const id = el.dataset.stripId;
      if (!id) return;
      existingNodes.set(id, el);
      prevRects.set(id, el.getBoundingClientRect());
      prevState.set(id, {
        index,
        phase: el.dataset.phase || '',
        queueLabel: el.dataset.queueLabel || '',
        altText: el.dataset.altText || '',
        vrateText: el.dataset.vrateText || '',
      });
    });
  } else {
    container.innerHTML = '';
    bay = document.createElement('div');
    bay.className = 'atc-strip-bay';
    bay.dataset.testid = 'atc-strip-bay';
    container.appendChild(bay);
  }

  bay.dataset.bayKey = bayKey;

  const nextIds = new Set(rows.map((r) => String(r.id)));
  let hadRemoval = false;
  let hadDepartureRemoval = false;

  // 1. Dequeue removed strips (R3 Recessed Runway Bay for departures; P2-B pull-left for ARR/Parked)
  for (const [id, el] of existingNodes.entries()) {
    if (!nextIds.has(id)) {
      if (reduced || !bayRect) {
        removeIdleRecessSlot(bay, id);
        el.remove();
        continue;
      }
      hadRemoval = true;
      const rect = prevRects.get(id);

      if (isDepartureBay) {
        hadDepartureRemoval = true;
        const startX = Number(el.dataset.swipeStartX || 0);
        delete el.dataset.swipeStartX;
        playR3DepartureExit(bay, el, rect, bayRect, Number.isFinite(startX) ? startX : 0);
        continue;
      }

      const topPx = rect.top - bayRect.top;
      const leftPx = rect.left - bayRect.left;

      el.dataset.exiting = '1';
      el.classList.add('strip-exiting');
      el.style.position = 'absolute';
      el.style.top = `${topPx}px`;
      el.style.left = `${leftPx}px`;
      el.style.width = `${rect.width}px`;
      el.style.margin = '0';
      el.style.pointerEvents = 'none';
      el.style.zIndex = '4';

      // Beat 1 (0 -> 360ms): Weighted Braun Unlatch
      el.style.transition =
        `opacity ${P2B_MOTION_SPEC.unlatchMs}ms ease, ` +
        `transform ${P2B_MOTION_SPEC.unlatchMs}ms cubic-bezier(0.22, 1, 0.36, 1), ` +
        `box-shadow ${Math.round(P2B_MOTION_SPEC.unlatchMs * 0.8)}ms ease, ` +
        `filter ${P2B_MOTION_SPEC.unlatchMs}ms ease`;

      requestAnimationFrame(() => {
        el.style.opacity = String(P2B_MOTION_SPEC.dimOpacity);
        el.style.boxShadow = 'none';
        el.style.transform = `scale(${P2B_MOTION_SPEC.unlatchScale})`;
        el.style.filter = `saturate(${P2B_MOTION_SPEC.desaturate})`;
      });

      // Hold (80ms) -> Beat 2 (440 -> 700ms): Pull smoothly out left (-108%) with tail fade
      const pullStart = P2B_MOTION_SPEC.unlatchMs + P2B_MOTION_SPEC.holdMs;
      setTimeout(() => {
        if (!el.isConnected) return;
        const tailDur = Math.round(P2B_MOTION_SPEC.pullMs * 0.42);
        const tailDelay = Math.round(P2B_MOTION_SPEC.pullMs * 0.58);
        el.style.transition =
          `transform ${P2B_MOTION_SPEC.pullMs}ms cubic-bezier(0.4, 0, 1, 1), ` +
          `opacity ${tailDur}ms ease ${tailDelay}ms`;
        el.style.transform = `translate3d(-108%, 0, 0) scale(${P2B_MOTION_SPEC.unlatchScale})`;
        el.style.opacity = '0';

        setTimeout(() => {
          el.remove();
        }, P2B_MOTION_SPEC.pullMs + 40);
      }, pullStart);
    }
  }

  // 2. Reconcile active/entering strips in queue order
  const orderedNodes = [];
  rows.forEach((row, index) => {
    const id = String(row.id);
    const diff = computeStripDiff(prevState.get(id), { ...row, index });

    let el = existingNodes.get(id);
    if (!el) {
      el = document.createElement('div');
      el.dataset.stripId = id;
      el.addEventListener('click', () => {
        const suppressUntil = Number(el.dataset.suppressClickUntil || 0);
        if (suppressUntil && Date.now() < suppressUntil) return;
        onStripClick(el.dataset.callsign, el.dataset.phase);
      });
    }

    const swipeable = Boolean(isDepartureBay && onSwipeDequeue);
    el.className = `atc-strip phase-${row.phase}${row.isRegional ? ' is-regional' : ''}${row.isWatched ? ' watched' : ''}${row.isSelected ? ' selected' : ''}${swipeable ? ' is-swipeable' : ''}`;
    el.dataset.callsign = row.callsign;
    el.dataset.phase = row.phase;
    el.dataset.regional = row.isRegional ? '1' : '0';
    el.dataset.runwayId = row.runwayId || '';
    el.dataset.queueLabel = row.queueLabel || '';
    el.dataset.altText = row.altText || '';
    el.dataset.vrateText = row.vrateText || '';
    el.dataset.swipeEnabled = swipeable ? '1' : '0';

    if (swipeable) {
      bindDepartureSwipe(el, bay, onSwipeDequeue);
    }

    el.innerHTML = buildStripInnerHtml(row, diff);
    bay.appendChild(el);
    orderedNodes.push({ id, el, diff, index });
  });

  if (reduced) return true;

  const gapDelay =
    hadRemoval && !baySwitched
      ? hadDepartureRemoval
        ? R3_DEPARTURE_MOTION_SPEC.gapDelayMs
        : P2B_MOTION_SPEC.gapDelayMs
      : 0;
  const gapCloseMs = hadDepartureRemoval
    ? R3_DEPARTURE_MOTION_SPEC.gapCloseMs
    : P2B_MOTION_SPEC.gapCloseMs;

  // 3. LAST + INVERT + PLAY: L1 Right-In Entry + Synced Vertical Gap Close
  for (const { id, el, diff, index } of orderedNodes) {
    if (baySwitched) {
      const delayMs = Math.min(index, 5) * 24;
      el.style.transition = 'none';
      el.style.opacity = '0';
      el.style.transform = 'translate3d(26px, 0, 0)';
      void el.offsetWidth;
      requestAnimationFrame(() => {
        el.style.transition =
          `transform 240ms cubic-bezier(0.22, 1, 0.36, 1) ${delayMs}ms, ` +
          `opacity 190ms ease ${delayMs}ms`;
        el.style.opacity = '1';
        el.style.transform = 'translate3d(0, 0, 0)';
      });
      continue;
    }

    const prevRect = prevRects.get(id);
    if (!prevRect) {
      // L1 Right-In Sideways Entry (+102% -> 0)
      el.style.transition = 'none';
      el.style.opacity = '0';
      el.style.transform = 'translate3d(102%, 0, 0)';
      void el.offsetWidth;
      requestAnimationFrame(() => {
        el.style.transition =
          `transform ${P2B_MOTION_SPEC.enterMs}ms cubic-bezier(0.22, 1, 0.36, 1) ${gapDelay}ms, ` +
          `opacity 190ms ease ${gapDelay}ms`;
        el.style.opacity = '1';
        el.style.transform = 'translate3d(0, 0, 0)';
      });
      continue;
    }

    // Ensure any strip interrupted mid-entrance never stays stuck at opacity: 0
    if (el.style.opacity === '0') {
      el.style.opacity = '1';
      el.style.transform = 'translate3d(0, 0, 0)';
    }

    const nextRect = el.getBoundingClientRect();
    const deltaY = prevRect.top - nextRect.top;

    if (Math.abs(deltaY) > 1) {
      el.style.transition = 'none';
      el.style.transform = `translate3d(0, ${deltaY}px, 0)`;
      if (diff.promoted) el.classList.add('strip-promoting');
      requestAnimationFrame(() => {
        el.style.transition =
          `transform ${gapCloseMs}ms cubic-bezier(0.22, 1, 0.36, 1) ${gapDelay}ms, ` +
          `box-shadow 260ms ease ${gapDelay}ms`;
        el.style.transform = 'translate3d(0, 0, 0)';
        if (diff.promoted) {
          setTimeout(() => el.classList.remove('strip-promoting'), gapDelay + gapCloseMs + 60);
        }
      });
    }

    if (diff.phaseChanged || diff.rankChanged) {
      el.classList.remove('strip-state-flash');
      void el.offsetWidth;
      el.classList.add('strip-state-flash');
    }
  }

  return true;
}
