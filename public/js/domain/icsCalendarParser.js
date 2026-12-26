import {
  extractConfirmationCode,
  extractFlightCandidatesWithSpan,
  extractFlightsFromCalendarEvents,
  extractRoutePair,
} from './calendarFlightExtractor.js';

const ISO_DATE_REGEX = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
const US_SLASH_DATE_REGEX = /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(20\d{2})(?![\d/])/g;
const MONTH_FIRST_DATE_REGEX =
  /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/gi;
const DAY_FIRST_DATE_REGEX =
  /\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?[\s-]+(20\d{2})\b/gi;

const MONTH_BY_NAME = Object.freeze({
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
});

function formatValidIsoDate(year, month, day) {
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const PASTED_DATE_PATTERNS = [
  {
    regex: ISO_DATE_REGEX,
    toIso: (m) => formatValidIsoDate(Number(m[1]), Number(m[2]), Number(m[3])),
  },
  {
    regex: US_SLASH_DATE_REGEX,
    toIso: (m) => formatValidIsoDate(Number(m[3]), Number(m[1]), Number(m[2])),
  },
  {
    regex: MONTH_FIRST_DATE_REGEX,
    toIso: (m) =>
      formatValidIsoDate(Number(m[3]), MONTH_BY_NAME[m[1].toLowerCase()] || 0, Number(m[2])),
  },
  {
    regex: DAY_FIRST_DATE_REGEX,
    toIso: (m) =>
      formatValidIsoDate(Number(m[3]), MONTH_BY_NAME[m[2].toLowerCase()] || 0, Number(m[1])),
  },
];

function extractFirstDateIso(text) {
  const input = String(text || '');
  if (!input) return null;
  let earliestIndex = Infinity;
  let earliestIso = null;

  for (const { regex, toIso } of PASTED_DATE_PATTERNS) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(input)) !== null) {
      if (match.index >= earliestIndex) break;
      const iso = toIso(match);
      if (iso) {
        earliestIndex = match.index;
        earliestIso = iso;
        break;
      }
    }
  }

  return earliestIso;
}

/**
 * Pure RFC 5545 iCalendar (.ics) VEVENT parser -> Google Calendar-compatible event objects
 * so users can import Google Calendar flights via private iCal URL or .ics file with ZERO API keys.
 */
function unfoldIcsLines(icsText) {
  return String(icsText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
}

function unescapeIcsText(val) {
  return String(val || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function findHeaderValueColon(line) {
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ':' && !inQuotes) return i;
  }
  return -1;
}

function parseIcsPropertyHeader(rawHeader) {
  const parts = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i < rawHeader.length; i += 1) {
    const ch = rawHeader[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ';' && !inQuotes) {
      parts.push(rawHeader.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(rawHeader.slice(start));

  const key = (parts[0] || '').trim().toUpperCase();
  const params = {};
  for (let i = 1; i < parts.length; i += 1) {
    const eqIdx = parts[i].indexOf('=');
    if (eqIdx <= 0) continue;
    const pName = parts[i].slice(0, eqIdx).trim().toUpperCase();
    let pVal = parts[i].slice(eqIdx + 1).trim();
    if (pVal.length >= 2 && pVal.startsWith('"') && pVal.endsWith('"')) {
      pVal = pVal.slice(1, -1);
    }
    params[pName] = pVal;
  }
  return { key, params };
}

function formatOffsetSuffix(offsetMin) {
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const oh = String(Math.floor(abs / 60)).padStart(2, '0');
  const om = String(abs % 60).padStart(2, '0');
  return `${sign}${oh}:${om}`;
}

function getTzOffsetMinutesAtInstant(utcMs, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const p of dtf.formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const asUtcMs = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second)
  );
  return Math.round((asUtcMs - utcMs) / 60000);
}

function resolveWallClockOffsetMinutes(y, m, d, hh, mm, ss, timeZone) {
  if (!timeZone) return null;
  try {
    const wallAsUtcMs = Date.UTC(y, m - 1, d, hh, mm, ss);
    // Two-pass evaluation resolves DST transition boundaries accurately.
    const firstOffset = getTzOffsetMinutesAtInstant(wallAsUtcMs, timeZone);
    const refinedUtcMs = wallAsUtcMs - firstOffset * 60000;
    return getTzOffsetMinutesAtInstant(refinedUtcMs, timeZone);
  } catch {
    return null;
  }
}

function parseIcsDateTime(raw, tzid = '') {
  if (!raw) return null;
  const clean = raw.trim();
  // YYYYMMDDTHHMMSSZ or YYYYMMDDTHHMMSS
  const dtMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (dtMatch) {
    const [, y, m, d, hh, mm, ss, z] = dtMatch;
    if (z === 'Z') {
      return { dateTime: `${y}-${m}-${d}T${hh}:${mm}:${ss}Z` };
    }
    const cleanTz = String(tzid || '').trim();
    if (cleanTz) {
      const offsetMin = resolveWallClockOffsetMinutes(
        Number(y),
        Number(m),
        Number(d),
        Number(hh),
        Number(mm),
        Number(ss),
        cleanTz
      );
      if (offsetMin !== null) {
        return {
          dateTime: `${y}-${m}-${d}T${hh}:${mm}:${ss}${formatOffsetSuffix(offsetMin)}`,
          timeZone: cleanTz,
        };
      }
    }
    return { dateTime: `${y}-${m}-${d}T${hh}:${mm}:${ss}` };
  }
  // YYYYMMDD (all-day)
  const dMatch = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dMatch) {
    const [, y, m, d] = dMatch;
    return { date: `${y}-${m}-${d}` };
  }
  return null;
}

export function parseIcsToCalendarEvents(icsText) {
  const lines = unfoldIcsLines(icsText);
  const events = [];
  let current = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {};
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current && current.start) events.push(current);
      current = null;
      continue;
    }
    if (!current) continue;

    const colonIdx = findHeaderValueColon(line);
    if (colonIdx <= 0) continue;
    const { key, params } = parseIcsPropertyHeader(line.slice(0, colonIdx));
    const value = line.slice(colonIdx + 1);

    if (key === 'UID') current.id = value.trim();
    else if (key === 'SUMMARY') current.summary = unescapeIcsText(value);
    else if (key === 'DESCRIPTION') current.description = unescapeIcsText(value);
    else if (key === 'LOCATION') current.location = unescapeIcsText(value);
    else if (key === 'STATUS') current.status = value.trim().toLowerCase();
    else if (key === 'DTSTART') current.start = parseIcsDateTime(value, params.TZID);
    else if (key === 'DTEND') current.end = parseIcsDateTime(value, params.TZID);
  }

  return events;
}

/**
 * Extracts upcoming (or recent -24h) flight itineraries from an .ics feed or file.
 */
export function extractFlightsFromIcs(icsText, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const includePast = Boolean(options.includePast);
  const minMs = nowMs - 24 * 3600 * 1000;
  const maxMs = nowMs + 180 * 24 * 3600 * 1000;

  const rawEvents = parseIcsToCalendarEvents(icsText);
  const filtered = includePast
    ? rawEvents
    : rawEvents.filter((ev) => {
        const iso = ev.start?.dateTime || (ev.start?.date ? `${ev.start.date}T00:00:00Z` : '');
        const ts = Date.parse(iso);
        return Number.isFinite(ts) && ts >= minMs && ts <= maxMs;
      });

  return extractFlightsFromCalendarEvents(filtered).map((f) => ({
    ...f,
    source: 'google_calendar',
  }));
}

function splitLineByFlightCandidates(line) {
  const candidates = extractFlightCandidatesWithSpan(line);
  if (candidates.length <= 1) return [line];

  const segments = [];
  let segStart = 0;
  let prev = candidates[0];
  for (let i = 1; i < candidates.length; i += 1) {
    const curr = candidates[i];
    const between = line.slice(prev.endIndex, curr.index);
    const shouldSplit =
      curr.parsed.iataCode !== prev.parsed.iataCode ||
      Boolean(extractFirstDateIso(between)) ||
      Boolean(extractRoutePair(between).originIata);
    if (shouldSplit) {
      const piece = line.slice(segStart, curr.index).trim();
      if (piece) segments.push(piece);
      segStart = curr.index;
      prev = curr;
    }
  }
  const tail = line.slice(segStart).trim();
  if (tail) segments.push(tail);
  return segments.length ? segments : [line];
}

function buildPastedFlightEvents(text, fallbackDateIso) {
  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const preamble = [];
  const chunks = [];
  for (const line of lines) {
    for (const seg of splitLineByFlightCandidates(line)) {
      if (extractFlightCandidatesWithSpan(seg).length > 0) {
        chunks.push([seg]);
      } else if (chunks.length > 0) {
        chunks[chunks.length - 1].push(seg);
      } else {
        preamble.push(seg);
      }
    }
  }
  if (!chunks.length) return [];

  const preambleText = preamble.join('\n');
  const preambleDate = extractFirstDateIso(preambleText);
  const preamblePnr = extractConfirmationCode(preambleText);
  const firstDate = extractFirstDateIso(text);
  const defaultDate = fallbackDateIso || new Date().toISOString().slice(0, 10);
  const stamp = Date.now();

  return chunks.map((chunk, idx) => {
    const chunkText = chunk.join('\n');
    const chunkDate = extractFirstDateIso(chunkText) || preambleDate || firstDate || defaultDate;
    const description =
      !extractConfirmationCode(chunkText) && preamblePnr
        ? `${chunkText}\nConfirmation: ${preamblePnr}`
        : chunkText;
    return {
      id: `paste_${stamp}_${idx}`,
      summary: chunk[0] || 'Flight',
      description,
      start: { date: chunkDate },
    };
  });
}

/**
 * Extracts flights from pasted plain text (e.g., copied Gmail confirmation or multi-leg itinerary).
 */
export function extractFlightsFromPastedText(text, fallbackDateIso) {
  if (!text || !text.trim()) return [];
  const syntheticEvents = buildPastedFlightEvents(text, fallbackDateIso);
  if (!syntheticEvents.length) return [];
  return extractFlightsFromCalendarEvents(syntheticEvents).map((f) => ({
    ...f,
    source: 'calendar_paste',
  }));
}
