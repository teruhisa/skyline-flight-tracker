/**
 * M3 · 3-State Sliding Sheet Curtain (`max` | `default` | `min`)
 * Pure GPU-composited sheet-over-map physics for Skyline.
 *
 * Continuous position `pos` in [-1, +1]:
 *   -1 = `max`     (full-screen map view, sheet docked 64px at bottom)
 *    0 = `default` (balanced 39dvh runway map + ATC strip bay)
 *   +1 = `min`     (compact 110px live runway strip, maximized flight list)
 *
 * The Leaflet map stays full-stage height (zero Leaflet container resize churn),
 * while `.map-parallax-wrap` optically centers the map inside the visible window.
 */
export const M3_CURTAIN_SPEC = Object.freeze({
  minMapHeightPx: 110,
  maxDockHeightPx: 68,
  defaultMapRatio: 0.39,
  defaultMapMinPx: 225,
  defaultMapMaxPx: 340,
  maxRadiusPx: 15,
  settleMs: 320,
  settleEasing: 'cubic-bezier(0.2, 0.9, 0.25, 1)',
  collapseThreshold: 0.34,
  expandFromMinThreshold: 0.66,
  fullMapThreshold: -0.34,
  returnFromMaxThreshold: -0.66,
  velocitySnapPxPerMs: 0.32,
  wheelSnapDelayMs: 150,
});

export function clampPos(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-1, Math.min(1, n));
}

export function computeCurtainBounds(stageHeightPx, viewportHeightPx = stageHeightPx, spec = M3_CURTAIN_SPEC) {
  const stageH = Math.max(320, Number(stageHeightPx) || 640);
  const vpH = Math.max(320, Number(viewportHeightPx) || stageH);
  const minMapH = spec.minMapHeightPx;
  const rawDefault = Math.round(vpH * spec.defaultMapRatio);
  const defaultMapH = Math.max(
    minMapH + 60,
    Math.min(spec.defaultMapMaxPx, Math.max(spec.defaultMapMinPx, rawDefault), stageH - 150)
  );
  const maxMapH = Math.max(defaultMapH + 70, stageH - spec.maxDockHeightPx);
  return {
    stageH,
    minMapH,
    defaultMapH,
    maxMapH,
    upTravelPx: Math.max(1, defaultMapH - minMapH),
    downTravelPx: Math.max(1, maxMapH - defaultMapH),
  };
}

/**
 * Pure visual transform calculation for 3-state M3 Sliding Sheet Curtain.
 * @param {number} pos - -1 (max full map), 0 (default), +1 (min compact map)
 * @param {number} stageHeightPx - Total workspace stage height in px
 * @param {number} [viewportHeightPx] - Full window innerHeight for 39dvh default height
 * @param {object} [spec=M3_CURTAIN_SPEC]
 */
export function computeCurtainMetrics(
  pos,
  stageHeightPx,
  viewportHeightPx = stageHeightPx,
  spec = M3_CURTAIN_SPEC
) {
  const p = clampPos(pos);
  const bounds = computeCurtainBounds(stageHeightPx, viewportHeightPx, spec);

  // Visible map height = sheetTopY
  const sheetTopY =
    p >= 0
      ? bounds.defaultMapH - p * bounds.upTravelPx
      : bounds.defaultMapH + -p * bounds.downTravelPx;

  const visibleMapHeightPx = Math.round(sheetTopY);
  const visibleCenterY = sheetTopY / 2;
  const rawMapPanY = visibleCenterY - bounds.stageH / 2;
  const mapPanY = rawMapPanY === 0 ? 0 : rawMapPanY;

  const edgeProgress = Math.abs(p);
  const radiusPx = edgeProgress * spec.maxRadiusPx;
  const shadowAlpha = edgeProgress > 0.03 ? 0.04 + edgeProgress * 0.13 : 0;

  // FABs stay fully visible across default <-> max, and fade cleanly out during default -> min
  const fabOpacity = p > 0 ? Math.max(0, Math.min(1, 1 - p * 2.4)) : 1;
  const fabTopY = Math.max(44, sheetTopY - 92);

  const stateName = p >= 0.5 ? 'min' : p <= -0.5 ? 'max' : 'default';

  return {
    pos: p,
    state: stateName,
    bounds,
    sheetTopY,
    visibleMapHeightPx,
    mapPanY,
    radiusPx,
    shadowAlpha,
    fabOpacity,
    fabTopY,
    isCollapsed: stateName === 'min',
    isFullMap: stateName === 'max',
  };
}

/**
 * Resolves the resting detent (-1 = max, 0 = default, +1 = min) after touch drag or wheel scrub.
 * Enforces single-step detent safety so scrolling up a bit from `max` lands cleanly on `default`
 * (and pulling down from `min` lands cleanly on `default`) instead of overshooting two states at once.
 */
export function resolveCurtainSnapTarget({
  pos,
  velocityPxPerMs = 0,
  startPos = 0,
  spec = M3_CURTAIN_SPEC,
}) {
  const p = clampPos(pos);

  // Starting from `max` (-1): scrolling up a bit returns to `default` (0)
  if (startPos <= -0.5) {
    if (velocityPxPerMs >= spec.velocitySnapPxPerMs) return 0;
    if (velocityPxPerMs <= -spec.velocitySnapPxPerMs) return -1;
    return p >= spec.returnFromMaxThreshold ? 0 : -1;
  }

  // Starting from `min` (+1): scrolling back up returns to `default` (0)
  if (startPos >= 0.5) {
    if (velocityPxPerMs <= -spec.velocitySnapPxPerMs) return 0;
    if (velocityPxPerMs >= spec.velocitySnapPxPerMs) return 1;
    return p <= spec.expandFromMinThreshold ? 0 : 1;
  }

  // Starting from `default` (0): up -> `min` (+1), down -> `max` (-1)
  if (velocityPxPerMs >= spec.velocitySnapPxPerMs) return 1;
  if (velocityPxPerMs <= -spec.velocitySnapPxPerMs) return -1;
  if (p >= spec.collapseThreshold) return 1;
  if (p <= spec.fullMapThreshold) return -1;
  return 0;
}

/**
 * DOM adapter wiring touch, wheel, scroll, and grip-handle gestures for the 3-state M3 Curtain.
 */
export class SheetCurtainController {
  constructor(
    {
      stageEl,
      mapSectionEl,
      mapParallaxEl,
      mapFabsEl,
      sheetCurtainEl,
      sheetScrollEl,
      handleEl,
      onStateChange,
    },
    spec = M3_CURTAIN_SPEC
  ) {
    this.stageEl = stageEl;
    this.mapSectionEl = mapSectionEl;
    this.mapParallaxEl = mapParallaxEl;
    this.mapFabsEl = mapFabsEl;
    this.sheetCurtainEl = sheetCurtainEl;
    this.sheetScrollEl = sheetScrollEl;
    this.handleEl = handleEl;
    this.onStateChange = onStateChange || null;
    this.spec = spec;

    this.pos = 0; // -1 = max, 0 = default, +1 = min
    this.stageHeightPx = 640;
    this.viewportHeightPx = 800;
    this.wheelSnapTimer = null;
    this.wheelSessionStartPos = null;
    this.touchState = null;
    this.programmaticExpandUntil = 0;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  init() {
    if (!this.sheetCurtainEl || !this.sheetScrollEl || !this.stageEl) return;
    this.recomputeGeometry();
    this._bindEvents();
    this.apply(0, false);
  }

  recomputeGeometry() {
    if (this.stageEl) {
      const h = this.stageEl.getBoundingClientRect().height;
      if (h > 200) this.stageHeightPx = h;
    }
    if (typeof window !== 'undefined' && window.innerHeight > 200) {
      this.viewportHeightPx = window.innerHeight;
    }
    this.apply(this.pos, false);
  }

  getState() {
    return this.pos >= 0.5 ? 'min' : this.pos <= -0.5 ? 'max' : 'default';
  }

  isCollapsed() {
    return this.pos >= 0.5;
  }

  isFullMap() {
    return this.pos <= -0.5;
  }

  getVisibleMapHeightPx() {
    return computeCurtainMetrics(this.pos, this.stageHeightPx, this.viewportHeightPx, this.spec)
      .visibleMapHeightPx;
  }

  collapse(animate = true) {
    clearTimeout(this.wheelSnapTimer);
    this.wheelSnapTimer = null;
    this.wheelSessionStartPos = null;
    this.apply(1, animate);
  }

  toFullMap(animate = true) {
    clearTimeout(this.wheelSnapTimer);
    this.wheelSnapTimer = null;
    this.wheelSessionStartPos = null;
    if (this.sheetScrollEl && this.sheetScrollEl.scrollTop > 0) {
      this.programmaticExpandUntil = performance.now() + 700;
      this.sheetScrollEl.scrollTo({
        top: 0,
        behavior: animate && !this.reducedMotion ? 'smooth' : 'auto',
      });
    }
    this.apply(-1, animate);
  }

  toDefault(animate = true) {
    clearTimeout(this.wheelSnapTimer);
    this.wheelSnapTimer = null;
    this.wheelSessionStartPos = null;
    if (this.sheetScrollEl && this.sheetScrollEl.scrollTop > 0) {
      this.programmaticExpandUntil = performance.now() + 700;
      this.sheetScrollEl.scrollTo({
        top: 0,
        behavior: animate && !this.reducedMotion ? 'smooth' : 'auto',
      });
    }
    this.apply(0, animate);
  }

  // Backward-compatible alias returning to balanced default state
  expand(animate = true) {
    this.toDefault(animate);
  }

  toggle(animate = true) {
    const st = this.getState();
    if (st === 'min' || st === 'max') {
      this.toDefault(animate);
    } else {
      this.collapse(animate);
    }
  }

  apply(pos, animate = false) {
    const prevState = this.getState();
    const m = computeCurtainMetrics(pos, this.stageHeightPx, this.viewportHeightPx, this.spec);
    this.pos = m.pos;

    const useAnim = animate && !this.reducedMotion;
    const ms = this.spec.settleMs;
    const ease = this.spec.settleEasing;

    if (this.sheetCurtainEl) {
      this.sheetCurtainEl.style.transition = useAnim
        ? `transform ${ms}ms ${ease}, border-radius ${ms}ms ${ease}, box-shadow ${ms}ms ${ease}`
        : 'none';
      this.sheetCurtainEl.style.transform = `translate3d(0, ${m.sheetTopY.toFixed(1)}px, 0)`;
      this.sheetCurtainEl.style.borderTopLeftRadius = `${m.radiusPx.toFixed(1)}px`;
      this.sheetCurtainEl.style.borderTopRightRadius = `${m.radiusPx.toFixed(1)}px`;
      this.sheetCurtainEl.style.boxShadow =
        m.shadowAlpha > 0
          ? `0 -8px 24px rgba(24, 23, 21, ${m.shadowAlpha.toFixed(3)})`
          : 'none';
      this.sheetCurtainEl.dataset.curtainState = m.state;
    }

    if (this.mapParallaxEl) {
      this.mapParallaxEl.style.transition = useAnim ? `transform ${ms}ms ${ease}` : 'none';
      this.mapParallaxEl.style.transform = `translate3d(0, ${m.mapPanY.toFixed(1)}px, 0)`;
    }

    if (this.mapFabsEl) {
      this.mapFabsEl.style.transition = useAnim
        ? `opacity ${Math.round(ms * 0.65)}ms ease, transform ${ms}ms ${ease}`
        : 'none';
      this.mapFabsEl.style.opacity = m.fabOpacity.toFixed(2);
      this.mapFabsEl.style.transform = `translate3d(0, ${m.fabTopY.toFixed(1)}px, 0)`;
      this.mapFabsEl.style.pointerEvents = m.fabOpacity < 0.2 ? 'none' : 'auto';
    }

    if (this.handleEl) {
      this.handleEl.setAttribute('aria-expanded', String(m.state !== 'min'));
      this.handleEl.dataset.curtainState = m.state;
    }

    if (prevState !== m.state && this.onStateChange) {
      this.onStateChange(m.state, m);
    }
  }

  _deltaPosFromPx(deltaPx, currentPos) {
    const b = computeCurtainBounds(this.stageHeightPx, this.viewportHeightPx, this.spec);
    // Positive deltaPx means moving sheet UP (toward min, +1)
    const denom = currentPos < 0 || (currentPos === 0 && deltaPx < 0) ? b.downTravelPx : b.upTravelPx;
    return deltaPx / Math.max(80, denom);
  }

  _bindEvents() {
    // 1. Grip handle tap returns to default from min/max, or collapses from default
    this.handleEl?.addEventListener('click', () => this.toggle(true));

    // 2. Touch drag on sheet curtain (1:1 finger-coupled across max <-> default <-> min)
    this.sheetCurtainEl.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        this.programmaticExpandUntil = 0;
        const t = e.touches[0];
        this.touchState = {
          startX: t.clientX,
          startY: t.clientY,
          lastY: t.clientY,
          lastTime: performance.now(),
          velocity: 0,
          startPos: this.pos,
          axis: null,
          draggingCurtain: false,
          startedOnHandle: Boolean(this.handleEl && this.handleEl.contains(e.target)),
          startedOnInput: Boolean(e.target.closest?.('input, textarea, select')),
        };
      },
      { passive: true }
    );

    this.sheetCurtainEl.addEventListener(
      'touchmove',
      (e) => {
        const ts = this.touchState;
        if (!ts || e.touches.length !== 1) return;
        const t = e.touches[0];
        const dx = t.clientX - ts.startX;
        const dy = t.clientY - ts.startY;

        if (!ts.axis) {
          if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
          ts.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        }
        if (ts.axis === 'x') return;

        const now = performance.now();
        const dt = Math.max(1, now - ts.lastTime);
        const stepDy = t.clientY - ts.lastY; // negative = swiping finger UP (sheet rises -> +pos)
        ts.velocity = -stepDy / dt;
        ts.lastY = t.clientY;
        ts.lastTime = now;

        const atTop = this.sheetScrollEl.scrollTop <= 1;
        const swipingUp = stepDy < 0;
        const swipingDown = stepDy > 0;

        const shouldHijack =
          ts.startedOnHandle ||
          ts.draggingCurtain ||
          (swipingUp && this.pos < 1) ||
          (swipingDown && atTop && this.pos > -1);

        if (!shouldHijack) return;

        // If started in `max` (-1) and swiping up, clamp at `default` (0) during this gesture
        // so a gentle scroll-up stops cleanly at default instead of shooting to min!
        let minAllowed = -1;
        let maxAllowed = 1;
        if (ts.startPos <= -0.5) maxAllowed = 0;
        if (ts.startPos >= 0.5 && !ts.startedOnHandle) minAllowed = 0;

        // Once fully at `min` (+1) and still swiping up, release cleanly to native list scroll
        if (this.pos >= 1 && swipingUp && !ts.startedOnHandle) {
          ts.draggingCurtain = false;
          return;
        }

        const nextPos = Math.max(
          minAllowed,
          Math.min(maxAllowed, this.pos + this._deltaPosFromPx(-stepDy, this.pos))
        );

        ts.draggingCurtain = true;
        if (!ts.startedOnInput && e.cancelable) {
          e.preventDefault();
        }
        this.apply(nextPos, false);
      },
      { passive: false }
    );

    const finishTouch = () => {
      const ts = this.touchState;
      this.touchState = null;
      if (!ts || !ts.draggingCurtain) return;
      const target = resolveCurtainSnapTarget({
        pos: this.pos,
        velocityPxPerMs: ts.velocity,
        startPos: ts.startPos,
        spec: this.spec,
      });
      this.apply(target, true);
    };

    this.sheetCurtainEl.addEventListener('touchend', finishTouch, { passive: true });
    this.sheetCurtainEl.addEventListener('touchcancel', finishTouch, { passive: true });

    // 3. Desktop trackpad / mousewheel 1:1 scrub across max <-> default <-> min
    this.sheetCurtainEl.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
        this.programmaticExpandUntil = 0;

        const scrollingDownList = e.deltaY > 0; // rises sheet toward min (+1) / returns max -> default
        const scrollingUpList = e.deltaY < 0;   // lowers sheet toward default (0) -> max (-1)
        const atTop = this.sheetScrollEl.scrollTop <= 1;

        const canScrub =
          (scrollingDownList && this.pos < 1) || (scrollingUpList && atTop && this.pos > -1);

        if (!canScrub) return;

        if (e.cancelable) e.preventDefault();
        if (this.wheelSessionStartPos === null) {
          this.wheelSessionStartPos = this.pos;
        }
        const startPos = this.wheelSessionStartPos;

        let minAllowed = -1;
        let maxAllowed = 1;
        if (startPos <= -0.5) maxAllowed = 0;
        if (startPos >= 0.5) minAllowed = 0;

        const nextPos = Math.max(
          minAllowed,
          Math.min(maxAllowed, this.pos + this._deltaPosFromPx(e.deltaY, this.pos))
        );
        this.apply(nextPos, false);

        clearTimeout(this.wheelSnapTimer);
        this.wheelSnapTimer = setTimeout(() => {
          const target = resolveCurtainSnapTarget({
            pos: this.pos,
            velocityPxPerMs: 0,
            startPos,
            spec: this.spec,
          });
          this.wheelSessionStartPos = null;
          this.apply(target, true);
        }, this.spec.wheelSnapDelayMs);
      },
      { passive: false }
    );

    // 4. Native scrollbar / programmatic scroll sync fallback
    this.sheetScrollEl.addEventListener(
      'scroll',
      () => {
        if (this.touchState?.draggingCurtain) return;
        const top = this.sheetScrollEl.scrollTop;
        if (top <= 1) {
          this.programmaticExpandUntil = 0;
          if (this.pos > 0) this.apply(0, true);
          return;
        }
        if (performance.now() < this.programmaticExpandUntil) return;
        if (top > 24 && this.pos < 1) {
          this.apply(1, true);
        }
      },
      { passive: true }
    );

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', () => this.recomputeGeometry(), { passive: true });
    }
  }
}
