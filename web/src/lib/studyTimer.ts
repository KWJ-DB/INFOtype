import { useSyncExternalStore } from 'react';

/** The study stopwatch that keeps running while I move around the site (and across reloads). */
export type StudyTimer = { start: number; subject: string; taskId: string | null; title: string; pausedAt?: number | null; pausedMs?: number };
export const getStudyTimer = () => cache;
/** Time actually studied (pauses taken out). */
export const activeMs = (t: StudyTimer, now = Date.now()) => (t.pausedAt ?? now) - t.start - (t.pausedMs ?? 0);
/** Pause or resume the stopwatch. */
export function pauseStudyTimer(paused: boolean) {
  const t = cache;
  if (!t || Boolean(t.pausedAt) === paused) return;
  setStudyTimer(paused ? { ...t, pausedAt: Date.now() } : { ...t, pausedAt: null, pausedMs: (t.pausedMs ?? 0) + (Date.now() - (t.pausedAt ?? Date.now())) });
}

const KEY = 'study.timer';
const EVENT = 'study-timer';

function read(): StudyTimer | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v && typeof v.start === 'number' ? v : null;
  } catch {
    return null;
  }
}

let cache = read();
let raw = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
const refresh = () => {
  let now: string | null = null;
  try { now = localStorage.getItem(KEY); } catch { /* storage off */ }
  if (now !== raw) { raw = now; cache = read(); }
};

function subscribe(cb: () => void) {
  const on = () => { refresh(); cb(); };
  window.addEventListener('storage', on);
  window.addEventListener(EVENT, on);
  return () => { window.removeEventListener('storage', on); window.removeEventListener(EVENT, on); };
}

export function setStudyTimer(t: StudyTimer | null) {
  try {
    if (t) localStorage.setItem(KEY, JSON.stringify(t));
    else localStorage.removeItem(KEY);
  } catch { /* storage off: the timer lives only in this tab */ }
  raw = t ? JSON.stringify(t) : null;
  cache = t;
  window.dispatchEvent(new Event(EVENT));
}

export const useStudyTimer = () => useSyncExternalStore(subscribe, () => cache, () => null);

export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
