import {
  jsonResponse,
  methodNotAllowedResponse,
  optionsResponse,
  rejectIfDisallowedOrigin,
} from './_shared/cors.js';

export function onRequestOptions(context) {
  return optionsResponse(context?.request, context?.env, { methods: 'GET, OPTIONS' });
}

export function onRequestGet(context) {
  const { cors, rejected } = rejectIfDisallowedOrigin(context.request, context.env, {
    methods: 'GET, OPTIONS',
  });
  if (rejected) return rejected;

  return jsonResponse(
    {
      ok: true,
      service: 'skyline-flight-tracker',
      timestamp: new Date().toISOString(),
    },
    200,
    { 'Cache-Control': 'no-store' },
    cors
  );
}

export function onRequest(context) {
  return methodNotAllowedResponse(context?.request, context?.env, 'GET, OPTIONS');
}
