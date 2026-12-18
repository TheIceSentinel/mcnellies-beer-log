// Google sign-in with Google Identity Services. Keeps the latest ID token
// (about an hour long) in localStorage so a reload doesn't force a new sign-in.
import { CONFIG } from './config.js';
import { DataError } from './data/data-layer.js';

const KEY = 'mbl.idToken';
const listeners = new Set();
let gisReady = null;

function decode(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(part))));
  } catch { return null; }
}

let memoryToken=null;
function read() {
  try {
    let token=memoryToken;
    if(!token)token=localStorage.getItem(KEY);
    const claims = token && decode(token);
    return claims ? { token, claims } : null;
  } catch { return null; }
}

export function currentUser() {
  const s = read();
  return s ? { email: s.claims.email, name: s.claims.given_name || s.claims.name, exp: s.claims.exp } : null;
}

export function tokenFresh(marginSec = 120) {
  const s = read();
  return !!s && s.claims.exp * 1000 - Date.now() > marginSec * 1000;
}

export function onAuthChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function save(token) {
  memoryToken=token;
  try { localStorage.setItem(KEY, token); } catch { /* private mode: token lives in memory only */ }
  listeners.forEach(fn => fn(currentUser()));
}

export function signOut() {
  memoryToken=null;
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  if (window.google?.accounts?.id) google.accounts.id.disableAutoSelect();
  listeners.forEach(fn => fn(null));
}

function loadGis() {
  if (gisReady) return gisReady;
  gisReady = new Promise((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { gisReady = null; reject(new Error('Google sign-in could not load')); };
    document.head.appendChild(s);
  }).then(() => {
    google.accounts.id.initialize({
      client_id: CONFIG.googleClientId,
      callback: (resp) => save(resp.credential),
      auto_select: true,
      use_fedcm_for_prompt: true,
      cancel_on_tap_outside: false
    });
  });
  return gisReady;
}

/** Draws Google's sign-in button into el. */
export async function renderSignInButton(el) {
  await loadGis();
  el.innerHTML = '';
  google.accounts.id.renderButton(el, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', width: 280 });
}

/** Asks Google for a new token without a click when it can (One Tap with auto select). */
export async function promptSilently() {
  try { await loadGis(); google.accounts.id.prompt(); } catch { /* offline: try later */ }
}

/** For the data layer: a token that is good for at least two more minutes. */
export async function getIdToken({ fresh = false } = {}) {
  if (!fresh && tokenFresh()) return read().token;
  if(fresh){memoryToken=null;try{localStorage.removeItem(KEY);}catch{} listeners.forEach(fn=>fn(null));}
  promptSilently();
  throw new DataError('unauthenticated', 'Sign in again to sync');
}
