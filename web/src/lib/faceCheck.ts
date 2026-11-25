/**
 * The face check before saving: a Face ID style animation while the camera looks (never shown), then a tick
 * when the face matches the registered one (checked on the server). False when there is no registered face,
 * the camera cannot be used or the face does not match: then the keychain asks.
 */
let enrolled: boolean | null = null;
export const setFaceEnrolled = (v: boolean) => { enrolled = v; };
import { loadModels, openCamera, releaseCameraIfIdle } from './studyWatch';
import { describeFace } from './faceId';
import { api } from './api';

const GLYPH = `<svg class="fc-glyph" viewBox="0 0 100 100" aria-hidden="true">
  <g class="faceid-frame"><path d="M12 32 V22 Q12 12 22 12 H32"/><path d="M68 12 H78 Q88 12 88 22 V32"/><path d="M88 68 V78 Q88 88 78 88 H68"/><path d="M32 88 H22 Q12 88 12 78 V68"/></g>
  <g class="fc-face"><line x1="39" y1="37" x2="39" y2="45"/><line x1="61" y1="37" x2="61" y2="45"/><path d="M50 38 V53 H46.5"/><path d="M39 62 Q50 70 61 62"/></g>
  <path class="fc-tick" d="M30 52 L44 65 L70 37" pathLength="1"/>
</svg>`;

let running: Promise<boolean> | null = null;
export function faceCheck(): Promise<boolean> {
  running ??= run().finally(() => { running = null; });
  return running;
}
export type FaceTest = { match: boolean; live: boolean; score: number } | { error: string };
/** 본인 확인 테스트: the same check, changing nothing, telling how well it matched. */
export async function faceTest(): Promise<FaceTest> {
  let out: FaceTest = { error: '얼굴을 읽지 못했어요.' };
  enrolled = true;
  await run(async (samples) => {
    out = await api<{ match: boolean; live: boolean; score: number }>('/api/auth/face-test', { method: 'POST', body: { samples }, stepUp: false })
      .catch((e: Error) => ({ error: e.message }));
    return 'match' in out && out.match;
  }).catch(() => false);
  return out;
}

async function run(send?: (samples: number[][]) => Promise<boolean>): Promise<boolean> {
  if (!navigator.mediaDevices?.getUserMedia) return false;
  if (enrolled == null) enrolled = await api<{ enrolled: boolean }>('/api/auth/face', { stepUp: false }).then((r) => r.enrolled, () => false);
  // only a registered face stands in for the keychain
  if (!enrolled) return false;
  const wrap = document.createElement('div');
  wrap.className = 'fc-overlay';
  wrap.innerHTML = `<div class="fc-card"><div class="fc-stage">${GLYPH}<svg class="fc-spin" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="27"/></svg></div></div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('is-in'));
  const close = async (ok: boolean) => {
    if (ok) { wrap.classList.add('is-ok'); await new Promise((r) => setTimeout(r, 650)); }
    else { wrap.classList.add('is-fail'); await new Promise((r) => setTimeout(r, 450)); }
    wrap.classList.remove('is-in');
    await new Promise((r) => setTimeout(r, 200));
    wrap.remove();
    releaseCameraIfIdle();
    return ok;
  };
  let stream: MediaStream | null = null;
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.autoplay = true;
  video.setAttribute('playsinline', ''); video.setAttribute('muted', '');
  Object.assign(video.style, { position: 'fixed', width: '4px', height: '3px', opacity: '0.01', right: '0', bottom: '0', zIndex: '-1', pointerEvents: 'none' });
  document.body.appendChild(video);
  try {
    stream = await openCamera();
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    const t0 = performance.now();
    const looks: number[][] = [];
    // a live face: a blink seen (a photo does not blink), and three separate looks compared on the server
    const m = await loadModels();
    let blinked = false, shut = false, lastLook = 0;
    while (performance.now() - t0 < 9000 && (looks.length < 3 || !blinked)) {
      await new Promise((r) => requestAnimationFrame(r));
      if (video.readyState < 2) continue;
      try {
        const r = m.face.detectForVideo(video, performance.now());
        const bs = r.faceBlendshapes?.[0]?.categories ?? [];
        const eye = ((bs.find((c) => c.categoryName === 'eyeBlinkLeft')?.score ?? 0) + (bs.find((c) => c.categoryName === 'eyeBlinkRight')?.score ?? 0)) / 2;
        if (eye > 0.5) shut = true; else if (shut && eye < 0.3) blinked = true;
        if (r.faceLandmarks?.length) wrap.classList.add('is-seen');
      } catch { /* next frame */ }
      if (looks.length < 3 && performance.now() - lastLook > 200) {
        lastLook = performance.now();
        const d = await describeFace(video).catch(() => null);
        if (d) looks.push(d);
      }
    }
    if (looks.length < 3 || !blinked) { video.remove(); return await close(false); }
    video.remove();
    const ok = send ? await send(looks) : await api('/api/auth/face-renew', { method: 'POST', body: { samples: looks }, stepUp: false }).then(() => true, () => false);
    return await close(ok);
  } catch {
    video.remove();
    return await close(false);
  }
}
