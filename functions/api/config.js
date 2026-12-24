import { jsonResponse, optionsResponse } from './_shared/cors.js';

export function onRequestOptions() {
  return optionsResponse();
}

/**
 * Exposes public non-secret runtime config from Cloudflare Pages / server env vars
 * so users never need to manually enter a Google Client ID or API keys on their phone.
 */
export function onRequestGet(context) {
  const env = context.env || {};
  return jsonResponse({
    ok: true,
    keylessMode: true,
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    hasServerScheduleKeys: Boolean(env.AIRLABS_KEY || env.AVIATIONSTACK_KEY),
  });
}
