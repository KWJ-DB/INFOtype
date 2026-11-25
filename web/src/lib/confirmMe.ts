/**
 * Before handing in (finishing a sitting): with a registered face, the face check runs first (the black card
 * with the green tick) and it must be me. No registered face, or no camera here: it goes ahead.
 */
import { faceTest } from './faceCheck';
import { get } from './api';

let enrolledCache: boolean | null = null;
export async function confirmMe(): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!navigator.mediaDevices?.getUserMedia) return { ok: true };
  if (enrolledCache == null) enrolledCache = await get<{ enrolled: boolean }>('/api/auth/face').then((r) => r.enrolled, () => false);
  if (!enrolledCache) return { ok: true };
  const r = await faceTest();
  if ('error' in r) return /카메라|camera/i.test(r.error) ? { ok: true } : { ok: false, reason: r.error };
  if (!r.match) return { ok: false, reason: r.live ? '본인이 아니라서 제출하지 않았어요.' : '얼굴을 확인하지 못해서 제출하지 않았어요.' };
  return { ok: true };
}
