import {
  AIRPORT_HOT_TILE_TEMPLATE,
  DEFAULT_LABEL_TILE_TEMPLATE,
  DEFAULT_TILE_TEMPLATE,
} from '../domain/tileCachePlanner.js';
import { greatCirclePath, unwrapPathForLeaflet } from '../domain/geoMath.js';
import {
  clusterAircraftByProximity,
  computeUnclusteredZoomForAircraft,
} from '../domain/aircraftClusterer.js';
import {
  clampAltitudeFt,
  selectDefaultActiveAircraft,
} from '../domain/airportActivityClassifier.js';
import { renderAirlineIconSvg } from '../domain/airlineIcon.js';
import { getPhaseBadgeMeta, renderPhaseIconSvg, resolveSurfaceStatus } from '../domain/phaseIcon.js';
import { resolveDepartureRunwayHighlight } from '../domain/runwayQueueManager.js';
import { getAirportRunways } from '../data/runways.js';

export { getPhaseBadgeMeta, renderPhaseIconSvg, resolveSurfaceStatus };

export const AIRPORT_RUNWAY_ZOOM = 13;
export const F3_FOCUS_Y_RATIO = 0.62;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Computes how many pixels below vertical map center a focused aircraft should sit
 * (62% down for F3 Compact Micro-Card) so [Card + Aircraft] reads optically balanced.
 */
export function computeFocusOffsetPx(mapHeightPx, yRatio = F3_FOCUS_Y_RATIO) {
  const h = Number(mapHeightPx) || 268;
  return Math.max(20, Math.min(48, Math.round(h * (yRatio - 0.5))));
}

/**
 * Pure flat geometric aircraft SVG pointing North (0 deg), rotated cleanly to true heading.
 */
export function createFlatPlaneSvg(color = '#181715', headingDeg = 0, size = 18) {
  const rot = Number.isFinite(Number(headingDeg)) ? Math.round(Number(headingDeg)) : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" style="display:block;transform:rotate(${rot}deg);" aria-hidden="true">
    <path d="M12 2 L13.8 8.8 L20.5 12.6 L20.5 14.7 L13.8 12.9 L13.8 17.8 L16.8 19.8 L16.8 21.4 L12 20.1 L7.2 21.4 L7.2 19.8 L10.2 17.8 L10.2 12.9 L3.5 14.7 L3.5 12.6 L10.2 8.8 Z" fill="${color}" stroke="#FFFFFF" stroke-width="0.9" stroke-linejoin="miter"/>
  </svg>`;
}

/**
 * Flat Braun Atelier proximity cluster count badge (D1).
 */
export function createClusterBadgeHtml(cluster) {
  const bg = cluster.hasTakeoff ? '#D9531E' : cluster.hasTaxiing ? '#B57614' : '#181715';
  const size = cluster.count >= 10 ? 28 : 24;
  return `<div class="cluster-badge-inner" style="width:${size}px;height:${size}px;background:${bg};">
    <span>${cluster.count}</span>
  </div>`;
}

/**
 * Builds F3 Compact Accent Micro-Card with airline logo, I1 ICAO phase icon badge, and single telemetry line.
 */
export function createAircraftPopupHtml(ac) {
  const code = ac.iataCode || ac.callsign || 'UNKNOWN';
  const iconSvg = renderAirlineIconSvg(ac.icaoCode || code, ac.airlineName, 20);
  const surface = resolveSurfaceStatus(ac);
  const badge = getPhaseBadgeMeta(ac.phase, ac);
  const phaseIconSvg = renderPhaseIconSvg(ac.phase, 14, ac);

  const clampedAltFt = clampAltitudeFt(ac.altFt);
  const primaryStat = surface.isArrivingTaxi
    ? 'Taxiing In'
    : ac.phase === 'taxiing'
      ? ac.queueLabel || (surface.isHoldingShort ? 'Hold Short' : 'Taxi')
      : ac.onGround
        ? 'Parked'
        : clampedAltFt !== null
          ? `${clampedAltFt.toLocaleString()} ft`
          : '—';
  const spdText = ac.groundSpeedKt !== null && ac.groundSpeedKt !== undefined ? `${ac.groundSpeedKt} kt` : '—';
  const rwyToken = ac.runwayId
    ? `<span class="f3-rwy-token" style="color:${badge.bg};">RWY ${escapeHtml(ac.runwayId)}</span><span class="f3-sep">·</span>`
    : '';

  return `<div class="aircraft-popup f3-micro-card" data-testid="aircraft-popup">
    <div class="f3-micro-bar" style="background:${badge.bg};"></div>
    <div class="f3-micro-body">
      <div class="f3-micro-head">
        <div class="f3-micro-id">
          ${iconSvg}
          <strong class="mono f3-callsign">${escapeHtml(code)}</strong>
        </div>
        <span class="f3-phase-icon-pill" style="background:${badge.tintBg};color:${badge.bg};border-color:${badge.tintBorder};" role="img" aria-label="${escapeHtml(badge.label)}" title="${escapeHtml(badge.label)}">
          ${phaseIconSvg}
        </span>
      </div>
      <div class="f3-micro-meta mono">
        ${rwyToken}<span>${escapeHtml(primaryStat)}</span><span class="f3-sep">·</span><span>${escapeHtml(spdText)}</span>
      </div>
    </div>
  </div>`;
}

/**
 * Selects visible radar aircraft for the map:
 * Defaults to active movement only (takingOff + taxiing + approaching) to keep runways uncluttered,
 * always including the user's watched flight AND currently selected flight even if parked/holding at 0 kt.
 */
export function getVisibleRadarAircraft(
  activity,
  { includeParked = false, watchedCodes = [], selectedCodes = [], selectedRunway = 'ALL' } = {}
) {
  if (!activity) return [];
  const active = [
    ...(activity.takingOff || []),
    ...(activity.taxiing || []),
    ...(activity.approaching || []),
  ];
  const pinnedCodes = new Set(
    [...watchedCodes, ...selectedCodes]
      .filter(Boolean)
      .map((c) => String(c).trim().toUpperCase())
  );
  const matchesPinned = (a) =>
    pinnedCodes.size > 0 &&
    (pinnedCodes.has((a.iataCode || '').toUpperCase()) ||
      pinnedCodes.has((a.icaoCode || '').toUpperCase()) ||
      pinnedCodes.has((a.callsign || '').toUpperCase()) ||
      pinnedCodes.has((a.hex || '').toUpperCase()));

  let list = active;
  if (includeParked) {
    list = [...active, ...(activity.ground || [])];
  } else if (pinnedCodes.size > 0) {
    const pinnedGround = (activity.ground || []).filter(matchesPinned);
    list = [...active, ...pinnedGround];
  }

  // Also ensure a pinned flight that briefly drifted to overflight isn't silently vanished while selected
  if (pinnedCodes.size > 0 && Array.isArray(activity.overflight)) {
    const seenKeys = new Set(list.map((a) => a.hex || a.callsign));
    for (const ov of activity.overflight) {
      if (matchesPinned(ov) && !seenKeys.has(ov.hex || ov.callsign)) {
        list = [...list, ov];
      }
    }
  }

  if (selectedRunway && selectedRunway !== 'ALL') {
    return list.filter((a) => a.runwayId === selectedRunway || matchesPinned(a));
  }
  return list;
}

/**
 * Leaflet map controller with runway-level airport zoom (z13), active-only default radar,
 * automatic default aircraft selection, flat SVG aircraft icons, and D1 proximity clustering.
 */
export class MapController {
  constructor(containerId) {
    this.containerId = containerId;
    this.map = null;
    this.airportTileLayer = null;
    this.routeTileLayer = null;
    this.routeLabelLayer = null;
    this.activeTileMode = null;
    this.radarStaticLayer = null;
    this.radarLayer = null;
    this.flightLayer = null;
    this.lastBounds = null;
    this.radarContext = null;
    this.mode = 'airport';
    this.selectedAircraftHex = null;
    this.userClearedSelection = false;
    this.zoomListeners = [];
    this.soloMarkers = new Map();
    this.clusterMarkers = [];
    this._flying = false;
    this.getVisibleMapHeight = null;
  }

  setVisibleMapHeightProvider(fn) {
    this.getVisibleMapHeight = typeof fn === 'function' ? fn : null;
  }

  _getVisibleFitPadding(basePad = 28, extra = {}) {
    const fullH = this.map?.getSize()?.y || 640;
    const visH = this.getVisibleMapHeight ? this.getVisibleMapHeight() : fullH;
    const hiddenHalf = Math.max(0, Math.round((fullH - visH) / 2));
    return {
      ...extra,
      paddingTopLeft: [basePad, hiddenHalf + Math.min(26, basePad)],
      paddingBottomRight: [basePad, hiddenHalf + Math.min(26, basePad)],
    };
  }

  init(defaultLat = 37.6213, defaultLon = -122.379) {
    if (typeof window === 'undefined' || !window.L) return;
    this.map = window.L.map(this.containerId, {
      zoomControl: false,
      attributionControl: true,
      worldCopyJump: true,
    }).setView([defaultLat, defaultLon], AIRPORT_RUNWAY_ZOOM);
    this.map.attributionControl?.setPrefix(false);

    this.airportTileLayer = window.L.tileLayer(AIRPORT_HOT_TILE_TEMPLATE, {
      subdomains: 'abc',
      maxNativeZoom: 18,
      maxZoom: 18,
      minZoom: 2,
      crossOrigin: true,
      attribution: '© OpenStreetMap · HOT',
    });

    this.routeTileLayer = window.L.tileLayer(DEFAULT_TILE_TEMPLATE, {
      maxNativeZoom: 15,
      maxZoom: 16,
      minZoom: 2,
      crossOrigin: true,
      attribution: 'Tiles © Esri',
    });

    this.routeLabelLayer = window.L.tileLayer(DEFAULT_LABEL_TILE_TEMPLATE, {
      maxNativeZoom: 15,
      maxZoom: 16,
      minZoom: 2,
      crossOrigin: true,
      opacity: 0.88,
    });

    this._syncBaseTiles('airport');

    this.radarStaticLayer = window.L.layerGroup().addTo(this.map);
    this.radarLayer = window.L.layerGroup().addTo(this.map);
    this.flightLayer = window.L.layerGroup().addTo(this.map);

    this.map.on('zoomstart', () => {
      this._zooming = true;
    });

    this.map.on('zoomend', () => {
      this._zooming = false;
      const z = this.map.getZoom();
      if (this.mode === 'airport' && this.radarContext) {
        this._drawRadarMarkers(true);
      }
      for (const cb of this.zoomListeners) cb(z);
    });

    this.map.on('moveend', () => {
      if (this._flying) {
        this._flying = false;
        if (this.mode === 'airport' && this.radarContext && this.selectedAircraftHex) {
          this._drawRadarMarkers(false);
        }
      }
    });

    this.map.on('popupclose', () => {
      if (this.mode === 'airport' && !this._redrawing && !this._zooming && !this._flying) {
        this.selectedAircraftHex = null;
        this.userClearedSelection = true;
        if (this.radarContext?.options?.onSelectionClear) {
          this.radarContext.options.onSelectionClear();
        }
      }
    });
  }

  _syncBaseTiles(mode) {
    if (!this.map || this.activeTileMode === mode) return;
    this.activeTileMode = mode;
    const el = this.map.getContainer?.();
    if (mode === 'flight') {
      if (this.airportTileLayer && this.map.hasLayer(this.airportTileLayer)) {
        this.map.removeLayer(this.airportTileLayer);
      }
      if (this.routeTileLayer && !this.map.hasLayer(this.routeTileLayer)) {
        this.routeTileLayer.addTo(this.map);
      }
      if (this.routeLabelLayer && !this.map.hasLayer(this.routeLabelLayer)) {
        this.routeLabelLayer.addTo(this.map);
      }
      if (el) el.dataset.mapTiles = 'route-esri';
    } else {
      if (this.routeTileLayer && this.map.hasLayer(this.routeTileLayer)) {
        this.map.removeLayer(this.routeTileLayer);
      }
      if (this.routeLabelLayer && this.map.hasLayer(this.routeLabelLayer)) {
        this.map.removeLayer(this.routeLabelLayer);
      }
      if (this.airportTileLayer && !this.map.hasLayer(this.airportTileLayer)) {
        this.airportTileLayer.addTo(this.map);
      }
      if (el) el.dataset.mapTiles = 'airport-hot';
    }
  }

  getZoom() {
    return this.map ? this.map.getZoom() : AIRPORT_RUNWAY_ZOOM;
  }

  onZoomChange(cb) {
    this.zoomListeners.push(cb);
  }

  _getBalancedFocusLatLng(lat, lon, zoom) {
    if (!this.map || !window.L) return [lat, lon];
    const mapH = this.getVisibleMapHeight?.() || this.map.getSize()?.y || 268;
    const offsetPx = computeFocusOffsetPx(mapH, F3_FOCUS_Y_RATIO);
    const pt = this.map.project([lat, lon], zoom);
    // Shift map center UP by offsetPx so the aircraft renders lower (~62% Y of visible window)
    const shifted = window.L.point(pt.x, pt.y - offsetPx);
    const ll = this.map.unproject(shifted, zoom);
    return [ll.lat, ll.lng];
  }

  _getCurrentVisibleAircraft() {
    if (!this.radarContext?.activity) return [];
    const { activity, options = {} } = this.radarContext;
    return getVisibleRadarAircraft(activity, {
      includeParked: Boolean(options.includeParked),
      watchedCodes: options.watchedCodes || [],
      selectedCodes: options.selectedCodes || [],
      selectedRunway: options.selectedRunway || 'ALL',
    });
  }

  focusAircraft(ac, { animate = true } = {}) {
    if (!this.map || !ac) return;
    const key = ac.hex || ac.callsign;
    this.selectedAircraftHex = key;
    this.userClearedSelection = false;
    if (this.radarContext?.options) {
      const existing = this.radarContext.options.selectedCodes || [];
      this.radarContext.options.selectedCodes = Array.from(
        new Set([...existing, ac.iataCode, ac.icaoCode, ac.callsign, ac.hex].filter(Boolean))
      );
    }
    const visible = this._getCurrentVisibleAircraft();
    const targetZoom = computeUnclusteredZoomForAircraft(ac, visible, {
      minZoom: Math.max(this.map.getZoom(), AIRPORT_RUNWAY_ZOOM),
      maxZoom: 16,
    });
    const balancedCenter = this._getBalancedFocusLatLng(ac.lat, ac.lon, targetZoom);
    if (animate) {
      this._flying = true;
      clearTimeout(this._flyFallbackTimer);
      this._flyFallbackTimer = setTimeout(() => {
        this._flying = false;
      }, 650);
      this.map.flyTo(balancedCenter, targetZoom, { duration: 0.4 });
    } else {
      this._flying = false;
      clearTimeout(this._flyFallbackTimer);
      this.map.setView(balancedCenter, targetZoom, { animate: false });
    }
    if (this.mode === 'airport' && this.radarContext) {
      this._drawRadarMarkers();
    }
  }

  renderAirportRadar(airport, activity, onAircraftSelect, options = {}) {
    if (!this.map || !window.L || !airport) return;
    const airportChanged = this.radarContext?.airport?.iata !== airport.iata;
    const switchedMode = this.mode !== 'airport';
    this.mode = 'airport';
    this._syncBaseTiles('airport');
    this.flightLayer.clearLayers();
    this.radarContext = { airport, activity, onAircraftSelect, options };

    // Runway-level viewport bounds (~3.5 km radius so runways & immediate final/departure are visible)
    this.lastBounds = window.L.latLngBounds([
      [airport.lat - 0.032, airport.lon - 0.04],
      [airport.lat + 0.032, airport.lon + 0.04],
    ]);

    const explicitSelected = options.selectedAircraft || null;

    if (airportChanged) {
      this.selectedAircraftHex = explicitSelected ? explicitSelected.hex || explicitSelected.callsign : null;
      this.userClearedSelection = !explicitSelected;
      this.map.setView([airport.lat, airport.lon], AIRPORT_RUNWAY_ZOOM);
    } else if (switchedMode) {
      // Returning from Route/Inflight -> Airport: reselect the SAME flight if still in queue, else unselected!
      if (explicitSelected) {
        const key = explicitSelected.hex || explicitSelected.callsign;
        this.selectedAircraftHex = key;
        this.userClearedSelection = false;
        const visible = this._getCurrentVisibleAircraft();
        const targetZoom = computeUnclusteredZoomForAircraft(explicitSelected, visible, {
          minZoom: AIRPORT_RUNWAY_ZOOM,
          maxZoom: 16,
        });
        const balanced = this._getBalancedFocusLatLng(
          explicitSelected.lat,
          explicitSelected.lon,
          targetZoom
        );
        this.map.setView(balanced, targetZoom, { animate: false });
      } else {
        this.selectedAircraftHex = null;
        this.userClearedSelection = true;
        this.map.setView([airport.lat, airport.lon], AIRPORT_RUNWAY_ZOOM, { animate: false });
      }
    } else if ('selectedAircraft' in options) {
      // Stay strictly synchronized with controller selection state (never pick a random fallback)
      this.selectedAircraftHex = explicitSelected ? explicitSelected.hex || explicitSelected.callsign : null;
    }

    this._drawRadarMarkers();
  }

  _drawRadarMarkers(hardReset = false) {
    if (!this.map || !window.L || !this.radarContext) return;
    const { airport, activity, onAircraftSelect, options = {} } = this.radarContext;
    const reopenHex = this.selectedAircraftHex;
    const watchedHex = options.watchedAircraft?.hex || null;
    this._redrawing = true;

    // Static airport/runway overlay layer
    this.radarStaticLayer.clearLayers();
    const airportIcon = window.L.divIcon({
      className: 'airport-dot-marker',
      iconSize: [12, 12],
      iconAnchor: [6, 6],
    });
    window.L.marker([airport.lat, airport.lon], { icon: airportIcon })
      .bindPopup(`<strong>${escapeHtml(airport.iata)}</strong><br/>${escapeHtml(airport.name)}`)
      .addTo(this.radarStaticLayer);

    window.L.circle([airport.lat, airport.lon], {
      radius: 3200,
      color: '#181715',
      weight: 1,
      opacity: 0.25,
      dashArray: '4 4',
      fillColor: '#181715',
      fillOpacity: 0.02,
    }).addTo(this.radarStaticLayer);

    const visibleAircraft = getVisibleRadarAircraft(activity, {
      includeParked: Boolean(options.includeParked),
      watchedCodes: options.watchedCodes || [],
      selectedCodes: options.selectedCodes || [],
      selectedRunway: options.selectedRunway || 'ALL',
    });

    const selectedAc =
      (reopenHex && visibleAircraft.find((a) => (a.hex || a.callsign) === reopenHex)) ||
      options.selectedAircraft ||
      null;

    const runways = getAirportRunways(airport.iata);
    const depHighlight = resolveDepartureRunwayHighlight(
      selectedAc,
      runways,
      options.selectedRunway || 'ALL',
      airport
    );
    const activeSet = new Set([
      ...(options.activeRunways?.departures || []),
      ...(options.activeRunways?.arrivals || []),
    ]);

    for (const rwy of runways) {
      const isHighlighted = Boolean(depHighlight && depHighlight.runwayId === rwy.id);
      const isActive = activeSet.has(rwy.id);
      if (!isActive && !isHighlighted && runways.length > 4) continue;

      if (isHighlighted) {
        const st = depHighlight.ribbonStyle;
        const dimCls = depHighlight.isOnRunway ? ' is-dimmed' : '';

        // W2 Lead-In Tether linking queued taxiing aircraft to assigned threshold
        if (depHighlight.showTether && selectedAc) {
          const midLat = (selectedAc.lat + rwy.threshLat) / 2 - (rwy.endLon - rwy.threshLon) * 0.04;
          const midLon = (selectedAc.lon + rwy.threshLon) / 2 + (rwy.endLat - rwy.threshLat) * 0.04;
          window.L.polyline(
            [
              [selectedAc.lat, selectedAc.lon],
              [midLat, midLon],
              [rwy.threshLat, rwy.threshLon],
            ],
            {
              color: '#B57614',
              weight: 2.2,
              opacity: 0.88,
              dashArray: '4 6',
              lineCap: 'round',
              interactive: false,
              className: 'rwy-tether-flow',
            }
          ).addTo(this.radarStaticLayer);
        }

        // W2 Climb-Out Extension Vector past departure end while taking off
        if (depHighlight.showClimbVector) {
          const extLat = rwy.endLat + (rwy.endLat - rwy.threshLat) * 0.28;
          const extLon = rwy.endLon + (rwy.endLon - rwy.threshLon) * 0.28;
          window.L.polyline(
            [
              [rwy.endLat, rwy.endLon],
              [extLat, extLon],
            ],
            {
              color: '#D9531E',
              weight: 2,
              opacity: depHighlight.isOnRunway ? 0.32 : 0.55,
              dashArray: '4 6',
              lineCap: 'round',
              interactive: false,
            }
          ).addTo(this.radarStaticLayer);
        }

        // W1 Signal Ribbon: Soft outer corridor halo
        window.L.polyline(
          [
            [rwy.threshLat, rwy.threshLon],
            [rwy.endLat, rwy.endLon],
          ],
          {
            color: '#D9531E',
            weight: st.haloWeight,
            opacity: st.haloOpacity,
            lineCap: 'round',
            interactive: false,
          }
        ).addTo(this.radarStaticLayer);

        // W1 Signal Ribbon: Solid runway bar
        window.L.polyline(
          [
            [rwy.threshLat, rwy.threshLon],
            [rwy.endLat, rwy.endLon],
          ],
          {
            color: '#D9531E',
            weight: st.coreWeight,
            opacity: st.coreOpacity,
            lineCap: 'round',
            interactive: false,
          }
        ).addTo(this.radarStaticLayer);

        // W1 Signal Ribbon: Slow marching takeoff centerline
        window.L.polyline(
          [
            [rwy.threshLat, rwy.threshLon],
            [rwy.endLat, rwy.endLon],
          ],
          {
            color: '#FFFFFF',
            weight: 1.6,
            opacity: st.centerlineOpacity,
            dashArray: '6 7',
            lineCap: 'round',
            interactive: false,
            className: `rwy-ribbon-march${dimCls}`,
          }
        ).addTo(this.radarStaticLayer);

        // W2 Pulsing Threshold Hold-Short Halo (hidden when aircraft is already on the runway)
        if (depHighlight.showThresholdHalo) {
          const threshIcon = window.L.divIcon({
            className: 'rwy-thresh-marker',
            html: '<span class="rwy-thresh-ring"></span><span class="rwy-thresh-dot"></span>',
            iconSize: [14, 14],
            iconAnchor: [7, 7],
          });
          window.L.marker([rwy.threshLat, rwy.threshLon], {
            icon: threshIcon,
            interactive: false,
          }).addTo(this.radarStaticLayer);
        }

        // W2 Departure End Directional Arrow aligned to true geographic bearing
        const rawArrowDeg = depHighlight.trueHeadingDeg ?? rwy.headingDeg;
        const arrowRot = Number.isFinite(Number(rawArrowDeg)) ? Math.round(Number(rawArrowDeg)) : 0;
        const arrowOpacity = depHighlight.isOnRunway ? 0.5 : 0.92;
        const arrowIcon = window.L.divIcon({
          className: 'rwy-arrow-marker',
          html: `<svg width="14" height="14" viewBox="0 0 14 14" style="display:block;transform:rotate(${arrowRot}deg);opacity:${arrowOpacity};" aria-hidden="true"><polygon points="7,1 12,11 7,8.5 2,11" fill="#D9531E"/></svg>`,
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        });
        window.L.marker([rwy.endLat, rwy.endLon], {
          icon: arrowIcon,
          interactive: false,
        }).addTo(this.radarStaticLayer);

        const labelIcon = window.L.divIcon({
          className: 'rwy-tag-marker',
          html: `<span class="rwy-tag selected${dimCls}" data-testid="highlighted-runway-tag">RWY ${escapeHtml(rwy.id)}</span>`,
          iconSize: [52, 16],
          iconAnchor: [26, -6],
        });
        window.L.marker([rwy.threshLat, rwy.threshLon], { icon: labelIcon, interactive: false }).addTo(
          this.radarStaticLayer
        );
      } else {
        window.L.polyline(
          [
            [rwy.threshLat, rwy.threshLon],
            [rwy.endLat, rwy.endLon],
          ],
          {
            color: '#181715',
            weight: 1.5,
            opacity: depHighlight ? 0.14 : 0.25,
            interactive: false,
          }
        ).addTo(this.radarStaticLayer);

        const labelIcon = window.L.divIcon({
          className: 'rwy-tag-marker',
          html: `<span class="rwy-tag${depHighlight ? ' is-muted' : ''}">${escapeHtml(rwy.id)}</span>`,
          iconSize: [28, 14],
          iconAnchor: [14, 7],
        });
        window.L.marker([rwy.threshLat, rwy.threshLon], { icon: labelIcon, interactive: false }).addTo(
          this.radarStaticLayer
        );
      }
    }

    if (hardReset) {
      this.radarLayer.clearLayers();
      this.soloMarkers.clear();
      this.clusterMarkers = [];
    } else {
      for (const cm of this.clusterMarkers) this.radarLayer.removeLayer(cm);
      this.clusterMarkers = [];
    }

    const currentZoom = this.map.getZoom();
    const excludeKeys = reopenHex ? new Set([reopenHex]) : null;
    const clusters = clusterAircraftByProximity(visibleAircraft, currentZoom, undefined, {
      excludeKeys,
    });
    const activeSoloKeys = new Set();

    for (const cluster of clusters) {
      if (!cluster.isCluster) {
        const ac = cluster.items[0];
        const key = ac.hex || ac.callsign;
        activeSoloKeys.add(key);

        const isSelected = Boolean(reopenHex && key === reopenHex);
        const isWatched = Boolean(watchedHex && ac.hex === watchedHex);
        const zOffset = isSelected ? 600 : isWatched ? 500 : 0;
        const surface = resolveSurfaceStatus(ac);
        const color =
          ac.phase === 'taking_off'
            ? '#D9531E'
            : surface.isMovingGround
              ? '#B57614'
              : ac.phase === 'ground'
                ? '#69665F'
                : '#2E6F5E';
        const size = isWatched ? 24 : ac.phase === 'taking_off' ? 20 : 17;
        const beaconRing = isWatched ? '<span class="watched-beacon-ring"></span>' : '';
        const icon = window.L.divIcon({
          className: `plane-marker flat-plane-marker glide-plane-marker ${isWatched ? 'watched-plane-marker' : ''}`,
          html: `${beaconRing}${createFlatPlaneSvg(color, ac.headingDeg ?? 0, size)}`,
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2],
        });

        let marker = this.soloMarkers.get(key);
        if (marker) {
          // Smoothly glide existing marker and keep click handler synced with latest aircraft telemetry!
          marker._ac = ac;
          marker.setLatLng([ac.lat, ac.lon]);
          marker.setIcon(icon);
          marker.setZIndexOffset(zOffset);
          marker.setPopupContent(createAircraftPopupHtml(ac));
        } else {
          marker = window.L.marker([ac.lat, ac.lon], { icon, zIndexOffset: zOffset })
            .bindPopup(createAircraftPopupHtml(ac), {
              className: 'f3-aircraft-popup',
              autoPan: false,
              closeButton: false,
              offset: [0, -8],
            })
            .addTo(this.radarLayer);
          marker._ac = ac;

          marker.on('click', () => {
            const cur = marker._ac || ac;
            this.selectedAircraftHex = key;
            this.userClearedSelection = false;
            const targetZoom = computeUnclusteredZoomForAircraft(cur, this._getCurrentVisibleAircraft(), {
              minZoom: this.map.getZoom(),
              maxZoom: 16,
            });
            const balanced = this._getBalancedFocusLatLng(cur.lat, cur.lon, targetZoom);
            if (targetZoom > this.map.getZoom()) {
              this.map.flyTo(balanced, targetZoom, { duration: 0.35 });
            } else {
              this.map.panTo(balanced, { animate: true, duration: 0.35 });
            }
            if (this.radarContext?.onAircraftSelect) this.radarContext.onAircraftSelect(cur);
          });
          this.soloMarkers.set(key, marker);
        }

        if (reopenHex && key === reopenHex) {
          if (!marker.isPopupOpen()) {
            marker.openPopup();
          }
        } else if (marker.isPopupOpen()) {
          marker.closePopup();
        }
      } else {
        const badgeSize = cluster.count >= 10 ? 28 : 24;
        const icon = window.L.divIcon({
          className: 'cluster-marker',
          html: createClusterBadgeHtml(cluster),
          iconSize: [badgeSize, badgeSize],
          iconAnchor: [badgeSize / 2, badgeSize / 2],
        });

        const previewRows = cluster.items
          .slice(0, 6)
          .map((a) => {
            const aSurface = resolveSurfaceStatus(a);
            const badge = getPhaseBadgeMeta(a.phase, a);
            const miniIcon = renderAirlineIconSvg(a.icaoCode || a.callsign, a.airlineName, 16);
            const aAltFt = clampAltitudeFt(a.altFt);
            return `<div class="cluster-popup-row">
              ${miniIcon}
              <strong>${escapeHtml(a.iataCode || a.callsign)}</strong>
              <span class="popup-phase-badge mini" style="background:${badge.bg};color:${badge.color};">${escapeHtml(badge.short)}</span>
              <span class="muted">${aSurface.isMovingGround ? `${escapeHtml(a.groundSpeedKt ?? '?')} kt` : a.onGround ? 'PRK' : `${escapeHtml(aAltFt ?? '?')} ft`}</span>
            </div>`;
          })
          .join('');
        const extra =
          cluster.count > 6 ? `<div style="opacity:0.7;margin-top:3px;">+${cluster.count - 6} more…</div>` : '';

        const marker = window.L.marker([cluster.lat, cluster.lon], { icon }).addTo(this.radarLayer);
        this.clusterMarkers.push(marker);

        marker.on('click', () => {
          const z = this.map.getZoom();
          const span = Math.max(
            cluster.bounds.north - cluster.bounds.south,
            cluster.bounds.east - cluster.bounds.west
          );
          if (z < 14 && span > 0.0015) {
            this.map.flyTo([cluster.lat, cluster.lon], Math.min(15, z + 2), { duration: 0.35 });
          } else {
            marker
              .bindPopup(
                `<div class="cluster-popup mono">` +
                  `<div class="cluster-popup-title">${cluster.count} Aircraft Nearby</div>` +
                  `${previewRows}${extra}</div>`
              )
              .openPopup();
          }
        });
      }
    }

    // Remove solo markers that disappeared or merged into a cluster
    for (const [key, marker] of this.soloMarkers.entries()) {
      if (!activeSoloKeys.has(key)) {
        this.radarLayer.removeLayer(marker);
        this.soloMarkers.delete(key);
      }
    }

    this._redrawing = false;
  }

  renderFlightRoute(flight, position) {
    if (!this.map || !window.L || !flight) return;
    this._redrawing = true;
    this.mode = 'flight';
    this._syncBaseTiles('flight');
    this.selectedAircraftHex = null;
    this.radarStaticLayer?.clearLayers();
    this.radarLayer.clearLayers();
    this.soloMarkers.clear();
    this.clusterMarkers = [];
    this.flightLayer.clearLayers();
    this._redrawing = false;

    const origin = flight.origin;
    const dest = flight.destination;
    const hasCoords = (a) => Boolean(a && Number.isFinite(a.lat) && Number.isFinite(a.lon));

    if (hasCoords(origin) && hasCoords(dest)) {
      const gcPoints = greatCirclePath(origin, dest, 72);
      const unwrapped = unwrapPathForLeaflet(gcPoints);
      const latLngs = unwrapped.map((p) => [p.lat, p.lon]);

      window.L.polyline(latLngs, {
        color: '#D9531E',
        weight: 2.8,
        opacity: 0.92,
        dashArray: '6 5',
      }).addTo(this.flightLayer);

      const startPt = unwrapped[0];
      const endPt = unwrapped[unwrapped.length - 1];

      for (const [pt, label, color] of [
        [startPt, `${origin.iata || 'ORG'} · ${origin.city || ''}`, '#2E6F5E'],
        [endPt, `${dest.iata || 'DST'} · ${dest.city || ''}`, '#D9531E'],
      ]) {
        window.L.circle([pt.lat, pt.lon], {
          radius: 16000,
          color,
          weight: 1.5,
          opacity: 0.55,
          fillColor: color,
          fillOpacity: 0.08,
        }).addTo(this.flightLayer);

        window.L.circleMarker([pt.lat, pt.lon], {
          radius: 6,
          color: '#ffffff',
          weight: 2,
          fillColor: color,
          fillOpacity: 1,
        })
          .bindPopup(`<strong>${escapeHtml(label)}</strong><br/>Detailed cache zone (z10–z13)`)
          .addTo(this.flightLayer);
      }

      if (position && Number.isFinite(position.lat) && Number.isFinite(position.lon)) {
        let planeLon = position.lon;
        const midLon = unwrapped[Math.floor(unwrapped.length / 2)].lon;
        if (Math.abs(planeLon - midLon) > 180) {
          planeLon += planeLon < midLon ? 360 : -360;
        }
        const planeIcon = window.L.divIcon({
          className: 'plane-marker flat-plane-marker',
          html: createFlatPlaneSvg('#181715', position.headingDeg ?? 90, 24),
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        });
        const posAltFt = clampAltitudeFt(position.altFt);
        window.L.marker([position.lat, planeLon], { icon: planeIcon })
          .bindPopup(
            `<strong>${escapeHtml(flight.flightCode)}</strong> (${escapeHtml(position.sourceLabel)})<br/>` +
              `Alt: ${posAltFt !== null ? `${posAltFt.toLocaleString('en-US')} ft` : '—'} · ` +
              `Spd: ${position.groundSpeedKt !== null ? `${position.groundSpeedKt} kt` : '—'}`
          )
          .addTo(this.flightLayer);
      }

      this.lastBounds = window.L.latLngBounds(latLngs);
      this.map.fitBounds(this.lastBounds, this._getVisibleFitPadding(28, { maxZoom: 11 }));
    } else if (position && Number.isFinite(position.lat) && Number.isFinite(position.lon)) {
      const boundsPts = [[position.lat, position.lon]];
      const anchor = origin || dest;
      if (anchor && Number.isFinite(anchor.lat) && Number.isFinite(anchor.lon)) {
        const color = origin ? '#2E6F5E' : '#D9531E';
        window.L.polyline(
          [
            [anchor.lat, anchor.lon],
            [position.lat, position.lon],
          ],
          { color: '#D9531E', weight: 2.4, opacity: 0.85, dashArray: '5 5' }
        ).addTo(this.flightLayer);

        window.L.circleMarker([anchor.lat, anchor.lon], {
          radius: 6,
          color: '#ffffff',
          weight: 2,
          fillColor: color,
          fillOpacity: 1,
        })
          .bindPopup(`<strong>${escapeHtml(anchor.iata)}</strong> · ${escapeHtml(anchor.city || '')}`)
          .addTo(this.flightLayer);

        boundsPts.push([anchor.lat, anchor.lon]);
      }

      const planeIcon = window.L.divIcon({
        className: 'plane-marker flat-plane-marker',
        html: createFlatPlaneSvg('#181715', position.headingDeg ?? 0, 24),
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });
      const posAltFt = clampAltitudeFt(position.altFt);
      window.L.marker([position.lat, position.lon], { icon: planeIcon })
        .bindPopup(
          `<strong>${escapeHtml(flight.flightCode)}</strong> (${escapeHtml(position.sourceLabel)})<br/>` +
            `Alt: ${posAltFt !== null ? `${posAltFt.toLocaleString('en-US')} ft` : '—'} · ` +
            `Spd: ${position.groundSpeedKt !== null ? `${position.groundSpeedKt} kt` : '—'}`
        )
        .addTo(this.flightLayer);

      if (boundsPts.length > 1) {
        this.lastBounds = window.L.latLngBounds(boundsPts);
        this.map.fitBounds(this.lastBounds, this._getVisibleFitPadding(32, { maxZoom: 12 }));
      } else {
        this.map.setView([position.lat, position.lon], 11);
      }
    }
  }

  fitLastBounds() {
    if (this.map && this.lastBounds) {
      if (this.mode === 'airport' && this.radarContext?.airport) {
        const a = this.radarContext.airport;
        this.map.setView([a.lat, a.lon], AIRPORT_RUNWAY_ZOOM);
      } else {
        this.map.fitBounds(this.lastBounds, this._getVisibleFitPadding(28, { maxZoom: 11 }));
      }
    }
  }
}
