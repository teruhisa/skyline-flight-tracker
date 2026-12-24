import { AIRPORTS } from '../data/airports.js';
import { haversineKm } from './geoMath.js';

/**
 * Single-responsibility airport locator and search service.
 */
export function findNearestAirports(lat, lon, limit = 5, airportsList = AIRPORTS) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || Number.isNaN(lat) || Number.isNaN(lon)) {
    return [];
  }
  return airportsList
    .map((airport) => ({
      ...airport,
      distanceKm: Math.round(haversineKm(lat, lon, airport.lat, airport.lon) * 10) / 10,
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, Math.max(1, limit));
}

export function findPrimaryAirport(lat, lon, airportsList = AIRPORTS) {
  const nearest = findNearestAirports(lat, lon, 1, airportsList);
  return nearest[0] ?? null;
}

export function findAirportByCode(code, airportsList = AIRPORTS) {
  if (!code || typeof code !== 'string') return null;
  const normalized = code.trim().toUpperCase();
  return (
    airportsList.find((a) => a.iata === normalized || a.icao === normalized) ?? null
  );
}

export function searchAirports(query, limit = 8, airportsList = AIRPORTS) {
  const q = (query ?? '').trim().toLowerCase();
  if (!q) return airportsList.slice(0, limit);

  const scored = [];
  for (const airport of airportsList) {
    const iata = airport.iata.toLowerCase();
    const icao = airport.icao.toLowerCase();
    const city = airport.city.toLowerCase();
    const name = airport.name.toLowerCase();
    let score = 0;
    if (iata === q || icao === q) score = 100;
    else if (iata.startsWith(q) || icao.startsWith(q)) score = 80;
    else if (city.startsWith(q)) score = 60;
    else if (city.includes(q) || name.includes(q)) score = 40;

    if (score > 0) scored.push({ airport, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.airport.iata.localeCompare(b.airport.iata))
    .slice(0, limit)
    .map((item) => item.airport);
}
