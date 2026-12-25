import {
  jsonResponse,
  methodNotAllowedResponse,
  optionsResponse,
  rejectIfDisallowedOrigin,
} from './_shared/cors.js';
import { extractFlightsFromIcs } from '../../public/js/domain/icsCalendarParser.js';

const ALLOWED_ICS_HOSTS = new Set([
  'calendar.google.com',
  'outlook.live.com',
  'outlook.office365.com',
]);
const ICLOUD_CALDAV_HOST_RE = /^p\d{2,3}-caldav\.icloud\.com$/;

const MAX_REQUEST_BYTES = 4096;
const MAX_URL_LENGTH = 2048;
const MAX_ICS_BYTES = 2 * 1024 * 1024;
const USER_AGENT = 'SkylineFlightTracker/1.0 (+https://github.com/teruhisa/skyline-flight-tracker)';
const NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
});

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function isAllowedIcsHost(hostLower) {
  return ALLOWED_ICS_HOSTS.has(hostLower) || ICLOUD_CALDAV_HOST_RE.test(hostLower);
}

async function readStreamWithLimit(body, maxBytes, onOverflow) {
  if (!body || typeof body.getReader !== 'function') return '';
  const reader = body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          onOverflow?.();
          await reader.cancel().catch(() => {});
          const err = new Error('PAYLOAD_TOO_LARGE');
          err.code = 'PAYLOAD_TOO_LARGE';
          throw err;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock?.();
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

export function onRequestOptions(context) {
  return optionsResponse(context?.request, context?.env, { methods: 'POST, OPTIONS' });
}

export async function onRequestPost(context) {
  const { cors, rejected } = rejectIfDisallowedOrigin(context.request, context.env, {
    methods: 'POST, OPTIONS',
  });
  if (rejected) return rejected;

  const contentType = (context.request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return jsonResponse(
      { error: 'Content-Type must be application/json.' },
      415,
      NO_STORE_HEADERS,
      cors
    );
  }

  let bodyObj;
  try {
    let rawBody;
    if (context.request.body) {
      rawBody = await readStreamWithLimit(context.request.body, MAX_REQUEST_BYTES);
    } else {
      rawBody = await context.request.text();
      if (new TextEncoder().encode(rawBody).byteLength > MAX_REQUEST_BYTES) {
        return jsonResponse({ error: 'Request payload too large.' }, 413, NO_STORE_HEADERS, cors);
      }
    }
    bodyObj = JSON.parse(rawBody || '{}');
  } catch (err) {
    if (err?.code === 'PAYLOAD_TOO_LARGE') {
      return jsonResponse({ error: 'Request payload too large.' }, 413, NO_STORE_HEADERS, cors);
    }
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400, NO_STORE_HEADERS, cors);
  }

  if (!bodyObj || typeof bodyObj !== 'object' || Array.isArray(bodyObj)) {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400, NO_STORE_HEADERS, cors);
  }

  const targetRaw = typeof bodyObj.url === 'string' ? bodyObj.url.trim() : '';
  const includePast = Boolean(bodyObj.includePast);
  if (!targetRaw || targetRaw.length > MAX_URL_LENGTH) {
    return jsonResponse(
      { error: 'Enter a valid HTTPS Google Calendar iCal (.ics) URL.' },
      400,
      NO_STORE_HEADERS,
      cors
    );
  }

  let targetUrl;
  try {
    targetUrl = new URL(targetRaw);
  } catch {
    return jsonResponse(
      { error: 'Enter a valid HTTPS Google Calendar iCal (.ics) URL.' },
      400,
      NO_STORE_HEADERS,
      cors
    );
  }

  const hostLower = targetUrl.hostname.toLowerCase();
  const hasDisallowedPort = Boolean(targetUrl.port && targetUrl.port !== '443');
  const hasUserInfo = Boolean(targetUrl.username || targetUrl.password);
  const badGooglePath =
    hostLower === 'calendar.google.com' &&
    !(targetUrl.pathname.startsWith('/calendar/ical/') && targetUrl.pathname.endsWith('.ics'));

  if (
    targetUrl.protocol !== 'https:' ||
    hasDisallowedPort ||
    hasUserInfo ||
    !isAllowedIcsHost(hostLower) ||
    badGooglePath
  ) {
    return jsonResponse(
      { error: 'Only HTTPS Google Calendar, iCloud, or Outlook .ics URLs are supported.' },
      400,
      NO_STORE_HEADERS,
      cors
    );
  }

  const fetchFn = context.env?.FETCH_FN || fetch;
  const timeoutMs = parsePositiveInt(context.env?.ICS_TIMEOUT_MS, 8000);
  const maxBytes = parsePositiveInt(context.env?.ICS_MAX_BYTES, MAX_ICS_BYTES);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(targetUrl.toString(), {
      redirect: 'manual',
      signal: controller.signal,
      headers: { Accept: 'text/calendar, text/plain;q=0.9', 'User-Agent': USER_AGENT },
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel?.().catch(() => {});
      return jsonResponse(
        { error: 'Calendar feed redirects are not permitted.' },
        502,
        NO_STORE_HEADERS,
        cors
      );
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return jsonResponse(
        { error: `Calendar feed returned HTTP ${res.status}.` },
        502,
        NO_STORE_HEADERS,
        cors
      );
    }
    const upstreamType = (res.headers?.get?.('content-type') || '').toLowerCase();
    if (
      upstreamType &&
      !upstreamType.startsWith('text/calendar') &&
      !upstreamType.startsWith('text/plain') &&
      !upstreamType.startsWith('application/octet-stream')
    ) {
      await res.body?.cancel?.().catch(() => {});
      return jsonResponse(
        { error: 'Calendar feed did not return an iCalendar (.ics) file.' },
        502,
        NO_STORE_HEADERS,
        cors
      );
    }
    const contentLength = Number(res.headers?.get?.('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      return jsonResponse(
        { error: 'Calendar feed exceeds maximum allowed size.' },
        413,
        NO_STORE_HEADERS,
        cors
      );
    }

    let icsText;
    if (res.body) {
      icsText = await readStreamWithLimit(res.body, maxBytes, () => controller.abort());
    } else {
      icsText = await res.text();
      if (new TextEncoder().encode(icsText).byteLength > maxBytes) {
        return jsonResponse(
          { error: 'Calendar feed exceeds maximum allowed size.' },
          413,
          NO_STORE_HEADERS,
          cors
        );
      }
    }

    const flights = extractFlightsFromIcs(icsText, { includePast });
    return jsonResponse({ ok: true, count: flights.length, flights }, 200, NO_STORE_HEADERS, cors);
  } catch (err) {
    if (err?.code === 'PAYLOAD_TOO_LARGE') {
      return jsonResponse(
        { error: 'Calendar feed exceeds maximum allowed size.' },
        413,
        NO_STORE_HEADERS,
        cors
      );
    }
    const isTimeout = err?.name === 'AbortError';
    return jsonResponse(
      { error: isTimeout ? 'Calendar feed request timed out.' : 'Failed to fetch calendar feed.' },
      502,
      NO_STORE_HEADERS,
      cors
    );
  } finally {
    clearTimeout(timer);
  }
}

export function onRequest(context) {
  return methodNotAllowedResponse(context?.request, context?.env, 'POST, OPTIONS');
}
