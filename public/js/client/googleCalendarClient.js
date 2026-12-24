import { extractFlightsFromCalendarEvents } from '../domain/calendarFlightExtractor.js';

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';

let gisLoadedPromise = null;

function loadGoogleIdentityScript() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google OAuth requires a browser environment.'));
  }
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisLoadedPromise) return gisLoadedPromise;

  gisLoadedPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadedPromise = null;
      reject(new Error('Could not load Google Identity Services (check internet connection).'));
    };
    document.head.appendChild(script);
  });

  return gisLoadedPromise;
}

function requestAccessToken(clientId) {
  return new Promise((resolve, reject) => {
    const tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: CALENDAR_SCOPE,
      callback: (resp) => {
        if (resp?.error) {
          reject(new Error(resp.error_description || resp.error));
          return;
        }
        if (!resp?.access_token) {
          reject(new Error('Google sign-in did not return an access token.'));
          return;
        }
        resolve(resp.access_token);
      },
    });
    tokenClient.requestAccessToken({ prompt: '' });
  });
}

/**
 * Authenticates via Google Identity Services OAuth 2.0 (readonly) and pulls
 * upcoming flight events from the user's primary Google Calendar.
 */
export async function syncFlightsFromGoogleCalendar(clientId) {
  if (!clientId || !clientId.trim()) {
    throw new Error('Add your free Google OAuth Client ID in Settings (⚙) first.');
  }
  await loadGoogleIdentityScript();
  const accessToken = await requestAccessToken(clientId.trim());

  const now = new Date();
  const timeMin = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const timeMax = new Date(now.getTime() + 90 * 24 * 3600 * 1000).toISOString();

  const params = new URLSearchParams({
    timeMin,
    timeMax,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '150',
  });

  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Calendar API error (${res.status}): ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  return extractFlightsFromCalendarEvents(data.items || []);
}
