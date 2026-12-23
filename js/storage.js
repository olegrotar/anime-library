import { emptyLibrary, normalizeLibrary } from './library.js';

const KEY = 'anime-library';

export function loadLibrary() {
  const raw = localStorage.getItem(KEY);
  return raw ? normalizeLibrary(JSON.parse(raw)) : emptyLibrary();
}

export function saveLibrary(lib) {
  localStorage.setItem(KEY, JSON.stringify(lib));
}

export const onOtherTabChange = (fn) =>
  addEventListener('storage', (e) => { if (e.key === KEY) fn(); });

// Ключ TMDB лежит отдельно от списка, поэтому не попадает в его копию.
const TMDB_KEY = `${KEY}:tmdb-key`;

export function loadKey() {
  try { return localStorage.getItem(TMDB_KEY) ?? ''; } catch { return ''; }
}

// at: когда ключ меняли; по нему синхронизация решает, чей новее.
export const loadKeyRecord = () => ({ key: loadKey(), at: Number(loadPref('tmdb-key-at', 0)) || 0 });

export function saveKeyRecord({ key, at }) {
  if (key) localStorage.setItem(TMDB_KEY, key);
  else localStorage.removeItem(TMDB_KEY);
  localStorage.setItem(`${KEY}:tmdb-key-at`, at);
}

export const isSynced = () => Boolean(loadJson('sync'));

// Время всегда позже прежнего, даже если часы отстают.
export const saveKey = (value) => saveKeyRecord({ key: value, at: Math.max(Date.now(), loadKeyRecord().at + 1) });

// При синхронизации ключ удаляется везде. Без неё только здесь, и при подключении вернётся с Диска.
export const removeKey = () => (isSynced() ? saveKey('') : saveKeyRecord({ key: '', at: 0 }));

export function loadPref(name, fallback) {
  try { return localStorage.getItem(`${KEY}:${name}`) ?? fallback; } catch { return fallback; }
}

export function savePref(name, value) {
  try { localStorage.setItem(`${KEY}:${name}`, value); } catch { /* не критично */ }
}

export function loadJson(name) {
  try { return JSON.parse(localStorage.getItem(`${KEY}:${name}`)); } catch { return null; }
}

export function saveJson(name, value) {
  if (value === null) localStorage.removeItem(`${KEY}:${name}`);
  else localStorage.setItem(`${KEY}:${name}`, JSON.stringify(value));
}
