/**
 * The face check before saving: a Face ID style animation while the camera looks (never shown), then a tick
 * when the face matches the registered one (checked on the server). False when there is no registered face,
 * the camera cannot be used or the face does not match: then the keychain asks.
 */
let enrolled: boolean | null = null;
export const setFaceEnrolled = (v: boolean) => { enrolled = v; };
export const knownEnrolled = () => enrolled;
import { detectFace, loadModels, openCamera, releaseCameraIfIdle } from './studyWatch';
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
/** The face check whose looks travel with a save (see api.ts); one at a time. */
let chain: Promise<unknown> = Promise.resolve();
export function faceWith(send: (samples: number[][]) => Promise<boolean>): Promise<boolean> {
  const p = chain.then(() => run(send));
  chain = p.catch(() => undefined);
  return p;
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

/** 얼굴로 로그인: on a device that has signed in with the passkey before, the registered face signs in. */
export async function faceLogin(): Promise<{ csrfToken: string; name?: string; avatar?: string | null } | null> {
  let out: { csrfToken: string; name?: string; avatar?: string | null } | null = null;
  const was = enrolled; enrolled = true;
  await run(async (samples) => {
    out = await api<{ csrfToken: string; name?: string; avatar?: string | null }>('/api/auth/face-login', { method: 'POST', body: { samples }, stepUp: false }).catch(() => null);
    return Boolean(out);
  }).catch(() => false);
  enrolled = out ? true : was;
  return out;
}

/** Told ahead (on sign-in) whether a face is registered, so the check does not ask first. */
export function noteEnrolled(v: boolean) { enrolled = v; }

/*
 * The island moves with the Web Animations API on transform and opacity only: the browser runs those on the graphics
 * layer, so they stay smooth even while the face models keep the page busy (class changes waited for the page).
 */
const SPRING = 'cubic-bezier(.2, 1.2, .35, 1)';
function islandIn(wrap: HTMLElement) {
  wrap.classList.add('is-in');
  const card = wrap.querySelector<HTMLElement>('.fc-card'), stage = wrap.querySelector<HTMLElement>('.fc-stage');
  stage?.animate([{ transform: 'scale(.6)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 380, delay: 90, easing: SPRING, fill: 'both' });
  return card?.animate([{ transform: 'scale(.5, .28)', opacity: 0 }, { transform: 'scale(.5, .28)', opacity: 1, offset: 0.12 }, { transform: 'scale(1)', opacity: 1 }], { duration: 440, easing: SPRING, fill: 'forwards' }).finished.catch(() => undefined) ?? Promise.resolve();
}
function islandOut(wrap: HTMLElement, after: () => void) {
  const card = wrap.querySelector<HTMLElement>('.fc-card'), stage = wrap.querySelector<HTMLElement>('.fc-stage');
  stage?.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.7)' }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
  const a = card?.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.5, .28)', opacity: 1, offset: 0.7 }, { transform: 'scale(.5, .28)', opacity: 0 }], { duration: 340, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
  void (a?.finished ?? Promise.resolve()).catch(() => undefined).then(() => { wrap.remove(); after(); });
}

/** The island shows even when no face is checked (none registered, no camera): a tick, or just a short look before the keychain. */
export function islandFlash(kind: 'ok' | 'look'): Promise<void> {
  const wrap = document.createElement('div');
  wrap.className = 'fc-overlay';
  wrap.innerHTML = `<div class="fc-card"><div class="fc-stage">${GLYPH}</div></div>`;
  document.body.appendChild(wrap);
  void islandIn(wrap);
  return new Promise((done) => {
    window.setTimeout(() => { if (kind === 'ok') wrap.classList.add('is-seen', 'is-ok'); }, 300);
    window.setTimeout(() => { islandOut(wrap, () => undefined); done(); }, kind === 'ok' ? 700 : 460);
  });
}

async function run(send?: (samples: number[][]) => Promise<boolean>): Promise<boolean> {
  if (!navigator.mediaDevices?.getUserMedia) { await islandFlash('look'); return false; }
  if (enrolled == null) enrolled = await api<{ enrolled: boolean }>('/api/auth/face', { stepUp: false }).then((r) => r.enrolled, () => false);
  // only a registered face stands in for the keychain (without one the island still shows, then the keychain)
  if (!enrolled) { await islandFlash('look'); return false; }
  const wrap = document.createElement('div');
  wrap.className = 'fc-overlay';
  wrap.innerHTML = `<div class="fc-card"><div class="fc-stage">${GLYPH}<svg class="fc-spin" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="27"/></svg></div></div>`;
  document.body.appendChild(wrap);
  const entered = islandIn(wrap);
  const close = async (ok: boolean) => {
    // the answer goes back as soon as the tick starts; the card finishes its little show and leaves by itself
    await Promise.race([entered, new Promise((r) => setTimeout(r, 300))]);
    wrap.classList.add(ok ? 'is-ok' : 'is-fail');
    if (!ok) wrap.querySelector<HTMLElement>('.fc-stage')?.animate([0, -5, 5, -4, 4, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 340, easing: 'ease-in-out', fill: 'forwards' });
    const leave = (after: number) => window.setTimeout(() => islandOut(wrap, () => releaseCameraIfIdle()), after);
    if (ok) { leave(260); await new Promise((r) => setTimeout(r, 40)); }
    else { leave(420); await new Promise((r) => setTimeout(r, 720)); }
    return ok;
  };
  let stream: MediaStream | null = null;
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.autoplay = true;
  video.setAttribute('playsinline', ''); video.setAttribute('muted', '');
  Object.assign(video.style, { position: 'fixed', width: '4px', height: '3px', opacity: '0.01', right: '0', bottom: '0', zIndex: '-1', pointerEvents: 'none' });
  document.body.appendChild(video);
  try {
    // the models get ready while the camera opens
    const modelsReady = loadModels(); void import('./faceId').then((f) => f.preloadFaceId());
    stream = await openCamera(true);
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    const t0 = performance.now();
    const looks: number[][] = [];
    // Fast like Face ID: two looks from two different camera frames, sent at once
    const m = await modelsReady;
    // the first frames of the island run before the face models start working
    await Promise.race([entered, new Promise((r) => setTimeout(r, 180))]);
    let lastFrame = -1;
    const doSend = (s: number[][]) => (send ? send(s) : api('/api/auth/face-renew', { method: 'POST', body: { samples: s }, stepUp: false }).then(() => true, () => false));
    while (performance.now() - t0 < 6000 && looks.length < 2) {
      // a new camera frame each time (the same frame twice would read as a still photo)
      if (video.readyState < 2 || video.currentTime === lastFrame) { await new Promise((r) => requestAnimationFrame(r)); continue; }
      lastFrame = video.currentTime;
      let r: ReturnType<typeof detectFace> | null = null;
      try { r = detectFace(m.face, video); if (r.faceLandmarks?.length) wrap.classList.add('is-seen'); } catch { /* next frame */ }
      const d = r?.faceLandmarks?.length ? await describeFace(video, r).catch(() => null) : null;
      if (d) looks.push(d);
    }
    if (looks.length < 2) { video.remove(); return await close(false); }
    video.remove();
    const ok = await doSend(looks.slice(0, 2));
    return await close(ok);
  } catch {
    video.remove();
    return await close(false);
  }
}
