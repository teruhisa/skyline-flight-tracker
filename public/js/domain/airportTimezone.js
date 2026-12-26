/**
 * Pure IANA timezone lookup and live Dual-Clock view model builder for T1-A.
 * Uses native Intl.DateTimeFormat (zero external dependencies, full DST support).
 */

const IATA_TIMEZONE = Object.freeze({
  // US Pacific
  SFO: 'America/Los_Angeles', SJC: 'America/Los_Angeles', OAK: 'America/Los_Angeles',
  SMF: 'America/Los_Angeles', LAX: 'America/Los_Angeles', BUR: 'America/Los_Angeles',
  SNA: 'America/Los_Angeles', ONT: 'America/Los_Angeles', LGB: 'America/Los_Angeles',
  SAN: 'America/Los_Angeles', PSP: 'America/Los_Angeles', SEA: 'America/Los_Angeles',
  PAE: 'America/Los_Angeles', PDX: 'America/Los_Angeles', LAS: 'America/Los_Angeles',
  RNO: 'America/Los_Angeles', SBA: 'America/Los_Angeles', SBP: 'America/Los_Angeles',
  MRY: 'America/Los_Angeles', FAT: 'America/Los_Angeles', BFL: 'America/Los_Angeles',
  STS: 'America/Los_Angeles', ACV: 'America/Los_Angeles', RDD: 'America/Los_Angeles',
  EUG: 'America/Los_Angeles', MFR: 'America/Los_Angeles', RDM: 'America/Los_Angeles',
  GEG: 'America/Los_Angeles', YYJ: 'America/Vancouver',
  // US Mountain / Arizona / Hawaii / Alaska / Guam
  PHX: 'America/Phoenix', TUS: 'America/Phoenix', SLC: 'America/Denver', DEN: 'America/Denver',
  BOI: 'America/Boise', SUN: 'America/Boise', BZN: 'America/Denver', MSO: 'America/Denver',
  FCA: 'America/Denver', BIL: 'America/Denver', JAC: 'America/Denver', ASE: 'America/Denver',
  EGE: 'America/Denver', COS: 'America/Denver', ABQ: 'America/Denver',
  HNL: 'Pacific/Honolulu', OGG: 'Pacific/Honolulu', KOA: 'Pacific/Honolulu',
  LIH: 'Pacific/Honolulu', ITO: 'Pacific/Honolulu', ANC: 'America/Anchorage', GUM: 'Pacific/Guam',
  // US Central
  ORD: 'America/Chicago', MDW: 'America/Chicago', DFW: 'America/Chicago',
  DAL: 'America/Chicago', IAH: 'America/Chicago', HOU: 'America/Chicago',
  AUS: 'America/Chicago', SAT: 'America/Chicago', MSP: 'America/Chicago',
  STL: 'America/Chicago', MCI: 'America/Chicago', BNA: 'America/Chicago',
  MSY: 'America/Chicago', OMA: 'America/Chicago', MKE: 'America/Chicago',
  OKC: 'America/Chicago', TUL: 'America/Chicago', MEM: 'America/Chicago',
  // US Eastern & PR
  DTW: 'America/Detroit', ATL: 'America/New_York', CLT: 'America/New_York',
  RDU: 'America/New_York', MIA: 'America/New_York', FLL: 'America/New_York',
  MCO: 'America/New_York', TPA: 'America/New_York', EWR: 'America/New_York',
  JFK: 'America/New_York', LGA: 'America/New_York', HPN: 'America/New_York',
  TEB: 'America/New_York', ISP: 'America/New_York', BOS: 'America/New_York',
  PHL: 'America/New_York', IAD: 'America/New_York', DCA: 'America/New_York',
  BWI: 'America/New_York', PIT: 'America/New_York', CLE: 'America/New_York',
  CVG: 'America/New_York', IND: 'America/Indiana/Indianapolis', SJU: 'America/Puerto_Rico',
  CMH: 'America/New_York', SDF: 'America/Kentucky/Louisville', BUF: 'America/New_York',
  BDL: 'America/New_York', CHS: 'America/New_York', SAV: 'America/New_York',
  JAX: 'America/New_York', RSW: 'America/New_York', PBI: 'America/New_York',
  // Canada, Mexico & LatAm
  YVR: 'America/Vancouver', YYZ: 'America/Toronto', YUL: 'America/Toronto',
  YYC: 'America/Edmonton', YEG: 'America/Edmonton', YOW: 'America/Toronto',
  SJO: 'America/Costa_Rica', LIR: 'America/Costa_Rica', MBJ: 'America/Jamaica',
  SAL: 'America/El_Salvador', GUA: 'America/Guatemala', BZE: 'America/Belize',
  MGA: 'America/Managua', SAP: 'America/Tegucigalpa', MTY: 'America/Monterrey',
  NAS: 'America/Nassau', PUJ: 'America/Santo_Domingo',
  MEX: 'America/Mexico_City', CUN: 'America/Cancun',
  SJD: 'America/Mazatlan', PVR: 'America/Mexico_City', GDL: 'America/Mexico_City',
  GRU: 'America/Sao_Paulo', BOG: 'America/Bogota', LIM: 'America/Lima',
  SCL: 'America/Santiago', EZE: 'America/Argentina/Buenos_Aires', PTY: 'America/Panama',
  // Japan
  HND: 'Asia/Tokyo', NRT: 'Asia/Tokyo', KIX: 'Asia/Tokyo', ITM: 'Asia/Tokyo',
  CTS: 'Asia/Tokyo', FUK: 'Asia/Tokyo', NGO: 'Asia/Tokyo', OKA: 'Asia/Tokyo',
  // Asia-Pacific
  ICN: 'Asia/Seoul', GMP: 'Asia/Seoul', TPE: 'Asia/Taipei', HKG: 'Asia/Hong_Kong',
  SIN: 'Asia/Singapore', XSP: 'Asia/Singapore', BKK: 'Asia/Bangkok', KUL: 'Asia/Kuala_Lumpur',
  JHB: 'Asia/Kuala_Lumpur',
  MNL: 'Asia/Manila', SGN: 'Asia/Ho_Chi_Minh', HAN: 'Asia/Ho_Chi_Minh',
  PEK: 'Asia/Shanghai', PVG: 'Asia/Shanghai', CAN: 'Asia/Shanghai',
  DEL: 'Asia/Kolkata', BOM: 'Asia/Kolkata', BLR: 'Asia/Kolkata',
  SYD: 'Australia/Sydney', BWU: 'Australia/Sydney', MEL: 'Australia/Melbourne', BNE: 'Australia/Brisbane',
  AKL: 'Pacific/Auckland', CHC: 'Pacific/Auckland', NAN: 'Pacific/Fiji', PPT: 'Pacific/Tahiti',
  // Europe & Middle East
  LHR: 'Europe/London', LGW: 'Europe/London', MAN: 'Europe/London', EDI: 'Europe/London',
  DUB: 'Europe/Dublin', CDG: 'Europe/Paris', ORY: 'Europe/Paris', LBG: 'Europe/Paris',
  AMS: 'Europe/Amsterdam', RTM: 'Europe/Amsterdam', EIN: 'Europe/Amsterdam',
  FRA: 'Europe/Berlin', MUC: 'Europe/Berlin', BER: 'Europe/Berlin',
  ZRH: 'Europe/Zurich', GVA: 'Europe/Zurich', VIE: 'Europe/Vienna',
  MAD: 'Europe/Madrid', BCN: 'Europe/Madrid', LIS: 'Europe/Lisbon',
  FCO: 'Europe/Rome', MXP: 'Europe/Rome', CPH: 'Europe/Copenhagen',
  ARN: 'Europe/Stockholm', OSL: 'Europe/Oslo', HEL: 'Europe/Helsinki',
  KEF: 'Atlantic/Reykjavik', ATH: 'Europe/Athens', IST: 'Europe/Istanbul',
  DXB: 'Asia/Dubai', DOH: 'Asia/Qatar', AUH: 'Asia/Dubai', TLV: 'Asia/Jerusalem',
  // Africa
  JNB: 'Africa/Johannesburg', HLA: 'Africa/Johannesburg', CPT: 'Africa/Johannesburg',
  DUR: 'Africa/Johannesburg', CAI: 'Africa/Cairo', ADD: 'Africa/Addis_Ababa',
  NBO: 'Africa/Nairobi', CMN: 'Africa/Casablanca', LOS: 'Africa/Lagos',
  ALG: 'Africa/Algiers', TUN: 'Africa/Tunis', ACC: 'Africa/Accra',
  DSS: 'Africa/Dakar', DAR: 'Africa/Dar_es_Salaam', MRU: 'Indian/Mauritius',
});

export function resolveAirportTimeZone(airport) {
  if (!airport) return null;
  if (airport.tz) return airport.tz;
  const code = String(airport.iata || airport).trim().toUpperCase();
  if (IATA_TIMEZONE[code]) return IATA_TIMEZONE[code];

  // Deterministic longitude fallback (~15 deg per hour) when airport isn't in the static table
  if (
    airport.lon !== null &&
    airport.lon !== undefined &&
    airport.lon !== '' &&
    Number.isFinite(Number(airport.lon))
  ) {
    const hours = Math.max(-12, Math.min(14, Math.round(Number(airport.lon) / 15)));
    // POSIX Etc/GMT sign is inverted (Etc/GMT+8 = UTC-8, Etc/GMT-9 = UTC+9)
    if (hours === 0) return 'UTC';
    return hours > 0 ? `Etc/GMT-${hours}` : `Etc/GMT+${Math.abs(hours)}`;
  }
  return null;
}

function getTimeZoneParts(date, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  });
  const parts = {};
  for (const p of dtf.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  // Wall-clock timestamp interpreted as UTC minus actual UTC timestamp = TZ offset in ms
  const asUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  const actualMinuteMs = Math.floor(date.getTime() / 60000) * 60000;
  const offsetMin = Math.round((asUtcMs - actualMinuteMs) / 60000);

  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const abbr = normalizeTzAbbr(parts.timeZoneName || '', offsetMin);

  return { timeText: `${hh}:${mm}`, dateKey, offsetMin, abbr };
}

function normalizeTzAbbr(rawAbbr, offsetMin) {
  const clean = String(rawAbbr || '').trim();
  if (clean && !/^GMT[+-]/.test(clean)) return clean;
  if (offsetMin === 0) return 'UTC';
  const sign = offsetMin > 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const h = Math.floor(absMin / 60);
  const m = absMin % 60;
  return m ? `UTC${sign}${h}:${String(m).padStart(2, '0')}` : `UTC${sign}${h}`;
}

export function formatOffsetDelta(diffMin) {
  if (!diffMin) return '0h';
  const sign = diffMin > 0 ? '+' : '-';
  const absMin = Math.abs(diffMin);
  const hours = absMin / 60;
  if (absMin % 60 === 0) return `${sign}${hours}h`;
  return `${sign}${Number(hours.toFixed(1))}h`;
}

export function formatClockInTimeZone(iso, timeZone) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return getTimeZoneParts(d, timeZone || getDeviceTimeZone()).timeText;
  } catch {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }
}

export function getDeviceTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Builds the T1-A Braun Two-Row Lock dual-clock model comparing Local Time against
 * Arrival Location Time. Returns `showDualClock: false` when both share the same UTC offset.
 */
export function buildDualClockViewModel({
  destAirport,
  localTimeZone = getDeviceTimeZone(),
  nowMs = Date.now(),
} = {}) {
  const destTz = resolveAirportTimeZone(destAirport);
  if (!destTz || !localTimeZone) {
    return { showDualClock: false, sameTimezone: true };
  }

  try {
    const now = new Date(nowMs);
    const loc = getTimeZoneParts(now, localTimeZone);
    const dst = getTimeZoneParts(now, destTz);
    const diffMin = dst.offsetMin - loc.offsetMin;

    if (diffMin === 0) {
      return {
        showDualClock: false,
        sameTimezone: true,
        localTime: loc.timeText,
        localTzAbbr: loc.abbr,
        destTime: dst.timeText,
        destTzAbbr: dst.abbr,
      };
    }

    // Calendar day delta between local date and arrival location date
    const locDayMs = Date.parse(`${loc.dateKey}T00:00:00Z`);
    const dstDayMs = Date.parse(`${dst.dateKey}T00:00:00Z`);
    const dayDiff = Math.round((dstDayMs - locDayMs) / 86400000);
    const dayDeltaLabel = dayDiff > 0 ? `+${dayDiff}D` : dayDiff < 0 ? `${dayDiff}D` : '';

    return {
      showDualClock: true,
      sameTimezone: false,
      localTime: loc.timeText,
      localTzAbbr: loc.abbr,
      destIata: destAirport?.iata || 'ARR',
      destTime: dst.timeText,
      destTzAbbr: dst.abbr,
      dayDeltaLabel,
      offsetLabel: formatOffsetDelta(diffMin),
      offsetDiffMin: diffMin,
    };
  } catch {
    return { showDualClock: false, sameTimezone: true };
  }
}
