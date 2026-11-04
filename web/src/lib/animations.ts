import { post } from './api';

export type AnimationKind = 'start' | 'done' | 'pack' | 'homework' | 'submit';
const seen = new Set<string>();
function eventId() {
  try { return crypto.randomUUID(); } catch { return `${Date.now()}-${Math.random().toString(16).slice(2)}`; }
}

/** Broadcast an account-wide event after the underlying action has been saved. */
export function publishAnimation(
  title: string,
  kind: Exclude<AnimationKind, 'pack'>,
  send?: (event: { event_key: string; title: string; kind: Exclude<AnimationKind, 'pack'> }) => Promise<unknown>,
) {
  const event_key = eventId();
  // The event listener marks this key as seen synchronously. Pre-marking it
  // here suppresses the local animation before React can display it.
  const event = { event_key, title, kind };
  window.dispatchEvent(new CustomEvent('infotype:scan-burst', { detail: event }));
  void (send ? send(event) : post('/api/animations', event)).catch(() => undefined);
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
