import { getAirportAtcProfile } from '../data/atcFrequencies.js';

/**
 * Pure domain logic for Option 1 ATC Radio:
 * - Phase-aware VHF channel selection
 * - FAA D-ATIS text parsing
 * - Strict HTTPS validation for user BYO stream URLs
 * - Declarative uibuilder.v1 ViewModel for Layout R2 (Header Pill + Half-Sheet Comms Deck + Mini-Tuner)
 */

const PHASE_CHANNEL_MAP = Object.freeze({
  queue_dep: { channelId: 'twr', label: 'DEP PHASE' },
  queue_arr: { channelId: 'app', label: 'ARR PHASE' },
  approaching: { channelId: 'app', label: 'ARR PHASE' },
  ground: { channelId: 'gnd', label: 'PARKED / GND' },
});

export function recommendChannelForPhase(activityFilter) {
  return PHASE_CHANNEL_MAP[activityFilter] || PHASE_CHANNEL_MAP.queue_dep;
}

export function validateByoStreamUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { valid: true, url: '' };
  if (trimmed.length > 512 || /[\r\n\t\s]/.test(trimmed)) {
    return { valid: false, error: 'Stream URL cannot contain whitespace or exceed 512 characters.' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Enter a valid HTTPS audio stream URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'iOS Safari requires an HTTPS (https://) stream URL.' };
  }
  if (!parsed.hostname) {
    return { valid: false, error: 'Stream URL must include a valid host.' };
  }
  return { valid: true, url: parsed.toString() };
}

export function parseDatisSummary(rawText) {
  const text = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!text) {
    return {
      infoCode: null,
      timeZulu: null,
      wind: null,
      altimeter: null,
      runways: [],
      summary: '',
    };
  }

  const infoMatch = text.match(/\bINFO\s+([A-Z])\b/i);
  const timeMatch = text.match(/\b(\d{4}Z)\b/i);
  const windMatch = text.match(/\b((?:VRB|\d{3})\d{2,3}(?:G\d{2,3})?KT)\b/i);
  const altMatch = text.match(/\bA(\d{2})(\d{2})\b/);

  const runwayTokens = new Set();
  const rwyRegex = /\b(?:RWYS?|RY|RUNWAYS?)\s+([0-3]?\d[LRC]?(?:\s*(?:,|AND|&|\/)\s*[0-3]?\d[LRC]?)*)/gi;
  let m;
  while ((m = rwyRegex.exec(text)) !== null) {
    const chunk = m[1] || '';
    const ids = chunk.match(/\b[0-3]?\d[LRC]?\b/gi) || [];
    for (const id of ids) runwayTokens.add(id.toUpperCase());
  }

  const infoCode = infoMatch ? infoMatch[1].toUpperCase() : null;
  const timeZulu = timeMatch ? timeMatch[1].toUpperCase() : null;
  const wind = windMatch ? windMatch[1].toUpperCase() : null;
  const altimeter = altMatch ? `${altMatch[1]}.${altMatch[2]}` : null;
  const runways = Array.from(runwayTokens).slice(0, 6);

  const parts = [];
  if (wind) parts.push(`WIND ${wind}`);
  if (altimeter) parts.push(`ALT ${altimeter}`);
  if (runways.length) parts.push(`RWY ${runways.join('/')}`);
  const summary = parts.length ? parts.join(' · ') : text.slice(0, 96);

  return {
    infoCode,
    timeZulu,
    wind,
    altimeter,
    runways,
    summary,
  };
}

export function toIosSafariExternalUrl(httpsUrl) {
  const trimmed = String(httpsUrl || '').trim();
  if (!trimmed.startsWith('https://')) return trimmed;
  return `x-safari-${trimmed}`;
}

/**
 * Computes per-digit mechanical drum reel start/end indices (on a 20-cell 0..9,0..9 strip)
 * for spinning between two numeric VHF frequencies (e.g. "120.50" -> "135.10").
 * Returns null if frequencies are identical, missing, or non-numeric.
 */
export function computeFrequencyDrumSteps(prevFreq, nextFreq) {
  const prev = String(prevFreq || '').trim();
  const next = String(nextFreq || '').trim();
  if (!prev || !next || prev === next) return null;
  if (prev.length !== next.length) return null;
  if (!/^\d+(?:\.\d+)?$/.test(prev) || !/^\d+(?:\.\d+)?$/.test(next)) return null;

  const prevVal = Number(prev);
  const nextVal = Number(next);
  if (!Number.isFinite(prevVal) || !Number.isFinite(nextVal) || prevVal === nextVal) return null;

  const direction = nextVal > prevVal ? 'up' : 'down';
  let seenChange = false;
  let changeRank = 0;

  const columns = [];
  for (let i = 0; i < next.length; i += 1) {
    const chNext = next[i];
    const chPrev = prev[i];
    if (chNext === '.') {
      columns.push({ char: '.', isDigit: false, changed: false, startIdx: 0, endIdx: 0, durationMs: 0, delayMs: 0 });
      continue;
    }

    const dPrev = Number(chPrev);
    const dNext = Number(chNext);

    if (!seenChange && dPrev === dNext) {
      columns.push({
        char: chNext,
        isDigit: true,
        changed: false,
        startIdx: dNext,
        endIdx: dNext,
        durationMs: 0,
        delayMs: 0,
      });
      continue;
    }

    seenChange = true;
    let startIdx;
    let endIdx;
    if (direction === 'up') {
      startIdx = dPrev;
      endIdx = dNext > dPrev ? dNext : 10 + dNext;
    } else {
      startIdx = 10 + dPrev;
      endIdx = dNext < dPrev ? 10 + dNext : dNext;
    }

    const durationMs = Math.min(500, 300 + changeRank * 45);
    const delayMs = changeRank * 24;
    changeRank += 1;

    columns.push({
      char: chNext,
      isDigit: true,
      changed: true,
      startIdx,
      endIdx,
      durationMs,
      delayMs,
    });
  }

  return { direction, columns };
}

export function isUsDatisAirport(airport) {
  const icao = String(airport?.icao || '').trim().toUpperCase();
  return /^(?:K[A-Z]{3}|PH[A-Z]{2}|PA[A-Z]{2}|PGUM|TJSJ)$/.test(icao);
}

export function resolveByoStreamForAirport(settings, iata) {
  const code = String(iata || '').trim().toUpperCase();
  if (!code) return null;
  const map = settings?.atcByoStreams;
  if (!map || typeof map !== 'object') return null;
  const rawEntry = map[code];
  const rawUrl = typeof rawEntry === 'string' ? rawEntry : rawEntry?.url;
  const check = validateByoStreamUrl(rawUrl);
  if (!check.valid || !check.url) return null;
  const label =
    typeof rawEntry === 'object' && typeof rawEntry?.label === 'string' && rawEntry.label.trim()
      ? rawEntry.label.trim()
      : new URL(check.url).hostname;
  return {
    url: check.url,
    label,
  };
}

export function buildAtcRadioViewModel(state) {
  const airport = state?.primaryAirport || null;
  const profile = getAirportAtcProfile(airport);
  const phaseRec = recommendChannelForPhase(state?.activityFilter);

  const selectedId =
    state?.atcSelectedChannelId &&
    profile.channels.some((c) => c.id === state.atcSelectedChannelId)
      ? state.atcSelectedChannelId
      : phaseRec.channelId;

  const activeChannel =
    profile.channels.find((c) => c.id === selectedId) || profile.channels[2] || profile.channels[0];

  const atisCacheEntry = profile.icao ? state?.atisByIcao?.[profile.icao] || null : null;
  const atisData = atisCacheEntry?.data || null;
  const atisLoading = Boolean(atisCacheEntry?.loading);
  const usDatisEligible = isUsDatisAirport(airport);
  const atisChannel = profile.channels.find((c) => c.id === 'atis') || null;

  const playback = state?.atcPlayback || {
    status: 'idle',
    error: '',
    airportIata: null,
    channelRole: null,
    frequency: null,
    streamUrl: '',
  };

  const isPlayingCurrentAirport =
    (playback.status === 'playing' || playback.status === 'buffering') &&
    (!playback.airportIata || playback.airportIata === profile.iata);
  const isPlayingAny = playback.status === 'playing' || playback.status === 'buffering';

  const byoStream = resolveByoStreamForAirport(state?.settings, profile.iata);
  const deckOpen = Boolean(state?.atcDeckOpen);
  const isIosStandalone = Boolean(state?.isIosStandalone);
  const liveAtcLaunchUrl =
    profile.liveAtcUrl && isIosStandalone
      ? toIosSafariExternalUrl(profile.liveAtcUrl)
      : profile.liveAtcUrl;

  const atisBadge = atisData?.code
    ? atisData.code
    : atisLoading
      ? '…'
      : usDatisEligible
        ? 'ATIS'
        : 'VHF';

  const headerPillLabelFreq =
    activeChannel.freq && activeChannel.freq !== 'VHF' ? activeChannel.freq : activeChannel.role;
  const ariaChannelLabel =
    headerPillLabelFreq === activeChannel.role
      ? activeChannel.role
      : `${activeChannel.role} ${headerPillLabelFreq}`;

  return {
    schema: 'uibuilder.v1',
    airportIata: profile.iata || '---',
    airportIcao: profile.icao || '',
    airportName: airport?.name || airport?.city || 'Airport',
    deckOpen,
    headerPill: {
      visible: Boolean(airport),
      frequency: headerPillLabelFreq,
      role: activeChannel.role,
      atisBadge,
      isPlaying: isPlayingCurrentAirport,
      isRestricted: !profile.liveAtcSupported,
      ariaLabel: `Open ${profile.iata || 'Airport'} ATC Radio Comms Deck (${ariaChannelLabel})`,
    },
    deck: {
      title: `${profile.iata || 'ATC'} Comms Deck`,
      phaseLabel: `AUTO: ${phaseRec.label}`,
      recommendedChannelId: phaseRec.channelId,
      activeChannel,
      hasCuratedFrequencies: profile.hasCuratedFrequencies,
      channels: profile.channels.map((c) => ({
        ...c,
        active: c.id === activeChannel.id,
        recommended: c.id === phaseRec.channelId,
      })),
      datis: {
        eligible: usDatisEligible,
        loading: atisLoading,
        available: Boolean(atisData),
        code: atisData?.code || null,
        time: atisData?.time || null,
        summary: atisData?.summary || null,
        entries: Array.isArray(atisData?.entries) ? atisData.entries : [],
        vhfFreq: atisChannel?.freq || 'VHF',
        error: atisCacheEntry?.error || null,
      },
      liveAtc: {
        supported: profile.liveAtcSupported,
        url: profile.liveAtcUrl,
        launchUrl: liveAtcLaunchUrl,
        usesExternalSafariScheme: Boolean(profile.liveAtcUrl && isIosStandalone),
        regionNotice: profile.regionNotice,
        ctaLabel: isIosStandalone
          ? `Open in Safari (${profile.icao || profile.iata}) ↗`
          : profile.icao
            ? `LiveATC (${profile.icao}) ↗`
            : 'LiveATC ↗',
        guide: profile.liveAtcSupported
          ? {
              title: isIosStandalone
                ? 'Opens outside Skyline in Safari so audio stays alive:'
                : 'How to start audio on LiveATC (mobile):',
              steps: isIosStandalone
                ? [
                    'Tap Open if iOS asks to switch to Safari (leaving the Home Screen app keeps playback alive).',
                    `Scroll to ${activeChannel.name} (${activeChannel.role}) with green UP status and tap Listen (skip .pls / .m3u).`,
                    'Tap Play in Safari, then switch back to Skyline — audio keeps playing in the background.',
                  ]
                : [
                    `Scroll to ${activeChannel.name} (${activeChannel.role}) with green UP status.`,
                    'Tap Listen (HTML5 web player) — skip .pls / .m3u file links.',
                    'Tap Play, then switch back to Skyline; audio keeps playing in the background.',
                  ],
              fallbackNote: isIosStandalone
                ? 'Using another browser or prompt dismissed? Copy the link or tap Safari’s compass icon (bottom-right) in the in-app sheet.'
                : null,
            }
          : null,
      },
      byo: {
        configured: Boolean(byoStream),
        url: byoStream?.url || '',
        label: byoStream?.label || 'No custom HTTPS stream saved',
      },
      playback: {
        status: playback.status || 'idle',
        isPlaying: isPlayingCurrentAirport,
        isBuffering: playback.status === 'buffering' && isPlayingCurrentAirport,
        error: playback.error || '',
      },
    },
    miniTuner: {
      visible: isPlayingAny && !deckOpen,
      isPlaying: playback.status === 'playing',
      isBuffering: playback.status === 'buffering',
      label: `${playback.airportIata || profile.iata} ${playback.channelRole || activeChannel.role} · ${playback.frequency || headerPillLabelFreq}`,
      statusText: playback.status === 'buffering' ? 'Buffering BYO…' : 'BYO Live',
    },
  };
}
