const TAXI_MIN_SPEED_KT = 3;

/**
 * Resolves surface movement sub-states (arriving taxi-in vs holding short vs parked)
 * from a single rule so Quick Watch, map popups, and ATC strips never disagree.
 */
export function resolveSurfaceStatus(ac) {
  if (!ac || typeof ac !== 'object') {
    return {
      isMovingGround: false,
      isArrivingTaxi: false,
      isHoldingShort: false,
      badgePhase: 'ground',
    };
  }
  const speedKt = Number(ac.groundSpeedKt);
  const hasTaxiSpeed = Number.isFinite(speedKt) && speedKt >= TAXI_MIN_SPEED_KT;
  const isArrivingTaxi = Boolean(
    ac.phase === 'ground' && (ac.isArrivingTaxi || (!ac.isGroundVehicle && hasTaxiSpeed))
  );
  const isHoldingShort = Boolean(ac.phase === 'taxiing' && ac.holdingShort);
  const isMovingGround = Boolean(ac.phase === 'taxiing' || isArrivingTaxi);
  return {
    isMovingGround,
    isArrivingTaxi,
    isHoldingShort,
    badgePhase: isArrivingTaxi ? 'taxiing' : ac.phase,
  };
}

/**
 * Pure I1 · ICAO Silhouette phase icons and Braun Atelier phase metadata.
 * Shared across map focus micro-cards (F3), Quick Watch banner, and Airport summary filter chips.
 */
export function getPhaseBadgeMeta(phase, ac = null) {
  const surface = ac ? resolveSurfaceStatus({ ...ac, phase: ac.phase ?? phase }) : null;
  if (phase === 'taking_off') {
    return {
      label: 'TAKING OFF',
      short: 'T/O',
      iconKey: 'takeoff',
      bg: '#D9531E',
      tintBg: 'rgba(217, 83, 30, 0.13)',
      tintBorder: 'rgba(217, 83, 30, 0.28)',
      color: '#FFFFFF',
    };
  }
  if (phase === 'taxiing') {
    return {
      label: surface?.isHoldingShort ? 'HOLD SHORT' : 'TAXIING',
      short: surface?.isHoldingShort ? 'HOLD' : 'TAXI',
      iconKey: 'taxi',
      bg: '#B57614',
      tintBg: 'rgba(181, 118, 20, 0.15)',
      tintBorder: 'rgba(181, 118, 20, 0.30)',
      color: '#FFFFFF',
    };
  }
  if (phase === 'approaching') {
    return {
      label: 'APPROACHING',
      short: 'APP',
      iconKey: 'landing',
      bg: '#2E6F5E',
      tintBg: 'rgba(46, 111, 94, 0.14)',
      tintBorder: 'rgba(46, 111, 94, 0.28)',
      color: '#FFFFFF',
    };
  }
  if (phase === 'ground') {
    if (surface?.isArrivingTaxi) {
      return {
        label: 'TAXI IN',
        short: 'TAXI',
        iconKey: 'taxi',
        bg: '#B57614',
        tintBg: 'rgba(181, 118, 20, 0.15)',
        tintBorder: 'rgba(181, 118, 20, 0.30)',
        color: '#FFFFFF',
      };
    }
    return {
      label: 'PARKED',
      short: 'PRK',
      iconKey: 'parked',
      bg: '#69665F',
      tintBg: 'rgba(105, 102, 95, 0.13)',
      tintBorder: 'rgba(105, 102, 95, 0.25)',
      color: '#FFFFFF',
    };
  }
  return {
    label: 'AIRBORNE',
    short: 'AIR',
    iconKey: 'airborne',
    bg: '#181715',
    tintBg: 'rgba(24, 23, 21, 0.10)',
    tintBorder: 'rgba(24, 23, 21, 0.22)',
    color: '#FFFFFF',
  };
}

/**
 * I1 · ICAO Silhouette flat SVG phase icons for Takeoff, Landing, Taxi, and Parked/Airborne.
 */
export function renderPhaseIconSvg(phase, size = 14, ac = null) {
  const resolvedPhase =
    ac && resolveSurfaceStatus({ ...ac, phase: ac.phase ?? phase }).isArrivingTaxi
      ? 'taxiing'
      : phase;
  if (resolvedPhase === 'taking_off') {
    return `<svg class="phase-icon-svg" data-phase-icon="takeoff" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M3 19.2h18v1.8H3z"/>
      <path d="M21.4 8.6c-.4-.9-1.5-1.3-2.5-.9l-4.6 1.8-5.9-3.9-1.7.7 3.7 4.7-4.1 1.6-2-1.4-1.3.5 2.4 3.5c.3.5.9.7 1.5.5l13.6-5.2c.9-.3 1.3-1.2.9-1.9z"/>
    </svg>`;
  }
  if (resolvedPhase === 'approaching') {
    return `<svg class="phase-icon-svg" data-phase-icon="landing" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M3 19.2h18v1.8H3z"/>
      <path d="M20.3 15.1c.5-.8.2-1.8-.6-2.3l-4.2-2.4-.7-7-1.6-.9-.3 6-3.8-2.2-.3-2.4-1.2-.7-.8 4.2c-.1.5.1 1.1.6 1.4l10.6 6.2c.8.5 1.8.2 2.3-.6z"/>
    </svg>`;
  }
  if (resolvedPhase === 'taxiing') {
    return `<svg class="phase-icon-svg" data-phase-icon="taxi" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M2.5 18.8h4v1.7h-4zm5.8 0h4v1.7h-4zm5.8 0h4v1.7h-4zm5.6 0H21.5v1.7h-1.8z"/>
      <path d="M21.2 12.6c0-.9-.8-1.6-1.8-1.6h-4.7L10.3 5.5H8.5l2.2 5.5H6.2l-1.5-2.1H3.3l1.1 3.6c.2.6.8 1.1 1.5 1.1h13.5c1 0 1.8-.4 1.8-1z"/>
      <circle cx="8.2" cy="15.3" r="1.15"/>
      <circle cx="15.8" cy="15.3" r="1.15"/>
    </svg>`;
  }
  if (resolvedPhase === 'ground') {
    return `<svg class="phase-icon-svg" data-phase-icon="parked" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="4" y="18.8" width="16" height="1.8" rx="0.9"/>
      <path d="M20.5 12.6c0-.9-.8-1.6-1.8-1.6h-4.5L10 6H8.3l2 5H6.2L4.8 9H3.5l1 3.5c.2.6.8 1.1 1.5 1.1h12.7c1 0 1.8-.4 1.8-1z"/>
    </svg>`;
  }
  return `<svg class="phase-icon-svg" data-phase-icon="airborne" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M21 12.8c0-.8-.7-1.4-1.6-1.4h-4.8L10 5.5H8.2l2.2 5.9H6l-1.6-2H3l1.1 3.4L3 16.2h1.4l1.6-2h4.4l-2.2 5.8H10l4.6-5.8h4.8c.9 0 1.6-.6 1.6-1.4z"/>
  </svg>`;
}
