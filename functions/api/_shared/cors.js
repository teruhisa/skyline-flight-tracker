/**
 * Shared strict same-origin CORS, PoP cache helpers, and JSON response utilities
 * for Cloudflare Pages Functions.
 */

export const BASE_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
});

function parseOrigin(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function getAllowedOrigins(request, env = {}) {
  const allowed = new Set();
  if (request?.url) {
    const selfOrigin = parseOrigin(request.url);
    if (selfOrigin) allowed.add(selfOrigin);
  }
  const extraRaw = typeof env?.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS : '';
  for (const part of extraRaw.split(',')) {
    const parsed = parseOrigin(part);
    if (parsed) allowed.add(parsed);
  }
  return allowed;
}

export function evaluateCors(request, env = {}, { methods = 'GET, OPTIONS' } = {}) {
  const baseHeaders = {
    ...BASE_SECURITY_HEADERS,
    Vary: 'Origin',
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Content-Type, X-Aviationstack-Key, X-Airlabs-Key',
  };

  const rawOrigin = request?.headers?.get?.('Origin') ?? request?.headers?.get?.('origin') ?? null;
  if (rawOrigin === null || rawOrigin === '') {
    return { allowed: true, origin: null, headers: baseHeaders };
  }

  const normalized = parseOrigin(rawOrigin);
  const allowedOrigins = getAllowedOrigins(request, env);
  if (!normalized || !allowedOrigins.has(normalized)) {
    return { allowed: false, origin: null, headers: baseHeaders };
  }

  return {
    allowed: true,
    origin: normalized,
    headers: {
      ...baseHeaders,
      'Access-Control-Allow-Origin': normalized,
    },
  };
}

export function jsonResponse(payload, status = 200, extraHeaders = {}, corsCtx = null) {
  const corsHeaders = corsCtx ? corsCtx.headers : { ...BASE_SECURITY_HEADERS, Vary: 'Origin' };
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

export function optionsResponse(request, env = {}, { methods = 'GET, OPTIONS' } = {}) {
  const cors = evaluateCors(request, env, { methods });
  if (!cors.allowed) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, { 'Cache-Control': 'no-store' }, cors);
  }
  return new Response(null, {
    status: 204,
    headers: {
      ...cors.headers,
      'Access-Control-Max-Age': '600',
    },
  });
}

export function methodNotAllowedResponse(request, env = {}, allow = 'GET, OPTIONS') {
  const cors = evaluateCors(request, env, { methods: allow });
  return jsonResponse({ error: 'Method Not Allowed' }, 405, { Allow: allow, 'Cache-Control': 'no-store' }, cors);
}

export function rejectIfDisallowedOrigin(request, env = {}, { methods = 'GET, OPTIONS' } = {}) {
  const cors = evaluateCors(request, env, { methods });
  if (!cors.allowed) {
    return {
      cors,
      rejected: jsonResponse({ error: 'Origin not allowed.' }, 403, { 'Cache-Control': 'no-store' }, cors),
    };
  }
  return { cors, rejected: null };
}

/**
 * Safely accesses Cloudflare's PoP Edge Cache (caches.default) when running on Workers/Pages.
 */
export function getEdgeCache(env = {}) {
  if (env?.DISABLE_EDGE_CACHE === '1') return null;
  if (typeof caches !== 'undefined' && caches?.default) {
    return caches.default;
  }
  return null;
}

export async function matchEdgeCache(edgeCache, cacheRequest) {
  if (!edgeCache) return null;
  try {
    return (await edgeCache.match(cacheRequest)) || null;
  } catch {
    return null;
  }
}

export function storeEdgeCache(edgeCache, cacheRequest, cacheableResponse, context) {
  if (!edgeCache) return Promise.resolve();
  const putPromise = Promise.resolve()
    .then(() => edgeCache.put(cacheRequest, cacheableResponse))
    .catch(() => {});
  if (typeof context?.waitUntil === 'function') {
    context.waitUntil(putPromise);
    return Promise.resolve();
  }
  return putPromise;
}

export async function respondFromCached(cachedResponse, cors, cacheControlHeader) {
  const body = await cachedResponse.text();
  return new Response(body, {
    status: cachedResponse.status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControlHeader,
      'X-Skyline-Cache': 'HIT',
      ...cors.headers,
    },
  });
}
