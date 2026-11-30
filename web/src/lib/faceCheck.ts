/**
 * 얼굴 확인 like Face ID: a black island swells out from the top while the front camera looks (never shown), a tick
 * when the server says it is me, red and a shake when not. For signing in and saving on a device without a passkey.
 */
import { describeFace, loadFaceId } from './faceId';

const FACE_SESSION = 'infotype.face-session';
export const faceSession = () => { try { return localStorage.getItem(FACE_SESSION) === '1'; } catch { return false; } };
export const setFaceSession = (on: boolean) => { try { on ? localStorage.setItem(FACE_SESSION, '1') : localStorage.removeItem(FACE_SESSION); } catch { /* storage off */ } };

const GLYPH = `<svg class="fc-glyph" viewBox="0 0 100 100" aria-hidden="true">
  <g class="faceid-frame"><path d="M12 32 V22 Q12 12 22 12 H32"/><path d="M68 12 H78 Q88 12 88 22 V32"/><path d="M88 68 V78 Q88 88 78 88 H68"/><path d="M32 88 H22 Q12 88 12 78 V68"/></g>
  <g class="fc-face"><line x1="39" y1="37" x2="39" y2="45"/><line x1="61" y1="37" x2="61" y2="45"/><path d="M50 38 V53 H46.5"/><path d="M39 62 Q50 70 61 62"/></g>
  <path class="fc-tick" d="M30 52 L44 65 L70 37" pathLength="1"/>
</svg>`;
const SPRING = 'cubic-bezier(.2, 1.2, .35, 1)';

function islandIn(wrap: HTMLElement) {
  const card = wrap.querySelector<HTMLElement>('.fc-card'), stage = wrap.querySelector<HTMLElement>('.fc-stage');
  stage?.animate([{ transform: 'scale(.6)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 380, delay: 90, easing: SPRING, fill: 'both' });
  return card?.animate([{ transform: 'scale(.5, .28)', opacity: 0 }, { transform: 'scale(.5, .28)', opacity: 1, offset: 0.12 }, { transform: 'scale(1)', opacity: 1 }], { duration: 440, easing: SPRING, fill: 'forwards' }).finished.catch(() => undefined) ?? Promise.resolve();
}
function islandOut(wrap: HTMLElement) {
  const card = wrap.querySelector<HTMLElement>('.fc-card'), stage = wrap.querySelector<HTMLElement>('.fc-stage');
  stage?.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.7)' }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
  const a = card?.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.5, .28)', opacity: 1, offset: 0.7 }, { transform: 'scale(.5, .28)', opacity: 0 }], { duration: 340, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
  void (a?.finished ?? Promise.resolve()).catch(() => undefined).then(() => wrap.remove());
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let chain: Promise<unknown> = Promise.resolve();
/** Reads the face (three looks from three camera frames) and hands them to `send`; its answer comes back, its error is thrown. */
export function faceRun<T>(send: (samples: number[][]) => Promise<T>): Promise<T> {
  const p = chain.then(() => run(send));
  chain = p.catch(() => undefined);
  return p;
}

async function run<T>(send: (samples: number[][]) => Promise<T>): Promise<T> {
  const wrap = document.createElement('div');
  wrap.className = 'fc-overlay';
  wrap.innerHTML = `<div class="fc-card"><div class="fc-stage">${GLYPH}<svg class="fc-spin" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="27"/></svg></div></div>`;
  document.body.appendChild(wrap);
  const entered = islandIn(wrap);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.autoplay = true;
  video.setAttribute('playsinline', ''); video.setAttribute('muted', '');
  Object.assign(video.style, { position: 'fixed', width: '4px', height: '3px', opacity: '0.01', right: '0', bottom: '0', zIndex: '-1', pointerEvents: 'none' });
  document.body.appendChild(video);
  let stream: MediaStream | null = null;
  const stop = () => { stream?.getTracks().forEach((t) => t.stop()); video.remove(); };
  const fail = async (message: string): Promise<never> => {
    stop();
    await Promise.race([entered, wait(300)]);
    wrap.classList.add('is-fail');
    wrap.querySelector<HTMLElement>('.fc-stage')?.animate([0, -5, 5, -4, 4, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 340, easing: 'ease-in-out', fill: 'forwards' });
    setTimeout(() => islandOut(wrap), 420);
    await wait(720);
    throw new Error(message);
  };
  let looks: number[][] = [];
  try {
    const models = loadFaceId();
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    await models;
    await Promise.race([entered, wait(180)]);
    const t0 = performance.now();
    let last = -1;
    while (performance.now() - t0 < 8000 && looks.length < 3) {
      // a new camera frame each time (the same frame twice reads as a still photo)
      if (video.readyState < 2 || video.currentTime === last) { await new Promise((r) => requestAnimationFrame(r)); continue; }
      last = video.currentTime;
      const d = await describeFace(video).catch(() => null);
      if (d) { looks.push(Array.from(d, (x) => Math.round(x * 1e5) / 1e5)); wrap.classList.add('is-seen'); }
    }
  } catch {
    looks = [];
  }
  if (looks.length < 2) return fail('얼굴을 읽지 못했어요. 다시 해 주세요.');
  stop();
  let out: T;
  try { out = await send(looks); } catch (e) { return fail((e as Error).message || '등록된 얼굴과 달라요.'); }
  await Promise.race([entered, wait(300)]);
  wrap.classList.add('is-ok');
  setTimeout(() => islandOut(wrap), 260);
  await wait(300);
  return out;
}
