import { useSyncExternalStore } from 'react';

/** Menu entries turned off in settings. Kept on this device; 오늘 and 설정 can never be hidden. */
const KEY = 'nav.hidden';
const EVENT = 'nav-hidden-change';
let cache: string[] | null = null;
function read(): string[] {
  if (cache) return cache;
  try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); cache = Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { cache = []; }
  return cache!;
}
export function setHiddenNav(list: string[]) {
  cache = list.filter((p) => p !== '/');
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* private mode */ }
  window.dispatchEvent(new Event(EVENT));
}
export function useHiddenNav() {
  return useSyncExternalStore((cb) => { window.addEventListener(EVENT, cb); return () => window.removeEventListener(EVENT, cb); }, read, read);
}
