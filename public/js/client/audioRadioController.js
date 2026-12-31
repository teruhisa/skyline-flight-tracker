import { validateByoStreamUrl } from '../domain/atcRadio.js';

/**
 * Thin HTML5 <audio> + navigator.mediaSession controller
 * for user-configured BYO HTTPS ATC streams on iOS Safari & desktop browsers.
 */
export class AudioRadioController {
  constructor(options = {}) {
    this.AudioCtor = options.AudioCtor || (typeof Audio !== 'undefined' ? Audio : null);
    this.MediaMetadataCtor =
      options.MediaMetadataCtor ||
      (typeof MediaMetadata !== 'undefined' ? MediaMetadata : null);
    this.mediaSession =
      options.mediaSession !== undefined
        ? options.mediaSession
        : typeof navigator !== 'undefined'
          ? navigator.mediaSession || null
          : null;
    this.onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : () => {};

    this.audio = null;
    this.state = {
      status: 'idle', // 'idle' | 'buffering' | 'playing' | 'error'
      error: '',
      streamUrl: '',
      airportIata: null,
      airportIcao: null,
      channelRole: null,
      channelName: null,
      frequency: null,
    };
  }

  _emitState(patch) {
    this.state = { ...this.state, ...patch };
    this.onStateChange({ ...this.state });
  }

  _ensureAudioElement() {
    if (this.audio || !this.AudioCtor) return this.audio;
    const el = new this.AudioCtor();
    el.preload = 'none';
    el.playsInline = true;
    el.crossOrigin = 'anonymous';

    el.addEventListener?.('playing', () => {
      this._emitState({ status: 'playing', error: '' });
      this._updateMediaSessionPlaybackState('playing');
    });
    el.addEventListener?.('waiting', () => {
      if (this.state.streamUrl && this.state.status !== 'idle') {
        this._emitState({ status: 'buffering', error: '' });
      }
    });
    el.addEventListener?.('stalled', () => {
      if (this.state.streamUrl && this.state.status !== 'idle') {
        this._emitState({ status: 'buffering', error: '' });
      }
    });
    el.addEventListener?.('pause', () => {
      if (this.state.status === 'playing' || this.state.status === 'buffering') {
        this._emitState({ status: 'idle', error: '' });
        this._updateMediaSessionPlaybackState('paused');
      }
    });
    el.addEventListener?.('ended', () => {
      this._emitState({ status: 'idle', error: '' });
      this._updateMediaSessionPlaybackState('none');
    });
    el.addEventListener?.('error', () => {
      this._emitState({
        status: 'error',
        error: 'Could not connect to HTTPS audio stream. Check the URL or stream status.',
      });
      this._updateMediaSessionPlaybackState('none');
    });

    this.audio = el;
    return el;
  }

  _updateMediaSessionMetadata(meta) {
    if (!this.mediaSession) return;
    try {
      const title = `${meta.airportIata || 'ATC'} ${meta.channelName || meta.channelRole || 'Radio'}${meta.frequency && meta.frequency !== 'VHF' ? ` · ${meta.frequency} MHz` : ''}`;
      if (this.MediaMetadataCtor) {
        this.mediaSession.metadata = new this.MediaMetadataCtor({
          title,
          artist: 'Skyline ATC Radio',
          album: meta.airportIcao || meta.airportIata || 'Live ATC',
        });
      }
      this.mediaSession.setActionHandler?.('play', () => {
        if (this.state.streamUrl) {
          this.play(this.state.streamUrl, this.state);
        }
      });
      this.mediaSession.setActionHandler?.('pause', () => this.stop());
      this.mediaSession.setActionHandler?.('stop', () => this.stop());
    } catch {
      // MediaSession unavailable or partially supported
    }
  }

  _updateMediaSessionPlaybackState(playbackState) {
    if (!this.mediaSession) return;
    try {
      this.mediaSession.playbackState = playbackState;
    } catch {
      // Ignore read-only MediaSession implementations
    }
  }

  async play(rawUrl, meta = {}) {
    const check = validateByoStreamUrl(rawUrl);
    if (!check.valid || !check.url) {
      this._emitState({
        status: 'error',
        error: check.error || 'Add an HTTPS stream URL in Settings first.',
      });
      return false;
    }

    const el = this._ensureAudioElement();
    if (!el) {
      this._emitState({ status: 'error', error: 'HTML5 audio playback is unsupported in this browser.' });
      return false;
    }

    const nextMeta = {
      streamUrl: check.url,
      airportIata: meta.airportIata || this.state.airportIata || null,
      airportIcao: meta.airportIcao || this.state.airportIcao || null,
      channelRole: meta.channelRole || this.state.channelRole || 'ATC',
      channelName: meta.channelName || this.state.channelName || 'ATC Radio',
      frequency: meta.frequency || this.state.frequency || 'VHF',
    };

    this._emitState({ ...nextMeta, status: 'buffering', error: '' });
    this._updateMediaSessionMetadata(nextMeta);
    try {
      if (typeof navigator !== 'undefined' && navigator.audioSession) {
        navigator.audioSession.type = 'playback';
      }
    } catch {
      // Ignore unsupported audioSession implementations
    }

    try {
      if (el.src !== check.url) {
        el.src = check.url;
      }
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        await playPromise;
      }
      if (this.state.status === 'buffering') {
        this._emitState({ status: 'playing', error: '' });
        this._updateMediaSessionPlaybackState('playing');
      }
      return true;
    } catch (err) {
      this._emitState({
        status: 'error',
        error: err?.name === 'NotAllowedError'
          ? 'Tap Play again to allow audio playback in Safari.'
          : 'Stream failed to start. Verify the HTTPS stream URL is reachable.',
      });
      this._updateMediaSessionPlaybackState('none');
      return false;
    }
  }

  stop() {
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.removeAttribute?.('src');
        this.audio.src = '';
        this.audio.load?.();
      } catch {
        // Ignore teardown errors
      }
    }
    this._emitState({ status: 'idle', error: '' });
    this._updateMediaSessionPlaybackState('none');
  }
}
