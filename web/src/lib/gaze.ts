/**
 * 눈으로 누르기 (kiosk, a setting): while a popup is up and the student is looking at the screen, where they look
 * picks one of its buttons, and holding the look presses it.
 *
 * What is read (about 10 times a second, only while a popup is up):
 *   - the head's turn (yaw, pitch) from the face's transformation matrix
 *   - where each iris sits between the eye's corners and lids (landmarks 468/473 against 33·133·159·145 and
 *     362·263·386·374): this does not depend on the crop or the distance
 * Where on the screen that is comes from a small model fitted to the student: every time they tap a button with a
 * finger, what the eyes and head looked like at that moment and where the button was are kept (the last 80, on this
 * iPad) and the model is refitted (ridge regression, so a few taps already help and it never jumps). Until enough taps
 * are kept it falls back to the popup's middle as the place first looked at.
 *
 * Kept natural: a short smoothing (one-euro style), switching buttons only when another is clearly closer, a press
 * only after a steady 1.2 s with a ring filling on the button, a pause after a press, nothing while typing, eyes shut
 * or the head turned away.
 */
import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import { detectFace, loadPresenceFaceModel } from './studyWatch';

const DWELL = 1200, FAST = 100, SLOW = 600, KEY = 'infotype.gaze-v1', MIN_FIT = 6;
type F = [number, number, number, number, number, number]; // 1, yaw, pitch, irisX, irisY, irisX*|yaw|-ish cross
type Pt = { f: F; x: number; y: number };

type L = { x: number; y: number };
function features(face: FaceLandmarker, video: HTMLVideoElement): { f: F; open: boolean } | null {
  let r;
  try { r = detectFace(face, video); } catch { return null; }
  const m = r.facialTransformationMatrixes?.[0]?.data;
  const lm = r.faceLandmarks?.[0] as L[] | undefined;
  if (!m || m.length < 16 || !lm || lm.length < 478) return null;
  const yaw = (Math.asin(Math.max(-1, Math.min(1, -m[2]))) * 180) / Math.PI;
  const pitch = (Math.atan2(m[6], m[10]) * 180) / Math.PI;
  // landmarks are 0–1 of the width and of the height: put them on one scale so the eye's shape is true
  const k = (video.videoWidth || 4) / (video.videoHeight || 3);
  const P = (p: L): L => ({ x: p.x * k, y: p.y });
  const ratio = (iris0: L, a0: L, b0: L, top0: L, bot0: L) => {
    const iris = P(iris0), a = P(a0), b = P(b0), top = P(top0), bot = P(bot0);
    const w = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    // along the eye (a→b) and across it (top→bottom)
    const ux = (b.x - a.x) / w, uy = (b.y - a.y) / w;
    const along = ((iris.x - a.x) * ux + (iris.y - a.y) * uy) / w;
    const h = Math.hypot(bot.x - top.x, bot.y - top.y) || 1e-6;
    const across = ((iris.x - top.x) * -uy + (iris.y - top.y) * ux) / h;
    return { along, across, openness: h / w };
  };
  const le = ratio(lm[468], lm[33], lm[133], lm[159], lm[145]);
  const re = ratio(lm[473], lm[362], lm[263], lm[386], lm[374]);
  const irisX = (le.along + re.along) / 2 - 0.5;
  const irisY = (le.across + re.across) / 2 - 0.5;
  const open = (le.openness + re.openness) / 2 > 0.12;
  return { f: [1, yaw / 20, pitch / 20, irisX * 4, irisY * 4, (irisX * 4) * (yaw / 20)], open };
}

function load(): Pt[] { try { return JSON.parse(localStorage.getItem(KEY) || '[]') as Pt[]; } catch { return []; } }
function save(p: Pt[]) { try { localStorage.setItem(KEY, JSON.stringify(p.slice(-80))); } catch { /* storage off */ } }

/** ridge regression toward w0: (FᵀF + λI) w = Fᵀt + λ w0 */
function fit(pts: Pt[], key: 'x' | 'y', w0: number[], lambda = 0.6): number[] {
  const n = w0.length;
  const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? lambda : 0)));
  const b = w0.map((v) => v * lambda);
  for (const p of pts) for (let i = 0; i < n; i++) { b[i] += p.f[i] * p[key]; for (let j = 0; j < n; j++) A[i][j] += p.f[i] * p.f[j]; }
  // Gaussian elimination
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]]; [b[c], b[piv]] = [b[piv], b[c]];
    const d = A[c][c] || 1e-9;
    for (let r = 0; r < n; r++) if (r !== c) { const k = A[r][c] / d; for (let j = c; j < n; j++) A[r][j] -= k * A[c][j]; b[r] -= k * b[c]; }
  }
  return b.map((v, i) => v / (A[i][i] || 1e-9));
}

/** Starts the loop; returns a stop function. */
export function startGaze(getVideo: () => HTMLVideoElement | null, isOn: () => boolean) {
  let stop = false;
  let face: FaceLandmarker | null = null;
  let pts = load();
  let wx: number[] = [], wy: number[] = [];
  const refit = () => {
    // a guess to start from: the screen's middle, looking right moves right, up moves up (the fit fixes the signs)
    wx = fit(pts, 'x', [0.5, -0.25, 0, -0.25, 0, 0]);
    wy = fit(pts, 'y', [0.5, 0, -0.25, 0, 0.25, 0]);
  };
  refit();
  let on: HTMLElement | null = null, onSince = 0, pauseUntil = 0, popEl: Element | null = null;
  let base: F | null = null, baseN = 0;
  let sx = NaN, sy = NaN, lastT = 0;
  let hist: F[] = [];
  const clear = () => { if (on) { on.classList.remove('is-gaze'); on.style.removeProperty('--gaze'); } on = null; onSince = 0; };

  // learning from taps: the finger says where the eyes were
  const onTap = (e: PointerEvent) => {
    if (!face || e.pointerType === 'mouse') return;
    const t = (e.target as HTMLElement | null)?.closest?.('button');
    const v = getVideo();
    if (!t || !v || v.readyState < 2 || !document.querySelector('.kio')) return;
    const g = features(face, v);
    if (!g || !g.open) return;
    const r = t.getBoundingClientRect();
    pts = [...pts, { f: g.f, x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight }].slice(-80);
    save(pts); refit();
  };
  document.addEventListener('pointerdown', onTap, true);

  void (async () => {
    face = await loadPresenceFaceModel().catch(() => null);
    if (!face) return;
    const loop = () => {
      if (stop) return;
      const pop = document.querySelector('.kio-pop');
      const video = getVideo();
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
      if (!pop || !video || video.readyState < 2 || !isOn() || typing) {
        clear(); popEl = null; base = null; baseN = 0; sx = NaN;
        window.setTimeout(loop, SLOW); return;
      }
      if (pop !== popEl) { popEl = pop; base = null; baseN = 0; sx = NaN; hist = []; clear(); pauseUntil = Date.now() + 500; }
      const g0 = features(face!, video);
      if (!g0 || !g0.open) { clear(); window.setTimeout(loop, FAST); return; }
      // far away the iris is a few pixels and shakes: the middle of the last five looks, value by value
      hist.push(g0.f); if (hist.length > 5) hist.shift();
      const g = { ...g0, f: g0.f.map((_, i) => { const v = hist.map((h) => h[i]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; }) as F };
      // the head turned far from the screen: not looking
      if (Math.abs(g.f[1]) > 1.6 || Math.abs(g.f[2]) > 1.5) { clear(); window.setTimeout(loop, FAST); return; }
      let x: number, y: number;
      if (pts.length >= MIN_FIT) {
        x = g.f.reduce((a, v, i) => a + v * wx[i], 0) * innerWidth;
        y = g.f.reduce((a, v, i) => a + v * wy[i], 0) * innerHeight;
      } else {
        // not learnt yet: the first moments on a popup are its middle
        if (baseN < 5) { base = base ? (base.map((v, i) => (v * baseN + g.f[i]) / (baseN + 1)) as F) : g.f; baseN++; window.setTimeout(loop, FAST); return; }
        const R = (pop.querySelector('.kio-pick__card') ?? pop).getBoundingClientRect();
        const dx = (g.f[1] - base![1]) + (g.f[3] - base![3]) * 0.6, dy = (g.f[2] - base![2]) + (g.f[4] - base![4]) * 0.6;
        x = R.left + R.width / 2 - dx * R.width * 0.8;
        y = R.top + R.height / 2 - dy * R.height * 0.8;
      }
      // one-euro style: smooth when still, follow when the eyes jump
      const now = performance.now(), dt = Math.max(1, now - lastT); lastT = now;
      if (Number.isNaN(sx)) { sx = x; sy = y; }
      const speed = Math.hypot(x - sx, y - sy) / dt;
      const a = Math.min(0.85, 0.25 + speed * 0.6);
      sx += (x - sx) * a; sy += (y - sy) * a;
      if (Date.now() < pauseUntil) { window.setTimeout(loop, FAST); return; }
      const buttons = [...pop.querySelectorAll<HTMLElement>('button:not([disabled])')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !b.classList.contains('kio-sleep'); });
      const dist = (b: HTMLElement) => { const r = b.getBoundingClientRect(); return Math.hypot(Math.max(r.left - sx, 0, sx - r.right), Math.max(r.top - sy, 0, sy - r.bottom)); };
      let best: HTMLElement | null = null, bd = Infinity;
      for (const b of buttons) { const d = dist(b); if (d < bd) { bd = d; best = b; } }
      // keep the one held unless another is clearly closer (no flicker between two)
      if (on && best !== on && buttons.includes(on) && dist(on) - bd < 80) best = on;
      if (best !== on) { clear(); if (best && bd < 260) { on = best; onSince = Date.now(); on.classList.add('is-gaze'); } }
      if (on) {
        const p = Math.min(1, (Date.now() - onSince) / DWELL);
        on.style.setProperty('--gaze', p.toFixed(3));
        if (p >= 1) { const b = on; clear(); pauseUntil = Date.now() + 1200; b.click(); }
      }
      window.setTimeout(loop, FAST);
    };
    loop();
  })();
  return () => { stop = true; clear(); document.removeEventListener('pointerdown', onTap, true); };
}
