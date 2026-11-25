/**
 * Before handing in (finishing a sitting): with a registered face, the face check runs first (the black card
 * with the green tick) and it must be me. No registered face, or no camera here: it goes ahead.
 */
import { faceTest, islandFlash, knownEnrolled } from './faceCheck';
import { get } from './api';

let enrolledCache: boolean | null = null;
export function noteEnrolledMe(v: boolean) { enrolledCache = v; }
export async function confirmMe(): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!navigator.mediaDevices?.getUserMedia) { await islandFlash('ok'); return { ok: true }; }
  // the face check knows best (registered or removed in settings just now)
  const known = knownEnrolled(); if (known != null) enrolledCache = known;
  if (enrolledCache == null) enrolledCache = await get<{ enrolled: boolean }>('/api/auth/face').then((r) => r.enrolled, () => false);
  if (!enrolledCache) { await islandFlash('ok'); return { ok: true }; }
  const r = await faceTest();
  if ('error' in r) return /카메라|camera/i.test(r.error) ? { ok: true } : { ok: false, reason: r.error };
  if (!r.match) return { ok: false, reason: r.live ? '본인이 아니라서 제출하지 않았어요.' : '얼굴을 확인하지 못해서 제출하지 않았어요.' };
  return { ok: true };
}
