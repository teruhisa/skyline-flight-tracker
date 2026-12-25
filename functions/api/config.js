import {
  jsonResponse,
  methodNotAllowedResponse,
  optionsResponse,
  rejectIfDisallowedOrigin,
} from './_shared/cors.js';

export function onRequestOptions(context) {
  return optionsResponse(context?.request, context?.env, { methods: 'GET, OPTIONS' });
}

/**
 * Exposes safe, non-secret public runtime configuration injected via Cloudflare Pages env vars.
 * Secret schedule API keys are NEVER exposed to the browser—only a boolean availability flag.
 */
export function onRequestGet(context) {
  const { cors, rejected } = rejectIfDisallowedOrigin(context.request, context.env, {
    methods: 'GET, OPTIONS',
  });
  if (rejected) return rejected;

  const googleClientId = (context.env?.GOOGLE_CLIENT_ID || '').trim();
  const hasServerScheduleKeys = Boolean(
    (context.env?.AIRLABS_KEY || '').trim() || (context.env?.AVIATIONSTACK_KEY || '').trim()
  );

  return jsonResponse(
    {
      ok: true,
      keylessMode: true,
      googleClientId,
      hasServerScheduleKeys,
    },
    200,
    { 'Cache-Control': 'public, max-age=3600' },
    cors
  );
}

export function onRequest(context) {
  return methodNotAllowedResponse(context?.request, context?.env, 'GET, OPTIONS');
}
