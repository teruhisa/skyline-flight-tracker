import { jsonResponse, optionsResponse } from './_shared/cors.js';

export function onRequestOptions() {
  return optionsResponse();
}

export function onRequestGet() {
  return jsonResponse({
    ok: true,
    service: 'skyline-flight-tracker',
    mode: 'free-tier',
    providers: ['adsb.lol', 'adsb.fi', 'adsbdb.com', 'esri-light-gray'],
    timestamp: new Date().toISOString(),
  });
}
