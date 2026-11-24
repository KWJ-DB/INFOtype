/**
 * The face check before saving: a Face ID style animation while the camera looks for a face (never shown),
 * then a tick. Resolves true when a face was seen; false when the camera cannot be used (then the keychain asks).
 */
import { loadModels, openCamera, releaseCameraIfIdle } from './studyWatch';

const GLYPH = `<svg class="faceid fc-glyph" viewBox="0 0 100 100" aria-hidden="true">
  <g class="faceid-frame"><path d="M12 32 V22 Q12 12 22 12 H32"/><path d="M68 12 H78 Q88 12 88 22 V32"/><path d="M88 68 V78 Q88 88 78 88 H68"/><path d="M32 88 H22 Q12 88 12 78 V68"/></g>
  <circle class="faceid-ring" cx="50" cy="50" r="27"/>
  <g class="fc-face"><line x1="39" y1="37" x2="39" y2="45"/><line x1="61" y1="37" x2="61" y2="45"/><path d="M50 38 V53 H46.5"/><path d="M39 62 Q50 70 61 62"/></g>
  <path class="fc-tick" d="M30 52 L44 65 L70 37" pathLength="1"/>
</svg>`;

let running: Promise<boolean> | null = null;
export function faceCheck(): Promise<boolean> {
  running ??= run().finally(() => { running = null; });
  return running;
}

async function run(): Promise<boolean> {
  if (!navigator.mediaDevices?.getUserMedia) return false;
  const wrap = document.createElement('div');
  wrap.className = 'fc-overlay';
  wrap.innerHTML = `<div class="fc-card">${GLYPH}</div>`;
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
    const [st, m] = await Promise.all([openCamera(), loadModels()]);
    stream = st;
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    // a face seen steadily for a moment, within a few seconds
    const t0 = performance.now();
    let seen = 0;
    while (performance.now() - t0 < 7000) {
      await new Promise((r) => requestAnimationFrame(r));
      if (video.readyState < 2) continue;
      let faces = 0;
      try { faces = m.face.detectForVideo(video, performance.now()).faceLandmarks?.length ?? 0; } catch { /* next frame */ }
      seen = faces ? seen + 1 : 0;
      if (seen === 2) wrap.classList.add('is-seen');
      if (seen >= 6) { video.remove(); return await close(true); }
    }
    video.remove();
    return await close(false);
  } catch {
    video.remove();
    return await close(false);
  }
}
