// Google Drive access token, on both platforms.
//  - Website: Google Identity Services token client (popup consent, 1 h tokens, silent renewal).
//  - Android app: native DriveAuth plugin (Google AuthorizationClient), because Google blocks
//    OAuth inside WebViews. The plugin is bound to the app's package name + signing key.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { GOOGLE_WEB_CLIENT_ID, DRIVE_SCOPE } from './config.js';

const DriveAuth = registerPlugin('DriveAuth');
export const isNative = () => Capacitor.isNativePlatform();

let token = null, expires = 0;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = res; s.onerror = () => rej(new Error('could not load Google sign-in'));
    document.head.appendChild(s);
  });
}

async function webToken(interactive) {
  await loadGis();
  return new Promise((res, rej) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_WEB_CLIENT_ID,
      scope: DRIVE_SCOPE,
      callback: r => r.error ? rej(new Error(r.error_description || r.error)) : res(r),
      error_callback: e => rej(new Error(e?.message || e?.type || 'sign-in cancelled')),
    });
    client.requestAccessToken({ prompt: interactive ? 'consent' : '' });
  });
}

export async function getToken({ interactive = false } = {}) {
  if (token && Date.now() < expires - 60_000) return token;
  if (isNative()) {
    const r = await DriveAuth.getToken({ interactive });
    token = r.accessToken; expires = Date.now() + 50 * 60_000;
  } else {
    const r = await webToken(interactive);
    token = r.access_token; expires = Date.now() + (r.expires_in || 3600) * 1000;
  }
  return token;
}

export function signOut() { token = null; expires = 0; }
