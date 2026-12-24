import { jsonResponse, optionsResponse } from './_shared/cors.js';
import { extractFlightsFromIcs } from '../../public/js/domain/icsCalendarParser.js';

const ALLOWED_ICS_HOSTS = new Set([
  'calendar.google.com',
  'p01-caldav.icloud.com',
  'outlook.live.com',
  'outlook.office365.com',
]);

const MAX_ICS_BYTES = 2 * 1024 * 1024; // 2 MB cap to prevent OOM DoS

export function onRequestOptions() {
  return optionsResponse();
}

/**
 * Free zero-API-key proxy for fetching a user's Google Calendar private iCal (.ics) URL
 * and returning extracted flight itineraries cleanly.
 */
export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const fetchFn = context.env?.FETCH_FN || fetch;
  const timeoutMs = Number(context.env?.ICS_TIMEOUT_MS || 8000);
  const maxBytes = Number(context.env?.ICS_MAX_BYTES || MAX_ICS_BYTES);
  const targetRaw = (url.searchParams.get('url') || '').trim();
  const includePast = url.searchParams.get('includePast') === '1';

  let targetUrl;
  try {
    targetUrl = new URL(targetRaw);
  } catch {
    return jsonResponse({ error: 'Enter a valid HTTPS Google Calendar iCal (.ics) URL.' }, 400);
  }

  const hasDisallowedPort = Boolean(targetUrl.port && targetUrl.port !== '443');
  const hasUserInfo = Boolean(targetUrl.username || targetUrl.password);
  if (
    targetUrl.protocol !== 'https:' ||
    hasDisallowedPort ||
    hasUserInfo ||
    !ALLOWED_ICS_HOSTS.has(targetUrl.hostname.toLowerCase())
  ) {
    return jsonResponse(
      { error: 'Only HTTPS Google Calendar, iCloud, or Outlook .ics URLs are supported.' },
      400
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(targetUrl.toString(), {
      redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'text/calendar, text/plain;q=0.9', 'User-Agent': 'SkylineFlightTracker/1.0' },
    });
    if (res.status >= 300 && res.status < 400) {
      return jsonResponse({ error: 'Calendar feed redirects are not permitted.' }, 502);
    }
    if (!res.ok) {
      return jsonResponse({ error: `Calendar feed returned HTTP ${res.status}.` }, 502);
    }
    const contentLength = Number(res.headers?.get?.('content-length') || 0);
    if (contentLength > maxBytes) {
      return jsonResponse({ error: 'Calendar feed exceeds maximum allowed size.' }, 413);
    }
    const icsText = await res.text();
    if (icsText.length > maxBytes) {
      return jsonResponse({ error: 'Calendar feed exceeds maximum allowed size.' }, 413);
    }
    const flights = extractFlightsFromIcs(icsText, { includePast });
    return jsonResponse({ ok: true, count: flights.length, flights });
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return jsonResponse(
      { error: isTimeout ? 'Calendar feed request timed out.' : 'Failed to fetch calendar feed.' },
      502
    );
  } finally {
    clearTimeout(timer);
  }
}
