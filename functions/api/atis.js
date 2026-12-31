import {
  getEdgeCache,
  jsonResponse,
  matchEdgeCache,
  methodNotAllowedResponse,
  optionsResponse,
  rejectIfDisallowedOrigin,
  respondFromCached,
  storeEdgeCache,
} from './_shared/cors.js';
import { findAirportByCode } from '../../public/js/domain/airportLocator.js';
import { parseDatisSummary } from '../../public/js/domain/atcRadio.js';

const SHARED_CACHE_CONTROL = 'public, max-age=60, s-maxage=120';
const ATIS_TIMEOUT_MS = 4000;

export function onRequestOptions(context) {
  return optionsResponse(context?.request, context?.env, { methods: 'GET, OPTIONS' });
}

export function isUsFaaDatisEligibleIcao(icao) {
  const code = String(icao || '').trim().toUpperCase();
  return /^(?:K[A-Z]{3}|PH[A-Z]{2}|PA[A-Z]{2}|PGUM|TJSJ)$/.test(code);
}

async function fetchWithTimeout(url, fetchFn, timeoutMs = ATIS_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeDatisPayload(raw, icao) {
  const entries = Array.isArray(raw) ? raw : [];
  const cleanEntries = entries
    .filter((entry) => entry && typeof entry === 'object' && typeof entry.datis === 'string' && entry.datis.trim())
    .map((entry) => {
      const text = entry.datis.trim();
      const parsed = parseDatisSummary(text);
      const rawType = String(entry.type || 'combined').trim().toLowerCase();
      const type = rawType === 'arr' || rawType === 'dep' ? rawType : 'combined';
      const codeMatch = typeof entry.code === 'string' && /^[A-Z]$/i.test(entry.code.trim())
        ? entry.code.trim().toUpperCase()
        : parsed.infoCode;
      const rawTime = typeof entry.time === 'string' && entry.time.trim() ? entry.time.trim().toUpperCase() : parsed.timeZulu;
      const normalizedTime = rawTime && /^\d{4}$/.test(rawTime) ? `${rawTime}Z` : rawTime;
      return {
        airport: String(entry.airport || icao).trim().toUpperCase(),
        type,
        code: codeMatch || null,
        time: normalizedTime || null,
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
        datis: text,
        summary: parsed.summary,
        wind: parsed.wind,
        altimeter: parsed.altimeter,
        runways: parsed.runways,
      };
    });

  if (!cleanEntries.length) return null;

  const primary =
    cleanEntries.find((e) => e.type === 'combined') ||
    cleanEntries.find((e) => e.type === 'dep') ||
    cleanEntries[0];

  return {
    icao: String(icao || primary.airport).trim().toUpperCase(),
    provider: 'faa-datis',
    fetchedAt: new Date().toISOString(),
    code: primary.code,
    time: primary.time,
    summary: primary.summary,
    wind: primary.wind,
    altimeter: primary.altimeter,
    runways: primary.runways,
    entries: cleanEntries,
  };
}

export async function onRequestGet(context) {
  const { cors, rejected } = rejectIfDisallowedOrigin(context.request, context.env, {
    methods: 'GET, OPTIONS',
  });
  if (rejected) return rejected;

  const url = new URL(context.request.url);
  const rawIcao = (url.searchParams.get('icao') || '').trim().toUpperCase();
  const rawIata = (url.searchParams.get('iata') || '').trim().toUpperCase();
  const rawCode = rawIcao || rawIata;

  if (!/^[A-Z]{3,4}$/.test(rawCode)) {
    return jsonResponse({ error: 'Valid airport IATA or ICAO code is required.' }, 400, {}, cors);
  }

  const airport = findAirportByCode(rawCode);
  const icao = airport?.icao || (rawCode.length === 4 ? rawCode : null);
  if (!icao) {
    return jsonResponse({ error: `Unknown airport code: ${rawCode}` }, 404, {}, cors);
  }

  if (!isUsFaaDatisEligibleIcao(icao)) {
    return jsonResponse(
      {
        ok: true,
        available: false,
        reason: 'us_datis_only',
        icao,
        iata: airport?.iata || null,
        atis: null,
      },
      200,
      { 'Cache-Control': 'public, max-age=3600, s-maxage=3600' },
      cors
    );
  }

  const edgeCache = getEdgeCache(context.env);
  const canonicalCacheReq = new Request(
    `${url.origin}/__cache/v1/atis?icao=${encodeURIComponent(icao)}`
  );
  const cachedRes = await matchEdgeCache(edgeCache, canonicalCacheReq);
  if (cachedRes) {
    return respondFromCached(cachedRes, cors, SHARED_CACHE_CONTROL);
  }

  const fetchFn = context.env?.FETCH_FN || fetch;
  const upstreamUrl = `https://atis.info/api/${encodeURIComponent(icao.toLowerCase())}`;

  try {
    const res = await fetchWithTimeout(upstreamUrl, fetchFn, ATIS_TIMEOUT_MS);
    if (res.status === 404) {
      await res.body?.cancel?.().catch(() => {});
      return jsonResponse(
        {
          ok: true,
          available: false,
          reason: 'not_published',
          icao,
          iata: airport?.iata || null,
          atis: null,
        },
        200,
        { 'Cache-Control': SHARED_CACHE_CONTROL },
        cors
      );
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return jsonResponse({ ok: false, error: `D-ATIS upstream HTTP ${res.status}` }, 502, {}, cors);
    }

    const raw = await res.json();
    const atis = normalizeDatisPayload(raw, icao);
    if (!atis) {
      return jsonResponse(
        {
          ok: true,
          available: false,
          reason: 'not_published',
          icao,
          iata: airport?.iata || null,
          atis: null,
        },
        200,
        { 'Cache-Control': SHARED_CACHE_CONTROL },
        cors
      );
    }

    const payload = {
      ok: true,
      available: true,
      icao,
      iata: airport?.iata || null,
      atis,
    };

    if (edgeCache) {
      const cacheable = new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=120',
        },
      });
      await storeEdgeCache(edgeCache, canonicalCacheReq, cacheable, context);
    }

    return jsonResponse(payload, 200, { 'Cache-Control': SHARED_CACHE_CONTROL }, cors);
  } catch {
    return jsonResponse({ ok: false, error: 'FAA D-ATIS temporarily unavailable' }, 503, {}, cors);
  }
}

export function onRequest(context) {
  return methodNotAllowedResponse(context?.request, context?.env, 'GET, OPTIONS');
}
