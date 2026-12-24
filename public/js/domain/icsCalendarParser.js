import { extractFlightsFromCalendarEvents } from './calendarFlightExtractor.js';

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

function parseIcsDateTime(raw) {
  if (!raw) return null;
  const clean = raw.trim();
  // YYYYMMDDTHHMMSSZ or YYYYMMDDTHHMMSS
  const dtMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (dtMatch) {
    const [, y, m, d, hh, mm, ss, z] = dtMatch;
    return { dateTime: `${y}-${m}-${d}T${hh}:${mm}:${ss}${z || ''}` };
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

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const rawKey = line.slice(0, colonIdx).toUpperCase();
    const key = rawKey.split(';')[0];
    const value = line.slice(colonIdx + 1);

    if (key === 'UID') current.id = value.trim();
    else if (key === 'SUMMARY') current.summary = unescapeIcsText(value);
    else if (key === 'DESCRIPTION') current.description = unescapeIcsText(value);
    else if (key === 'LOCATION') current.location = unescapeIcsText(value);
    else if (key === 'STATUS') current.status = value.trim().toLowerCase();
    else if (key === 'DTSTART') current.start = parseIcsDateTime(value);
    else if (key === 'DTEND') current.end = parseIcsDateTime(value);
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

/**
 * Extracts flights from pasted plain text (e.g., copied Gmail confirmation or calendar note).
 */
export function extractFlightsFromPastedText(text, fallbackDateIso) {
  if (!text || !text.trim()) return [];
  const dateMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  const dateStr = dateMatch ? dateMatch[1] : fallbackDateIso || new Date().toISOString().slice(0, 10);

  return extractFlightsFromCalendarEvents([
    {
      id: `paste_${Date.now()}`,
      summary: text.split('\n')[0] || 'Flight',
      description: text,
      start: { date: dateStr },
    },
  ]).map((f) => ({ ...f, source: 'calendar_paste' }));
}
