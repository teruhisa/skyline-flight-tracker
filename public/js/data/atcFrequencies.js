/**
 * Curated VHF ATC frequency directory and regional internet-streaming policy metadata
 * for major global commercial hubs (Option 1: ToS-clean outbound LiveATC handoff + BYO streams).
 */

export const RESTRICTED_STREAMING_COUNTRIES = Object.freeze({
  JP: 'Live ATC internet streaming is restricted in Japan.',
  SG: 'Live ATC internet streaming is restricted in Singapore.',
  FR: 'Live ATC internet streaming is restricted in France.',
  GB: 'Live ATC internet streaming is restricted in the United Kingdom.',
  DE: 'Live ATC internet streaming is restricted in Germany.',
  ES: 'Live ATC internet streaming is restricted in Spain.',
  IT: 'Live ATC internet streaming is restricted in Italy.',
  CN: 'Live ATC internet streaming is restricted in China.',
  KR: 'Live ATC internet streaming is restricted in South Korea.',
  AE: 'Live ATC internet streaming is restricted in the UAE.',
});

export const ATC_FREQUENCIES_BY_IATA = Object.freeze({
  // US Hubs (LiveATC + FAA D-ATIS)
  SFO: {
    icao: 'KSFO',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Clearance Delivery', freq: '118.20' },
      { id: 'gnd', role: 'GND', name: 'SFO Ground', freq: '121.80' },
      { id: 'twr', role: 'TWR', name: 'SFO Tower', freq: '120.50' },
      { id: 'app', role: 'APP', name: 'NorCal Approach', freq: '135.10' },
      { id: 'atis', role: 'ATIS', name: 'SFO D-ATIS', freq: '118.85' },
    ],
  },
  JFK: {
    icao: 'KJFK',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Kennedy Delivery', freq: '135.05' },
      { id: 'gnd', role: 'GND', name: 'Kennedy Ground', freq: '121.90' },
      { id: 'twr', role: 'TWR', name: 'Kennedy Tower', freq: '119.10' },
      { id: 'app', role: 'APP', name: 'New York Approach', freq: '125.70' },
      { id: 'atis', role: 'ATIS', name: 'JFK D-ATIS', freq: '128.72' },
    ],
  },
  LAX: {
    icao: 'KLAX',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'LA Clearance', freq: '121.40' },
      { id: 'gnd', role: 'GND', name: 'LA Ground', freq: '121.65' },
      { id: 'twr', role: 'TWR', name: 'LA Tower', freq: '133.90' },
      { id: 'app', role: 'APP', name: 'SoCal Approach', freq: '124.50' },
      { id: 'atis', role: 'ATIS', name: 'LAX D-ATIS', freq: '133.80' },
    ],
  },
  ORD: {
    icao: 'KORD',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: "O'Hare Delivery", freq: '121.60' },
      { id: 'gnd', role: 'GND', name: "O'Hare Ground", freq: '121.90' },
      { id: 'twr', role: 'TWR', name: "O'Hare Tower", freq: '120.75' },
      { id: 'app', role: 'APP', name: 'Chicago Approach', freq: '119.00' },
      { id: 'atis', role: 'ATIS', name: 'ORD D-ATIS', freq: '135.40' },
    ],
  },
  EWR: {
    icao: 'KEWR',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Newark Delivery', freq: '118.85' },
      { id: 'gnd', role: 'GND', name: 'Newark Ground', freq: '121.80' },
      { id: 'twr', role: 'TWR', name: 'Newark Tower', freq: '118.30' },
      { id: 'app', role: 'APP', name: 'New York Approach', freq: '128.55' },
      { id: 'atis', role: 'ATIS', name: 'EWR D-ATIS', freq: '115.70' },
    ],
  },
  SEA: {
    icao: 'KSEA',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Seattle Delivery', freq: '128.00' },
      { id: 'gnd', role: 'GND', name: 'Seattle Ground', freq: '121.70' },
      { id: 'twr', role: 'TWR', name: 'Seattle Tower', freq: '119.90' },
      { id: 'app', role: 'APP', name: 'Seattle Approach', freq: '119.20' },
      { id: 'atis', role: 'ATIS', name: 'SEA D-ATIS', freq: '118.00' },
    ],
  },
  DEN: {
    icao: 'KDEN',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Denver Delivery', freq: '118.75' },
      { id: 'gnd', role: 'GND', name: 'Denver Ground', freq: '121.85' },
      { id: 'twr', role: 'TWR', name: 'Denver Tower', freq: '132.35' },
      { id: 'app', role: 'APP', name: 'Denver Approach', freq: '128.05' },
      { id: 'atis', role: 'ATIS', name: 'DEN D-ATIS', freq: '134.02' },
    ],
  },
  ATL: {
    icao: 'KATL',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Atlanta Delivery', freq: '118.10' },
      { id: 'gnd', role: 'GND', name: 'Atlanta Ground', freq: '121.90' },
      { id: 'twr', role: 'TWR', name: 'Atlanta Tower', freq: '119.10' },
      { id: 'app', role: 'APP', name: 'Atlanta Approach', freq: '127.90' },
      { id: 'atis', role: 'ATIS', name: 'ATL D-ATIS', freq: '119.65' },
    ],
  },
  DFW: {
    icao: 'KDFW',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'DFW Delivery', freq: '128.25' },
      { id: 'gnd', role: 'GND', name: 'DFW Ground', freq: '121.65' },
      { id: 'twr', role: 'TWR', name: 'DFW Tower', freq: '124.15' },
      { id: 'app', role: 'APP', name: 'Regional Approach', freq: '119.05' },
      { id: 'atis', role: 'ATIS', name: 'DFW D-ATIS', freq: '134.92' },
    ],
  },
  BOS: {
    icao: 'KBOS',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Boston Delivery', freq: '121.65' },
      { id: 'gnd', role: 'GND', name: 'Boston Ground', freq: '121.90' },
      { id: 'twr', role: 'TWR', name: 'Boston Tower', freq: '128.80' },
      { id: 'app', role: 'APP', name: 'Boston Approach', freq: '120.60' },
      { id: 'atis', role: 'ATIS', name: 'BOS D-ATIS', freq: '135.00' },
    ],
  },
  MIA: {
    icao: 'KMIA',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Miami Delivery', freq: '135.35' },
      { id: 'gnd', role: 'GND', name: 'Miami Ground', freq: '121.80' },
      { id: 'twr', role: 'TWR', name: 'Miami Tower', freq: '118.30' },
      { id: 'app', role: 'APP', name: 'Miami Approach', freq: '124.85' },
      { id: 'atis', role: 'ATIS', name: 'MIA D-ATIS', freq: '119.15' },
    ],
  },
  LAS: {
    icao: 'KLAS',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Las Vegas Delivery', freq: '118.00' },
      { id: 'gnd', role: 'GND', name: 'Las Vegas Ground', freq: '121.90' },
      { id: 'twr', role: 'TWR', name: 'Las Vegas Tower', freq: '119.90' },
      { id: 'app', role: 'APP', name: 'Las Vegas Approach', freq: '125.90' },
      { id: 'atis', role: 'ATIS', name: 'LAS D-ATIS', freq: '132.40' },
    ],
  },
  PHX: {
    icao: 'KPHX',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Phoenix Delivery', freq: '118.10' },
      { id: 'gnd', role: 'GND', name: 'Phoenix Ground', freq: '119.75' },
      { id: 'twr', role: 'TWR', name: 'Phoenix Tower', freq: '118.70' },
      { id: 'app', role: 'APP', name: 'Phoenix Approach', freq: '119.20' },
      { id: 'atis', role: 'ATIS', name: 'PHX D-ATIS', freq: '127.57' },
    ],
  },

  // Global Audited & Major International Hubs
  AMS: {
    icao: 'EHAM',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Schiphol Delivery', freq: '121.98' },
      { id: 'gnd', role: 'GND', name: 'Schiphol Ground', freq: '121.70' },
      { id: 'twr', role: 'TWR', name: 'Schiphol Tower', freq: '119.22' },
      { id: 'app', role: 'APP', name: 'Schiphol Approach', freq: '121.20' },
      { id: 'atis', role: 'ATIS', name: 'Schiphol ATIS', freq: '132.98' },
    ],
  },
  SYD: {
    icao: 'YSSY',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Sydney Delivery', freq: '133.80' },
      { id: 'gnd', role: 'GND', name: 'Sydney Ground', freq: '121.70' },
      { id: 'twr', role: 'TWR', name: 'Sydney Tower', freq: '120.50' },
      { id: 'app', role: 'APP', name: 'Sydney Approach', freq: '124.40' },
      { id: 'atis', role: 'ATIS', name: 'Sydney ATIS', freq: '126.25' },
    ],
  },
  JNB: {
    icao: 'FAOR',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'OR Tambo Delivery', freq: '121.70' },
      { id: 'gnd', role: 'GND', name: 'OR Tambo Ground', freq: '121.90' },
      { id: 'twr', role: 'TWR', name: 'OR Tambo Tower', freq: '118.10' },
      { id: 'app', role: 'APP', name: 'Johannesburg Approach', freq: '124.50' },
      { id: 'atis', role: 'ATIS', name: 'OR Tambo ATIS', freq: '126.20' },
    ],
  },
  YYZ: {
    icao: 'CYYZ',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Toronto Delivery', freq: '121.30' },
      { id: 'gnd', role: 'GND', name: 'Toronto Ground', freq: '121.90' },
      { id: 'twr', role: 'TWR', name: 'Toronto Tower', freq: '118.70' },
      { id: 'app', role: 'APP', name: 'Toronto Arrival', freq: '132.80' },
      { id: 'atis', role: 'ATIS', name: 'Toronto ATIS', freq: '120.82' },
    ],
  },
  HND: {
    icao: 'RJTT',
    liveAtcSupported: false,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Tokyo Delivery', freq: '121.82' },
      { id: 'gnd', role: 'GND', name: 'Haneda Ground', freq: '121.70' },
      { id: 'twr', role: 'TWR', name: 'Haneda Tower', freq: '118.10' },
      { id: 'app', role: 'APP', name: 'Tokyo Approach', freq: '119.10' },
      { id: 'atis', role: 'ATIS', name: 'Haneda ATIS', freq: '128.80' },
    ],
  },
  NRT: {
    icao: 'RJAA',
    liveAtcSupported: false,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Narita Delivery', freq: '121.90' },
      { id: 'gnd', role: 'GND', name: 'Narita Ground', freq: '121.95' },
      { id: 'twr', role: 'TWR', name: 'Narita Tower', freq: '118.20' },
      { id: 'app', role: 'APP', name: 'Tokyo Approach', freq: '124.40' },
      { id: 'atis', role: 'ATIS', name: 'Narita ATIS', freq: '128.25' },
    ],
  },
  SIN: {
    icao: 'WSSS',
    liveAtcSupported: false,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Changi Delivery', freq: '121.65' },
      { id: 'gnd', role: 'GND', name: 'Changi Ground', freq: '121.72' },
      { id: 'twr', role: 'TWR', name: 'Changi Tower', freq: '118.60' },
      { id: 'app', role: 'APP', name: 'Singapore Approach', freq: '120.30' },
      { id: 'atis', role: 'ATIS', name: 'Changi ATIS', freq: '128.60' },
    ],
  },
  CDG: {
    icao: 'LFPG',
    liveAtcSupported: false,
    channels: [
      { id: 'clr', role: 'CLR', name: 'De Gaulle Delivery', freq: '121.60' },
      { id: 'gnd', role: 'GND', name: 'De Gaulle Ground', freq: '121.80' },
      { id: 'twr', role: 'TWR', name: 'De Gaulle Tower', freq: '119.25' },
      { id: 'app', role: 'APP', name: 'De Gaulle Approach', freq: '125.82' },
      { id: 'atis', role: 'ATIS', name: 'CDG ATIS', freq: '127.12' },
    ],
  },
  LHR: {
    icao: 'EGLL',
    liveAtcSupported: false,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Heathrow Delivery', freq: '121.98' },
      { id: 'gnd', role: 'GND', name: 'Heathrow Ground', freq: '121.90' },
      { id: 'twr', role: 'TWR', name: 'Heathrow Tower', freq: '118.50' },
      { id: 'app', role: 'APP', name: 'Heathrow Director', freq: '119.72' },
      { id: 'atis', role: 'ATIS', name: 'Heathrow ATIS', freq: '128.08' },
    ],
  },
  FRA: {
    icao: 'EDDF',
    liveAtcSupported: false,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Frankfurt Delivery', freq: '121.90' },
      { id: 'gnd', role: 'GND', name: 'Frankfurt Ground', freq: '121.80' },
      { id: 'twr', role: 'TWR', name: 'Frankfurt Tower', freq: '119.90' },
      { id: 'app', role: 'APP', name: 'Langen Radar', freq: '120.80' },
      { id: 'atis', role: 'ATIS', name: 'Frankfurt ATIS', freq: '118.03' },
    ],
  },
  HKG: {
    icao: 'VHHH',
    liveAtcSupported: true,
    channels: [
      { id: 'clr', role: 'CLR', name: 'Hong Kong Delivery', freq: '129.90' },
      { id: 'gnd', role: 'GND', name: 'Hong Kong Ground', freq: '121.60' },
      { id: 'twr', role: 'TWR', name: 'Hong Kong Tower', freq: '118.40' },
      { id: 'app', role: 'APP', name: 'Hong Kong Approach', freq: '119.10' },
      { id: 'atis', role: 'ATIS', name: 'Hong Kong ATIS', freq: '128.20' },
    ],
  },
});

export function getAirportAtcProfile(airport) {
  const iata = String(airport?.iata || '').trim().toUpperCase();
  const icao = String(airport?.icao || '').trim().toUpperCase();
  const country = String(airport?.country || '').trim().toUpperCase();
  const curated = iata ? ATC_FREQUENCIES_BY_IATA[iata] || null : null;

  const countryRestriction = RESTRICTED_STREAMING_COUNTRIES[country] || null;
  const liveAtcSupported = curated
    ? Boolean(curated.liveAtcSupported)
    : !countryRestriction && Boolean(icao);

  const resolvedIcao = curated?.icao || icao || '';
  const liveAtcUrl =
    liveAtcSupported && resolvedIcao
      ? `https://www.liveatc.net/search/?icao=${encodeURIComponent(resolvedIcao)}`
      : null;

  const channels = curated
    ? curated.channels
    : [
        { id: 'clr', role: 'CLR', name: 'Clearance Delivery', freq: 'VHF' },
        { id: 'gnd', role: 'GND', name: 'Ground Control', freq: 'VHF' },
        { id: 'twr', role: 'TWR', name: `${iata || 'Airport'} Tower`, freq: 'VHF' },
        { id: 'app', role: 'APP', name: 'Approach Control', freq: 'VHF' },
        { id: 'atis', role: 'ATIS', name: 'ATIS Broadcast', freq: 'VHF' },
      ];

  return {
    iata,
    icao: resolvedIcao,
    hasCuratedFrequencies: Boolean(curated),
    liveAtcSupported,
    liveAtcUrl,
    regionNotice: liveAtcSupported
      ? null
      : countryRestriction ||
        'Live ATC internet feeds are unavailable for this airport. VHF frequencies and BYO HTTPS streams remain supported.',
    channels,
  };
}
