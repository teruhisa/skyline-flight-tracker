/**
 * Single-responsibility FLIP & L1/P2-B Weighted Braun Detent animator for the A2/C2 ATC Strip Bay.
 *
 * Choreography (P2-B):
 * - Add (Right-In): slides from +102% -> 0 (280ms cubic-bezier(0.22, 1, 0.36, 1))
 * - Dequeue Beat 1 (Unlatch 0-360ms): dim to 0.44, recede scale(0.976), drop shadow, desaturate(0.45)
 * - Dequeue Hold (360-440ms): 80ms tactile neutral rest
 * - Dequeue Beat 2 (Pull Left 440-700ms): pull -108% left (260ms) with tail fade at left rail
 * - Gap Close (520-780ms): remaining strips glide smoothly upward via FLIP behind exiting strip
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

/**
 * Reconciles and animates ATC strips inside `container` using keyed DOM + L1/P2-B choreography.
 */
export function renderAnimatedStripBay(container, rows, bayKey, buildStripInnerHtml, onStripClick) {
  if (!rows || !rows.length) return false;

  const reduced = prefersReducedMotion();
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

  // 1. P2-B Split-Timing Sideways Dequeue for removed strips
  for (const [id, el] of existingNodes.entries()) {
    if (!nextIds.has(id)) {
      if (reduced || !bayRect) {
        el.remove();
        continue;
      }
      hadRemoval = true;
      const rect = prevRects.get(id);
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
      el.addEventListener('click', () => onStripClick(el.dataset.callsign, el.dataset.phase));
    }

    el.className = `atc-strip phase-${row.phase}${row.isWatched ? ' watched' : ''}${row.isSelected ? ' selected' : ''}`;
    el.dataset.callsign = row.callsign;
    el.dataset.phase = row.phase;
    el.dataset.queueLabel = row.queueLabel || '';
    el.dataset.altText = row.altText || '';
    el.dataset.vrateText = row.vrateText || '';

    el.innerHTML = buildStripInnerHtml(row, diff);
    bay.appendChild(el);
    orderedNodes.push({ id, el, diff, index });
  });

  if (reduced) return true;

  const gapDelay = hadRemoval && !baySwitched ? P2B_MOTION_SPEC.gapDelayMs : 0;

  // 3. LAST + INVERT + PLAY: L1 Right-In Entry + P2-B Synced Vertical Gap Close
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
          `transform ${P2B_MOTION_SPEC.gapCloseMs}ms cubic-bezier(0.22, 1, 0.36, 1) ${gapDelay}ms, ` +
          `box-shadow 260ms ease ${gapDelay}ms`;
        el.style.transform = 'translate3d(0, 0, 0)';
        if (diff.promoted) {
          setTimeout(() => el.classList.remove('strip-promoting'), gapDelay + P2B_MOTION_SPEC.gapCloseMs + 60);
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
