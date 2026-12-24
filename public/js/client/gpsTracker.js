/**
 * Thin iPhone Geolocation adapter.
 * Works offline in Airplane Mode (iPhone GPS receiver operates without cellular/Wi-Fi).
 */

const METERS_TO_FEET = 3.28084;
const MPS_TO_KNOTS = 1.94384;

export function getCurrentLocationOnce(timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation is not supported in this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracyM: pos.coords.accuracy,
        });
      },
      (err) => {
        reject(new Error(err.message || 'Location permission denied.'));
      },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60000 }
    );
  });
}

export class GpsWatcher {
  constructor() {
    this.watchId = null;
  }

  get active() {
    return this.watchId !== null;
  }

  start(onFix, onError) {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      onError?.(new Error('Geolocation API unavailable.'));
      return false;
    }
    this.stop();
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, altitude, speed, heading, accuracy } = pos.coords;
        onFix({
          lat: latitude,
          lon: longitude,
          altFt: Number.isFinite(altitude) ? Math.round(altitude * METERS_TO_FEET) : null,
          groundSpeedKt:
            Number.isFinite(speed) && speed >= 0 ? Math.round(speed * MPS_TO_KNOTS) : null,
          headingDeg: Number.isFinite(heading) && heading >= 0 ? Math.round(heading) : null,
          accuracyM: Number.isFinite(accuracy) ? Math.round(accuracy) : null,
          updatedAt: new Date(pos.timestamp || Date.now()).toISOString(),
        });
      },
      (err) => {
        onError?.(new Error(err.message || 'GPS fix unavailable (try near a window seat).'));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
    );
    return true;
  }

  stop() {
    if (this.watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
  }
}
