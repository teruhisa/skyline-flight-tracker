/**
 * Deterministic, fail-closed upstream fetch mock for contract & E2E tests.
 * Parses exact URL origin, pathname, and query params; throws on any unmocked URL
 * so CI tests never leak to the real internet.
 */

export const MOCK_SFO_AIRCRAFT = [
  {
    hex: 'a19470',
    flight: 'UAL1947 ',
    lat: 37.638,
    lon: -122.361,
    alt_baro: 1450,
    baro_rate: 2250,
    gs: 185,
    track: 15,
    t: 'B739',
    category: 'A3',
  },
  {
    hex: 'a45051',
    flight: 'DAL1421 ',
    lat: 37.6095,
    lon: -122.377,
    alt_baro: 'ground',
    baro_rate: 0,
    gs: 8,
    track: 14,
    t: 'B738',
    category: 'A3',
  },
  {
    hex: 'a55080',
    flight: 'SKW5508 ',
    lat: 37.615,
    lon: -122.384,
    alt_baro: 'ground',
    baro_rate: 0,
    gs: 14,
    track: 150,
    t: 'E75L',
    category: 'A3',
  },
  {
    hex: 'a00001',
    flight: 'JAL1    ',
    lat: 37.595,
    lon: -122.305,
    alt_baro: 1300,
    baro_rate: -750,
    gs: 148,
    track: 284,
    t: 'B77W',
    category: 'A5',
  },
  {
    hex: 'a2b10d',
    flight: 'UAL2818 ',
    lat: 37.616,
    lon: -122.386,
    alt_baro: 'ground',
    baro_rate: 0,
    gs: 0,
    track: 90,
    t: 'B38M',
    category: 'A3',
  },
  {
    hex: 'a172sp',
    flight: 'N172SP  ',
    r: 'N172SP',
    lat: 37.648,
    lon: -122.415,
    alt_baro: 1900,
    baro_rate: 650,
    gs: 112,
    track: 280,
    t: 'C172',
    category: 'A1',
  },
];

export const MOCK_HND_AIRCRAFT = [
  {
    hex: '84c001',
    flight: 'ANA851  ',
    lat: 35.565,
    lon: 139.795,
    alt_baro: 1600,
    baro_rate: 2100,
    gs: 190,
    track: 45,
    t: 'B789',
    category: 'A5',
  },
  {
    hex: '84c002',
    flight: 'JAL2    ',
    lat: 35.552,
    lon: 139.776,
    alt_baro: 'ground',
    baro_rate: 0,
    gs: 11,
    track: 340,
    t: 'B77W',
    category: 'A5',
  },
];

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function createMockFetch(options = {}) {
  const { customHandler = null, failClosed = true, calls = [] } = options;

  return async function mockFetch(url, init = {}) {
    if (init?.signal?.aborted) {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    }

    const u = String(url);
    const parsed = new URL(u);
    const { origin, pathname, searchParams } = parsed;
    calls.push({ url: u, method: init?.method || 'GET', headers: init?.headers || {} });

    if (customHandler) {
      const custom = await customHandler(u, init, parsed);
      if (custom) return custom;
    }

    // 1. adsb.lol primary endpoints (adsbClient formats lat/lon with toFixed(4))
    if (origin === 'https://api.adsb.lol') {
      if (pathname.startsWith('/v2/lat/37.6213/lon/-122.3790/dist/')) {
        return jsonRes({ ac: MOCK_SFO_AIRCRAFT });
      }
      if (pathname.startsWith('/v2/lat/35.5494/lon/139.7798/dist/')) {
        return jsonRes({ ac: MOCK_HND_AIRCRAFT });
      }
      if (pathname.startsWith('/v2/lat/33.9416/lon/-118.4085/dist/')) {
        return new Response('Upstream 503', { status: 503 });
      }
      if (pathname.startsWith('/v2/lat/39.8561/lon/-104.6737/dist/')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (pathname.startsWith('/v2/callsign/')) {
        const requested = decodeURIComponent(pathname.slice('/v2/callsign/'.length))
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean);
        if (requested.includes('UAL1947')) {
          return jsonRes({
            ac: [
              {
                hex: 'a19470',
                flight: 'UAL1947 ',
                lat: 39.2,
                lon: -110.4,
                alt_baro: 35000,
                baro_rate: 1200,
                gs: 485,
                track: 82,
                t: 'B739',
              },
            ],
          });
        }
        if (requested.includes('DAL1421')) {
          return jsonRes({
            ac: [
              {
                hex: 'a45051',
                flight: 'DAL1421 ',
                lat: 37.388,
                lon: -122.365,
                alt_baro: 13400,
                baro_rate: 2750,
                gs: 368,
                track: 148,
                t: 'B738',
              },
            ],
          });
        }
        if (requested.includes('JAL1') || requested.includes('JAL001')) {
          return jsonRes({
            ac: [
              {
                hex: 'a00001',
                flight: 'JAL1    ',
                lat: 43.2,
                lon: -165.4,
                alt_baro: 36000,
                baro_rate: 0,
                gs: 492,
                track: 298,
                t: 'B77W',
              },
            ],
          });
        }
        return jsonRes({ ac: [] });
      }
    }

    // 2. adsb.fi failover endpoints
    if (origin === 'https://opendata.adsb.fi') {
      if (pathname.startsWith('/api/v2/lat/33.9416/lon/-118.4085/dist/')) {
        return jsonRes({
          aircraft: [
            {
              hex: 'b1',
              flight: 'UAL420  ',
              lat: 33.95,
              lon: -118.46,
              alt_baro: 1800,
              baro_rate: 2400,
              gs: 185,
              track: 250,
              t: 'B738',
            },
          ],
        });
      }
      if (
        pathname.startsWith('/api/v2/lat/39.8561/lon/-104.6737/dist/') ||
        pathname.startsWith('/api/v3/lat/39.8561/lon/-104.6737/dist/')
      ) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (pathname.startsWith('/api/v2/callsign/')) {
        return jsonRes({ aircraft: [] });
      }
    }

    // 2b. OpenSky Network 3rd keyless fallback (DEN fails all 3 to verify graceful outage)
    if (origin === 'https://opensky-network.org' && pathname === '/api/states/all') {
      const lamin = Number(searchParams.get('lamin'));
      if (Number.isFinite(lamin) && Math.abs(lamin - 39.4) < 0.8) {
        return new Response('OpenSky Unavailable', { status: 503 });
      }
      return jsonRes({ states: [] });
    }

    // 3. adsbdb.com static routes
    if (origin === 'https://api.adsbdb.com') {
      if (pathname === '/v0/callsign/UAL1947') {
        return jsonRes({
          response: {
            flightroute: {
              callsign: 'UAL1947',
              airline: { name: 'United Airlines' },
              origin: {
                iata_code: 'SFO',
                icao_code: 'KSFO',
                name: 'San Francisco Intl',
                municipality: 'San Francisco',
                country_iso_name: 'US',
                latitude: 37.6213,
                longitude: -122.379,
              },
              destination: {
                iata_code: 'EWR',
                icao_code: 'KEWR',
                name: 'Newark Liberty Intl',
                municipality: 'Newark',
                country_iso_name: 'US',
                latitude: 40.6895,
                longitude: -74.1745,
              },
            },
          },
        });
      }
      if (pathname === '/v0/callsign/JAL1') {
        return jsonRes({
          response: {
            flightroute: {
              callsign: 'JAL1',
              airline: { name: 'Japan Airlines' },
              origin: {
                iata_code: 'SFO',
                icao_code: 'KSFO',
                name: 'San Francisco Intl',
                municipality: 'San Francisco',
                country_iso_name: 'US',
                latitude: 37.6213,
                longitude: -122.379,
              },
              destination: {
                iata_code: 'HND',
                icao_code: 'RJTT',
                name: 'Tokyo Haneda Intl',
                municipality: 'Tokyo',
                country_iso_name: 'JP',
                latitude: 35.5494,
                longitude: 139.7798,
              },
            },
          },
        });
      }
      if (pathname === '/v0/callsign/DAL1421') {
        return jsonRes({
          response: {
            flightroute: {
              callsign: 'DAL1421',
              airline: { name: 'Delta Air Lines' },
              origin: {
                iata_code: 'PHL',
                icao_code: 'KPHL',
                name: 'Philadelphia Intl',
                municipality: 'Philadelphia',
                country_iso_name: 'US',
                latitude: 39.8719,
                longitude: -75.2411,
              },
              destination: {
                iata_code: 'ATL',
                icao_code: 'KATL',
                name: 'Atlanta Intl',
                municipality: 'Atlanta',
                country_iso_name: 'US',
                latitude: 33.6367,
                longitude: -84.4281,
              },
            },
          },
        });
      }
      if (pathname.startsWith('/v0/callsign/')) {
        return jsonRes({ response: 'unknown callsign' }, 404);
      }
    }

    // 4. Optional AirLabs schedule & live bbox flights mock (strict per-flight matching)
    if (origin === 'https://airlabs.co' && pathname === '/api/v9/flights') {
      if (searchParams.get('api_key') !== 'TEST_KEY') {
        return jsonRes({ error: { message: 'invalid api_key' } }, 401);
      }
      return jsonRes({
        response: [
          {
            hex: 'a19470',
            flight_icao: 'UAL1947',
            flight_iata: 'UA1947',
            aircraft_icao: 'B739',
            dep_iata: 'SFO',
            arr_iata: 'EWR',
            lat: 37.638,
            lng: -122.361,
            alt: 442, // ~1450 ft
            speed: 343, // ~185 kt
            dir: 15,
            v_speed: 11.4, // ~2244 fpm
            status: 'en-route',
          },
        ],
      });
    }
    if (origin === 'https://airlabs.co' && pathname === '/api/v9/flight') {
      if (searchParams.get('api_key') !== 'TEST_KEY') {
        return jsonRes({ error: { message: 'invalid api_key' } }, 401);
      }
      const fIata = searchParams.get('flight_iata');
      const fIcao = searchParams.get('flight_icao');
      if (fIata === 'JL1') {
        return jsonRes({ response: { error: 'not found' } });
      }
      if (fIcao === 'JAL1') {
        return jsonRes({
          response: {
            status: 'en-route',
            dep_iata: 'SFO',
            arr_iata: 'HND',
            dep_terminal: 'I',
            dep_gate: 'A4',
            arr_terminal: '3',
            arr_gate: '112',
            dep_time_utc: '2026-12-24T20:40:00Z',
            arr_time_utc: '2026-12-25T08:15:00Z',
          },
        });
      }
      if (fIata === 'UA1947' || fIcao === 'UAL1947') {
        return jsonRes({
          response: {
            status: 'scheduled',
            dep_iata: 'SFO',
            arr_iata: 'EWR',
            dep_terminal: '3',
            dep_gate: 'F12',
            dep_delayed: 15,
            dep_time_utc: '2026-12-24T16:00:00Z',
            arr_time_utc: '2026-12-24T21:15:00Z',
          },
        });
      }
      return jsonRes({ response: { error: 'not found' } });
    }

    // 5. Optional AviationStack schedule mock
    if (origin === 'https://api.aviationstack.com' && pathname === '/v1/flights') {
      if (searchParams.get('access_key') === 'AV_KEY' && searchParams.get('flight_iata') === 'UA1947') {
        return jsonRes({
          data: [
            {
              flight_status: 'active',
              departure: {
                iata: 'SFO',
                terminal: '3',
                gate: 'F19',
                delay: 5,
                scheduled: '2026-12-24T16:00:00Z',
              },
              arrival: {
                iata: 'EWR',
                terminal: 'C',
                gate: 'C102',
                scheduled: '2026-12-24T21:30:00Z',
              },
            },
          ],
        });
      }
      return jsonRes({ data: [] });
    }

    // 6. Google Calendar .ics mocks
    if (origin === 'https://calendar.google.com') {
      if (pathname === '/calendar/ical/test/basic.ics') {
        return new Response(
          [
            'BEGIN:VCALENDAR',
            'BEGIN:VEVENT',
            'UID:g1',
            'SUMMARY:Flight to Newark (UA1947)',
            'DESCRIPTION:SFO -> EWR\\nConfirmation: ZZZ999',
            'DTSTART:20261224T160000Z',
            'DTEND:20261224T213000Z',
            'END:VEVENT',
            'END:VCALENDAR',
          ].join('\r\n'),
          { status: 200, headers: { 'Content-Type': 'text/calendar' } }
        );
      }
      if (pathname === '/calendar/ical/redirect/basic.ics') {
        return new Response('', {
          status: 302,
          headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
        });
      }
      if (pathname === '/calendar/ical/huge/basic.ics') {
        const big = 'BEGIN:VCALENDAR\r\n' + 'X'.repeat(2_200_000) + '\r\nEND:VCALENDAR';
        return new Response(big, { status: 200, headers: { 'Content-Type': 'text/calendar' } });
      }
      if (pathname === '/calendar/ical/error/basic.ics') {
        return new Response('Upstream error', { status: 500 });
      }
    }

    // 7. Open-Meteo destination weather mock (keyless, PoP-cached)
    if (origin === 'https://api.open-meteo.com' && pathname === '/v1/forecast') {
      const lat = Number(searchParams.get('latitude'));
      // HND (~35.55N) -> crisp clear evening 11C VFR; EWR (~40.69N) -> gusty rain 4C IFR
      const isHnd = Number.isFinite(lat) && Math.abs(lat - 35.5494) < 1;
      if (isHnd) {
        return jsonRes({
          timezone: 'Asia/Tokyo',
          utc_offset_seconds: 32400,
          current: {
            time: '2026-12-25T17:00',
            temperature_2m: 11.2,
            apparent_temperature: 9.1,
            weather_code: 0,
            wind_speed_10m: 14,
            wind_gusts_10m: 18,
            wind_direction_10m: 340,
          },
          hourly: {
            time: ['2026-12-25T16:00', '2026-12-25T17:00', '2026-12-25T18:00'],
            temperature_2m: [13, 11, 9],
            apparent_temperature: [11, 9, 7],
            precipitation_probability: [5, 10, 10],
            weather_code: [0, 0, 1],
            wind_speed_10m: [12, 14, 11],
            wind_gusts_10m: [15, 18, 14],
            wind_direction_10m: [330, 340, 350],
            visibility: [15000, 14000, 12000],
          },
          daily: { sunset: ['2026-12-25T16:36'] },
        });
      }
      return jsonRes({
        timezone: 'America/New_York',
        utc_offset_seconds: -18000,
        current: {
          time: '2026-12-24T16:00',
          temperature_2m: 4.1,
          apparent_temperature: -0.8,
          weather_code: 63,
          wind_speed_10m: 22,
          wind_gusts_10m: 31,
          wind_direction_10m: 50,
        },
        hourly: {
          time: ['2026-12-24T15:00', '2026-12-24T16:00', '2026-12-24T17:00'],
          temperature_2m: [5, 4, 4],
          apparent_temperature: [1, -1, -1],
          precipitation_probability: [70, 85, 80],
          weather_code: [61, 63, 61],
          wind_speed_10m: [18, 22, 20],
          wind_gusts_10m: [25, 31, 26],
          wind_direction_10m: [45, 50, 55],
          visibility: [4000, 3200, 4800],
        },
        daily: { sunset: ['2026-12-24T16:33'] },
      });
    }

    if (parsed.origin === 'https://atis.info' && parsed.pathname === '/api/ksfo') {
      return jsonRes([
        {
          airport: 'KSFO',
          type: 'combined',
          code: 'A',
          time: '2156',
          datis:
            'SFO ATIS INFO A 2156Z. 29011KT 10SM FEW025 14/09 A3004. ILS RY 28L AND 28R APCH IN USE. DEPG RWYS 01L, 01R.',
        },
      ]);
    }

    if (failClosed) {
      throw new Error(`Fail-closed mockFetch blocked unmocked URL: ${u}`);
    }
    return jsonRes({ error: `Unmocked URL: ${u}` }, 404);
  };
}
