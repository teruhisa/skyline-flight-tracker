import { AIRLINE_BY_IATA, AIRLINE_BY_ICAO } from '../data/airlines.js';

/**
 * 42 popular US, Japan/APAC, European, Canada/Mexico, and Middle East airline logos
 * vendored locally in /icons/airlines/{IATA}.png (64x64 retina PNGs, ~176 KB total)
 * for instant, zero-external-dependency offline rendering.
 */
export const BUNDLED_AIRLINE_LOGOS = new Set([
  // US Majors & Low-Cost
  'UA', 'DL', 'AA', 'WN', 'AS', 'B6', 'HA', 'NK', 'F9', 'G4', 'SY', 'MX',
  // US Regionals
  'OO', 'YX', 'MQ', 'QX', '9E', 'YV',
  // Japan & Asia-Pacific
  'JL', 'NH', 'ZG', 'SQ', 'CX', 'BR', 'CI', 'JX', 'KE', 'OZ', 'QF', 'NZ',
  // Canada, Mexico, Europe & Middle East
  'AC', 'WS', 'AM', 'BA', 'VS', 'LH', 'LX', 'AF', 'KL', 'EK', 'QR', 'TK',
]);

function escapeAttr(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function resolveAirlineInfo(codeOrIcao) {
  const clean = String(codeOrIcao || '').trim().toUpperCase();
  if (!clean) return { iata: '', name: 'Flight', known: false };

  const prefix3 = clean.slice(0, 3);
  if (/^[A-Z]{3}$/.test(prefix3)) {
    if (AIRLINE_BY_ICAO.has(prefix3)) {
      return { ...AIRLINE_BY_ICAO.get(prefix3), known: true };
    }
    // Do not misattribute unknown 3-letter ICAO callsigns (e.g. BAX123) to 2-letter IATA airlines
    return { iata: clean.slice(0, 2).replace(/[^A-Z0-9]/g, '') || '--', name: clean, known: false };
  }

  const prefix2 = clean.slice(0, 2);
  if (AIRLINE_BY_IATA.has(prefix2)) {
    return { ...AIRLINE_BY_IATA.get(prefix2), known: true };
  }

  return { iata: prefix2.replace(/[^A-Z0-9]/g, '') || '--', name: clean, known: false };
}

export function renderFallbackMonogramSvg(code, label, size = 24) {
  const safeSize = Math.max(12, Math.min(96, Math.round(Number(size) || 24)));
  const badgeText = escapeAttr((code || '--').slice(0, 2));
  const safeLabel = escapeAttr(label || code || 'Airline');
  return `<svg class="airline-icon-svg" width="${safeSize}" height="${safeSize}" viewBox="0 0 24 24" role="img" aria-label="${safeLabel}" title="${safeLabel}">
    <rect x="0.5" y="0.5" width="23" height="23" rx="5.5" fill="#E5E1D8" stroke="rgba(24,23,21,0.18)" stroke-width="1"/>
    <text x="12" y="15.5" text-anchor="middle" fill="#181715" font-size="9.5" font-weight="700" font-family="ui-monospace, SF Mono, Menlo, monospace">${badgeText}</text>
  </svg>`;
}

/**
 * Renders the official airline logo (self-hosted local PNG for 42 popular airlines,
 * live-cached CDN fallback for other known IATA carriers, and clean Braun monogram SVG
 * for private/GA/unknown callsigns).
 */
export function renderAirlineIconSvg(codeOrIcao, airlineNameFallback = '', size = 24) {
  const safeSize = Math.max(12, Math.min(96, Math.round(Number(size) || 24)));
  const info = resolveAirlineInfo(codeOrIcao);
  const code = info.iata || '';
  const rawLabel = airlineNameFallback || info.name || code || 'Airline';
  const label = escapeAttr(rawLabel);

  if (info.known && code && BUNDLED_AIRLINE_LOGOS.has(code)) {
    return `<img class="airline-logo-img airline-icon-svg" src="/icons/airlines/${code}.png" width="${safeSize}" height="${safeSize}" alt="${label}" title="${label}" decoding="async" />`;
  }

  if (info.known && code && /^[A-Z0-9]{2}$/.test(code)) {
    const safeCode = escapeAttr(code);
    return `<img class="airline-logo-img airline-icon-svg" src="https://pics.avs.io/al_square/64/64/${safeCode}.png" width="${safeSize}" height="${safeSize}" alt="${label}" title="${label}" decoding="async" />`;
  }

  return renderFallbackMonogramSvg(code, rawLabel, safeSize);
}
