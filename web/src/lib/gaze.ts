/**
 * 눈으로 누르기 (kiosk): only while a popup is up and the student is looking at the screen, the camera is read
 * often (about 8 times a second) and where the student looks picks one of the popup's buttons; looking at the same
 * one for a moment presses it.
 *
 * Where one looks is the head's turn (yaw, pitch from the face's transformation matrix) plus where the eyes point
 * (MediaPipe's eyeLook blendshapes), measured from the first moments of the popup, when the eyes go to its middle.
 * Looking away (the head turned far, or no face) lets the choice go. Never while typing in a box.
 */
import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import { detectFace, loadPresenceFaceModel } from './studyWatch';

const DWELL = 1400; // ms on one button presses it
const FAST = 120, SLOW = 700;

type Sample = { x: number; y: number };

function readGaze(face: FaceLandmarker, video: HTMLVideoElement): Sample | null {
  let r;
  try { r = detectFace(face, video); } catch { return null; }
  const m = r.facialTransformationMatrixes?.[0]?.data;
  const c = r.faceBlendshapes?.[0]?.categories ?? [];
  if (!m || m.length < 16) return null;
  const s = (n: string) => c.find((x) => x.categoryName === n)?.score ?? 0;
  const yaw = (Math.asin(Math.max(-1, Math.min(1, -m[2]))) * 180) / Math.PI;
  const pitch = (Math.atan2(m[6], m[10]) * 180) / Math.PI;
  // the eyes: + toward the student's left / up, in "degrees" roughly
  const eyeX = ((s('eyeLookOutLeft') - s('eyeLookInLeft')) + (s('eyeLookInRight') - s('eyeLookOutRight'))) * 12;
  const eyeY = ((s('eyeLookUpLeft') + s('eyeLookUpRight')) - (s('eyeLookDownLeft') + s('eyeLookDownRight'))) * 10;
  return { x: yaw + eyeX, y: pitch + eyeY };
}

/** Starts the loop; returns a stop function. */
export function startGaze(getVideo: () => HTMLVideoElement | null, isOn: () => boolean) {
  let stop = false;
  let base: Sample | null = null, baseN = 0, popEl: Element | null = null;
  let on: HTMLElement | null = null, onSince = 0;
  const smooth: Sample = { x: 0, y: 0 };
  const clear = () => { if (on) { on.classList.remove('is-gaze'); on.style.removeProperty('--gaze'); } on = null; onSince = 0; };
  void (async () => {
    const face = await loadPresenceFaceModel().catch(() => null);
    if (!face) return;
    const loop = () => {
      if (stop) return;
      const pop = document.querySelector('.kio-pop');
      const video = getVideo();
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
      if (!pop || !video || video.readyState < 2 || !isOn() || typing) {
        clear(); base = null; baseN = 0; popEl = null;
        window.setTimeout(loop, SLOW); return;
      }
      // a new popup: its middle is where the eyes go first
      if (pop !== popEl) { popEl = pop; base = null; baseN = 0; clear(); }
      const g = readGaze(face, video);
      if (!g) { clear(); window.setTimeout(loop, FAST * 2); return; }
      if (baseN < 6) {
        base = base ? { x: (base.x * baseN + g.x) / (baseN + 1), y: (base.y * baseN + g.y) / (baseN + 1) } : g;
        baseN++; smooth.x = 0; smooth.y = 0;
        window.setTimeout(loop, FAST); return;
      }
      const dx = g.x - base!.x, dy = g.y - base!.y;
      // looking away from the screen: nothing is chosen
      if (Math.abs(dx) > 28 || Math.abs(dy) > 24) { clear(); window.setTimeout(loop, FAST); return; }
      smooth.x = smooth.x * 0.6 + dx * 0.4; smooth.y = smooth.y * 0.6 + dy * 0.4;
      const box = pop.querySelector('.kio-pick__card, .kio-pop__card') ?? pop;
      const R = box.getBoundingClientRect();
      // the student's left is the screen's left (the camera faces them); 12° of turn ≈ half the card
      const px = R.left + R.width / 2 + (smooth.x / 12) * (R.width / 2);
      const py = R.top + R.height / 2 - (smooth.y / 10) * (R.height / 2);
      const buttons = [...pop.querySelectorAll<HTMLElement>('button:not([disabled])')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      let best: HTMLElement | null = null, bd = Infinity;
      for (const b of buttons) {
        const r = b.getBoundingClientRect();
        const d = Math.hypot(Math.max(r.left - px, 0, px - r.right), Math.max(r.top - py, 0, py - r.bottom));
        if (d < bd) { bd = d; best = b; }
      }
      if (best !== on) { clear(); if (best && bd < 160) { on = best; onSince = Date.now(); on.classList.add('is-gaze'); } }
      if (on) {
        const p = Math.min(1, (Date.now() - onSince) / DWELL);
        on.style.setProperty('--gaze', String(p));
        if (p >= 1) { const b = on; clear(); base = null; baseN = 0; b.click(); window.setTimeout(loop, 900); return; }
      }
      window.setTimeout(loop, FAST);
    };
    loop();
  })();
  return () => { stop = true; clear(); };
}
