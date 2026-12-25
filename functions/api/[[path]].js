import { jsonResponse, rejectIfDisallowedOrigin } from './_shared/cors.js';

/**
 * Catch-all handler for unknown /api/* paths so Cloudflare Pages returns 404 JSON
 * instead of falling back to SPA public/index.html with HTTP 200.
 */
export function onRequest(context) {
  const { cors, rejected } = rejectIfDisallowedOrigin(context.request, context.env, {
    methods: 'GET, POST, OPTIONS',
  });
  if (rejected) return rejected;
  return jsonResponse({ error: 'API endpoint not found.' }, 404, { 'Cache-Control': 'no-store' }, cors);
}
