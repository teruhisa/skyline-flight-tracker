/**
 * D2 · Bi-Compax Sub-Dial Pilot Chronograph (Warm Ivory Braun Atelier)
 * Pure SVG generator for Skyline's R2 Route tab right column:
 *   - Main Altimeter dial (0–45,000 ft) with 12-o'clock digital aperture & Signal Orange hand
 *   - Nested 6-o'clock recessed Ground Speed sub-dial (0–600 kt) with sweeping Carbon needle
 */

export const CHRONO_SPEC = Object.freeze({
  maxAltFt: 45000,
  maxSpeedKt: 600,
  altStartDeg: -135,
  altSweepDeg: 270,
  spdStartDeg: -130,
  spdSweepDeg: 260,
});

function polar(cx, cy, r, deg) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function buildDialTicks(cx, cy, rOut, rIn, startDeg, endDeg, count, majorEvery) {
  let out = '';
  for (let i = 0; i <= count; i += 1) {
    const deg = startDeg + ((endDeg - startDeg) * i) / count;
    const maj = i % majorEvery === 0;
    const p1 = polar(cx, cy, rOut, deg);
    const p2 = polar(cx, cy, maj ? rIn - 2.3 : rIn, deg);
    out += `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="#181715" stroke-width="${maj ? 1.45 : 0.75}" stroke-opacity="${maj ? 0.72 : 0.28}" stroke-linecap="round"/>`;
  }
  return out;
}

export function computeDialAngles(altFt, groundSpeedKt, spec = CHRONO_SPEC) {
  const hasAlt = altFt !== null && altFt !== undefined && altFt !== '' && Number.isFinite(Number(altFt));
  const hasSpd =
    groundSpeedKt !== null &&
    groundSpeedKt !== undefined &&
    groundSpeedKt !== '' &&
    Number.isFinite(Number(groundSpeedKt));
  const altRatio = hasAlt ? Math.max(0, Math.min(1, Number(altFt) / spec.maxAltFt)) : 0;
  const spdRatio = hasSpd ? Math.max(0, Math.min(1, Number(groundSpeedKt) / spec.maxSpeedKt)) : 0;

  return {
    altAngleDeg: Number((spec.altStartDeg + altRatio * spec.altSweepDeg).toFixed(1)),
    spdAngleDeg: Number((spec.spdStartDeg + spdRatio * spec.spdSweepDeg).toFixed(1)),
    hasAlt,
    hasSpd,
  };
}

function formatAltAperture(altFt) {
  if (altFt === null || altFt === undefined || altFt === '' || !Number.isFinite(Number(altFt))) return '—';
  const n = Math.max(0, Math.round(Number(altFt)));
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

function formatVrateLabel(verticalRateFpm) {
  if (
    verticalRateFpm === null ||
    verticalRateFpm === undefined ||
    verticalRateFpm === '' ||
    !Number.isFinite(Number(verticalRateFpm))
  ) {
    return { text: 'ALT FT', color: '#69665F' };
  }
  const v = Math.round(Number(verticalRateFpm));
  if (v > 120) return { text: `ALT · +${v.toLocaleString('en-US')}`, color: '#D9531E' };
  if (v < -120) return { text: `ALT · ${v.toLocaleString('en-US')}`, color: '#2E6F5E' };
  return { text: 'ALT · LVL', color: '#69665F' };
}

export function renderBiCompaxChronographSvg({
  altFt = null,
  groundSpeedKt = null,
  verticalRateFpm = null,
} = {}) {
  const { altAngleDeg, spdAngleDeg, hasSpd } = computeDialAngles(altFt, groundSpeedKt);
  const altText = formatAltAperture(altFt);
  const spdText = hasSpd ? String(Math.max(0, Math.round(Number(groundSpeedKt)))) : '—';
  const vMeta = formatVrateLabel(verticalRateFpm);

  const outerTicks = buildDialTicks(62, 62, 51, 47, -135, 135, 24, 4);
  const subTicks = buildDialTicks(62, 87, 18.5, 16, -130, 130, 12, 3);

  return `<svg class="d2-chrono-svg" data-testid="d2-pilot-chronograph" width="122" height="122" viewBox="0 0 124 124" role="img" aria-label="Altitude ${altText} ft, Speed ${spdText} knots">
    <!-- Outer Brushed-Stone Bezel & Warm Ivory Main Dial -->
    <circle cx="62" cy="62" r="59" fill="#E5E1D8" stroke="rgba(24,23,21,0.18)" stroke-width="1.2"/>
    <circle cx="62" cy="62" r="53" fill="#FAF8F4" stroke="rgba(24,23,21,0.14)" stroke-width="0.9"/>
    ${outerTicks}

    <!-- 12-o'clock Digital Altimeter Aperture -->
    <rect x="38" y="23" width="48" height="16" rx="3.5" fill="#EFECE6" stroke="rgba(24,23,21,0.14)" stroke-width="0.8"/>
    <text x="62" y="34.2" text-anchor="middle" fill="#181715" font-size="10" font-family="ui-monospace, SF Mono, Menlo, monospace" font-weight="800">${altText}</text>
    <text x="62" y="46.5" text-anchor="middle" fill="${vMeta.color}" font-size="6.8" font-family="ui-monospace, SF Mono, Menlo, monospace" font-weight="700">${vMeta.text}</text>

    <!-- Recessed 6-o'clock Ground Speed Sub-Dial -->
    <circle cx="62" cy="87" r="20" fill="#EFECE6" stroke="rgba(24,23,21,0.16)" stroke-width="0.9"/>
    ${subTicks}
    <text x="62" y="81" text-anchor="middle" fill="#69665F" font-size="5.8" font-family="ui-monospace, SF Mono, Menlo, monospace" font-weight="700">KTS</text>
    <text x="62" y="101.5" text-anchor="middle" fill="#181715" font-size="7.5" font-family="ui-monospace, SF Mono, Menlo, monospace" font-weight="800">${spdText}</text>

    <!-- Sub-Dial Sweeping Carbon Speed Hand -->
    <g class="dial-hand" style="transform:rotate(${spdAngleDeg}deg);transform-origin:62px 87px;">
      <line x1="62" y1="90" x2="62" y2="71" stroke="#181715" stroke-width="1.6" stroke-linecap="round"/>
    </g>
    <circle cx="62" cy="87" r="2.1" fill="#181715"/>

    <!-- Main Sweeping Signal Orange Altimeter Hand -->
    <g class="dial-hand" style="transform:rotate(${altAngleDeg}deg);transform-origin:62px 62px;">
      <line x1="62" y1="71" x2="62" y2="14" stroke="#D9531E" stroke-width="2" stroke-linecap="round"/>
      <polygon points="62,11 59.5,18 64.5,18" fill="#D9531E"/>
    </g>
    <circle cx="62" cy="62" r="3.8" fill="#181715"/>
    <circle cx="62" cy="62" r="1.4" fill="#FAF8F4"/>
  </svg>`;
}
