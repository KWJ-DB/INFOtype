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

// a press needs: a model learnt from at least 8 taps that fits them well, the look inside the button the whole time,
// steady, for 1.5 s. Before that the look is only shown, never pressed.
const DWELL = 1500, FAST = 100, SLOW = 600, KEY = 'infotype.gaze-v2', MIN_FIT = 8, MAX_ERR = 0.07;
type F = [number, number, number, number, number, number]; // 1, yaw, pitch, irisX, irisY, irisX*|yaw|-ish cross
type Pt = { f: F; x: number; y: number };

type L = { x: number; y: number };
const zoomCan = typeof document !== 'undefined' ? document.createElement('canvas') : null;
/**
 * The eyes, looked at up close: the face is found in the camera picture as usual, then that face alone (its box and
 * a little around it, square) is cut out of the full-size picture at up to 768 px and read again. The eyes then fill
 * many more pixels than in the presence check, which looks at a wide area at 512 px.
 */
function features(face: FaceLandmarker, video: HTMLVideoElement): { f: F; open: boolean } | null {
  let r;
  try { r = detectFace(face, video); } catch { return null; }
  const lm0 = r.faceLandmarks?.[0] as L[] | undefined;
  const W = video.videoWidth, H = video.videoHeight;
  if (!lm0 || lm0.length < 478 || !W || !H || !zoomCan) return null;
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of lm0) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const size = Math.min(Math.max((x1 - x0) * W, (y1 - y0) * H) * 1.35, W, H);
  const cx = ((x0 + x1) / 2) * W, cy = ((y0 + y1) / 2) * H;
  const sx = Math.max(0, Math.min(W - size, cx - size / 2)), sy = Math.max(0, Math.min(H - size, cy - size / 2));
  const out = Math.round(Math.min(768, Math.max(320, size * 2)));
  zoomCan.width = out; zoomCan.height = out;
  const ctx = zoomCan.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(video, sx, sy, size, size, 0, 0, out, out);
  let z;
  try { z = face.detect(zoomCan); } catch { return null; }
  const lm = z.faceLandmarks?.[0] as L[] | undefined;
  const m = z.facialTransformationMatrixes?.[0]?.data ?? r.facialTransformationMatrixes?.[0]?.data;
  if (!m || m.length < 16 || !lm || lm.length < 478) return null;
  const yaw = (Math.asin(Math.max(-1, Math.min(1, -m[2]))) * 180) / Math.PI;
  const pitch = (Math.atan2(m[6], m[10]) * 180) / Math.PI;
  // the crop is square: x and y are on one scale
  const ratio = (iris: L, a: L, b: L, top: L, bot: L) => {
    const w = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    const ux = (b.x - a.x) / w, uy = (b.y - a.y) / w;
    const along = ((iris.x - a.x) * ux + (iris.y - a.y) * uy) / w;
    const h = Math.hypot(bot.x - top.x, bot.y - top.y) || 1e-6;
    const across = ((iris.x - top.x) * -uy + (iris.y - top.y) * ux) / h;
    return { along, across, openness: h / w };
  };
  const le = ratio(lm[468], lm[33], lm[133], lm[159], lm[145]);
  const re = ratio(lm[473], lm[362], lm[263], lm[386], lm[374]);
  // both eyes must agree (one misread eye is not a look)
  if (Math.abs(le.along - re.along) > 0.22) return null;
  const irisX = (le.along + re.along) / 2 - 0.5;
  const irisY = (le.across + re.across) / 2 - 0.5;
  const open = (le.openness + re.openness) / 2 > 0.14;
  return { f: [1, yaw / 20, pitch / 20, irisX * 4, irisY * 4, (irisX * 4) * (yaw / 20)], open };
}

function load(): Pt[] { try { return JSON.parse(localStorage.getItem(KEY) || '[]') as Pt[]; } catch { return []; } }
function save(p: Pt[]) { try { localStorage.setItem(KEY, JSON.stringify(p.slice(-120))); } catch { /* storage off */ } }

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

/** Starts the loop; returns its controls (stop, 보정, whether it has learnt). */
export function startGaze(getVideo: () => HTMLVideoElement | null, isOn: () => boolean) {
  let stop = false;
  let face: FaceLandmarker | null = null;
  let pts = load();
  let wx: number[] = [], wy: number[] = [];
  const refit = () => {
    // a guess to start from: the screen's middle, looking right moves right, up moves up (the fit fixes the signs)
    wx = fit(pts, 'x', [0.5, -0.25, 0, -0.25, 0, 0]);
    wy = fit(pts, 'y', [0.5, 0, -0.25, 0, 0.25, 0]);
    // how far off the model is on the taps it learnt from (a share of the screen)
    const e = pts.map((p) => Math.hypot(p.f.reduce((a, v, i) => a + v * wx[i], 0) - p.x, p.f.reduce((a, v, i) => a + v * wy[i], 0) - p.y));
    err = e.length ? Math.sqrt(e.reduce((a, v) => a + v * v, 0) / e.length) : 1;
  };
  let err = 1;
  refit();
  let on: HTMLElement | null = null, onSince = 0, pauseUntil = 0, popEl: Element | null = null;
  let base: F | null = null, baseN = 0;
  let sx = NaN, sy = NaN, lastT = 0;
  let hist: F[] = [];
  let trail: [number, number][] = [];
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
    pts = [...pts, { f: g.f, x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight }].slice(-120);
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
      if (calibrating || !pop || !video || video.readyState < 2 || !isOn() || typing) {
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
      if (Math.abs(g0.f[1]) > 1.4 || Math.abs(g0.f[2]) > 1.3) { clear(); window.setTimeout(loop, FAST); return; }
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
      // looking at the pad at all: the look must land on the screen (with a model) — reading the book, the look falls
      // below it and nothing is judged
      const learnt = pts.length >= MIN_FIT && err <= MAX_ERR;
      if (learnt && (sx < -40 || sx > innerWidth + 40 || sy < -40 || sy > innerHeight + 40)) { clear(); window.setTimeout(loop, FAST); return; }
      const buttons = [...pop.querySelectorAll<HTMLElement>('button:not([disabled])')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !b.classList.contains('kio-sleep'); });
      const inside = (b: HTMLElement, pad: number) => { const r = b.getBoundingClientRect(); return sx >= r.left - pad && sx <= r.right + pad && sy >= r.top - pad && sy <= r.bottom + pad; };
      // the button the look is on: inside it (a little margin), never just "the nearest"
      const hit = buttons.find((b) => inside(b, on === b ? 28 : 14)) ?? null;
      if (hit !== on) { clear(); trail = []; if (hit) { on = hit; onSince = Date.now(); on.classList.add('is-gaze'); } }
      if (on) {
        trail.push([sx, sy]); if (trail.length > 20) trail.shift();
        const mx = trail.reduce((a, t) => a + t[0], 0) / trail.length, my = trail.reduce((a, t) => a + t[1], 0) / trail.length;
        const spread = Math.sqrt(trail.reduce((a, t) => a + (t[0] - mx) ** 2 + (t[1] - my) ** 2, 0) / trail.length);
        // a wandering look starts the count again
        if (spread > 70) { onSince = Date.now(); trail = trail.slice(-3); }
        const p = learnt ? Math.min(1, (Date.now() - onSince) / DWELL) : 0;
        on.style.setProperty('--gaze', p.toFixed(3));
        if (learnt && p >= 1) { const b = on; clear(); trail = []; pauseUntil = Date.now() + 1500; b.click(); }
      }
      window.setTimeout(loop, FAST);
    };
    loop();
  })();
  /**
   * 보정: nine dots, one after another, across the screen; the eyes follow each and what they look like there is
   * kept (the last second of each dot, several looks). Ends with a fit; a poor one is shown again from the start.
   */
  let calibrating = false;
  const calibrate = async () => {
    if (calibrating || !face) return false;
    calibrating = true;
    const veil = document.createElement('div');
    veil.className = 'gz-cal';
    const dot = document.createElement('i');
    veil.appendChild(dot);
    document.body.appendChild(veil);
    const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
    const spots: [number, number][] = [[0.5, 0.5], [0.1, 0.12], [0.5, 0.12], [0.9, 0.12], [0.9, 0.5], [0.9, 0.88], [0.5, 0.88], [0.1, 0.88], [0.1, 0.5]];
    const got: Pt[] = [];
    try {
      await wait(700);
      for (const [fx, fy] of spots) {
        dot.style.left = `${fx * 100}%`; dot.style.top = `${fy * 100}%`;
        dot.classList.remove('is-hold'); void dot.offsetWidth; dot.classList.add('is-hold');
        await wait(700);
        const until = Date.now() + 1100;
        while (Date.now() < until) {
          const v = getVideo();
          const g = v && v.readyState >= 2 ? features(face, v) : null;
          if (g?.open) got.push({ f: g.f, x: fx, y: fy });
          await wait(90);
        }
      }
    } finally { veil.remove(); calibrating = false; }
    if (got.length < 20) return false;
    pts = got.slice(-120);
    save(pts); refit();
    try { localStorage.setItem(`${KEY}-at`, String(Date.now())); } catch { /* storage off */ }
    return err <= MAX_ERR;
  };
  return {
    stop: () => { stop = true; clear(); document.removeEventListener('pointerdown', onTap, true); },
    calibrate,
    learnt: () => pts.length >= MIN_FIT && err <= MAX_ERR,
    calibratedAt: () => { try { return Number(localStorage.getItem(`${KEY}-at`) || 0); } catch { return 0; } },
  };
}
