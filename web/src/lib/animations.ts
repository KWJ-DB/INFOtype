import { post } from './api';

export type AnimationKind = 'start' | 'done' | 'pack' | 'homework' | 'submit' | 'assign';
const seen = new Set<string>();
const SEEN_KEY = 'infotype.animationSeen';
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

/**
 * Deduplicate on this device, not across the account: iPhone and iPad have separate
 * localStorage, so both play the same account event once. The stored keys also prevent
 * two tabs on the same device from replaying it independently.
 */
export function wasAnimationSeen(key: string) {
  if (seen.has(key)) return true;
  try {
    const stored = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') as unknown;
    const keys = Array.isArray(stored) ? stored.filter((v): v is string => typeof v === 'string') : [];
    if (keys.includes(key)) { seen.add(key); return true; }
    keys.push(key);
    localStorage.setItem(SEEN_KEY, JSON.stringify(keys.slice(-200)));
  } catch { /* private browsing/storage restrictions: keep in-memory deduplication */ }
  seen.add(key);
  if (seen.size > 500) seen.clear();
  return false;
}
