import { post } from './api';

export type AnimationKind = 'start' | 'done' | 'pack' | 'homework' | 'submit';
const seen = new Set<string>();
function eventId() {
  try { return crypto.randomUUID(); } catch { return `${Date.now()}-${Math.random().toString(16).slice(2)}`; }
}

/** Broadcast an account-wide event after the underlying action has been saved. */
export function publishAnimation(title: string, kind: Exclude<AnimationKind, 'pack'>) {
  const event_key = eventId();
  // Play immediately on this device, then mark it seen so the polling stream
  // cannot replay the same event a second time on this phone.
  window.dispatchEvent(new CustomEvent('infotype:scan-burst', { detail: { title, kind, event_key } }));
  seen.add(event_key);
  void post('/api/animations', { event_key, title, kind }).catch(() => undefined);
}

/** Local-only animation; packing a bag must never trigger another device. */
export function localAnimation(title: string, kind: AnimationKind = 'start') {
  window.dispatchEvent(new CustomEvent('infotype:scan-burst', { detail: { title, kind } }));
}

export function wasAnimationSeen(key: string) {
  if (seen.has(key)) return true;
  seen.add(key);
  if (seen.size > 500) seen.clear();
  return false;
}
