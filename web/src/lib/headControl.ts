/**
 * 고개로 누르기 (kiosk, a setting): while a popup is up and the student faces the pad, the head answers it.
 *   - 좌우 까딱 (the head turned or tipped to one side and back): the choice moves one button that way
 *     (held there, it keeps moving)
 *   - 끄덕이기 (down and back up within a second): presses the chosen button
 * The head's turn is read from the face's transformation matrix, about 8 times a second, only while a popup is up,
 * and measured from where the head rests when the popup appears. Reading the book (the head down and staying
 * down) never presses; nothing happens while typing, and after a press it rests a moment.
 */
import { detectFace, loadPresenceFaceModel } from './studyWatch';
import type { FaceLandmarker } from '@mediapipe/tasks-vision';

const FAST = 120, SLOW = 600;
const TURN = 10, TIP = 10, NOD = 9, BACK = 4;

function pose(face: FaceLandmarker, video: HTMLVideoElement): { yaw: number; pitch: number; roll: number } | null {
  let r;
  try { r = detectFace(face, video); } catch { return null; }
  const m = r.facialTransformationMatrixes?.[0]?.data;
  if (!m || m.length < 16) return null;
  return { yaw: (Math.asin(Math.max(-1, Math.min(1, -m[2]))) * 180) / Math.PI, pitch: (Math.atan2(m[6], m[10]) * 180) / Math.PI, roll: (Math.atan2(m[1], m[0]) * 180) / Math.PI };
}

export function startHeadControl(getVideo: () => HTMLVideoElement | null, isOn: () => boolean) {
  let stop = false;
  let popEl: Element | null = null;
  let base: { yaw: number; pitch: number; roll: number } | null = null;
  const rest: { yaw: number; pitch: number; roll: number }[] = [];
  let focus = -1, focusAt = 0, pauseUntil = 0;
  let turnSide = 0, turnAt = 0, lastMove = 0;
  let downAt = 0;
  const mark = (buttons: HTMLElement[]) => buttons.forEach((b, i) => b.classList.toggle('is-head', i === focus));
  const clearMarks = () => document.querySelectorAll('.is-head').forEach((b) => b.classList.remove('is-head'));

  void (async () => {
    const face = await loadPresenceFaceModel().catch(() => null);
    if (!face) return;
    const loop = () => {
      if (stop) return;
      const pop = document.querySelector('.kio-pop');
      const video = getVideo();
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
      if (!pop || !video || video.readyState < 2 || !isOn() || typing) {
        clearMarks(); popEl = null; base = null; rest.length = 0;
        window.setTimeout(loop, SLOW); return;
      }
      const buttons = [...pop.querySelectorAll<HTMLElement>('button:not([disabled])')]
        .filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
        .sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return Math.abs(ra.top - rb.top) > 24 ? ra.top - rb.top : ra.left - rb.left; });
      if (pop !== popEl) {
        popEl = pop; base = null; rest.length = 0; downAt = 0; turnSide = 0;
        // the main button first (the last one in a row of choices is usually the answer)
        const main = buttons.findIndex((b) => b.classList.contains('kio-pop__btn') || b.classList.contains('btn-primary') || b.classList.contains('round-send'));
        focus = main >= 0 ? main : 0; focusAt = Date.now(); pauseUntil = Date.now() + 700;
      }
      if (focus >= buttons.length) focus = buttons.length - 1;
      mark(buttons);
      const p = pose(face, video);
      if (!p) { window.setTimeout(loop, FAST); return; }
      // where the head rests on this popup
      if (!base) { rest.push(p); if (rest.length >= 5) { const med = (k: 'yaw' | 'pitch' | 'roll') => rest.map((x) => x[k]).sort((a, b) => a - b)[2]; base = { yaw: med('yaw'), pitch: med('pitch'), roll: med('roll') }; } window.setTimeout(loop, FAST); return; }
      const dy = p.yaw - base.yaw, dp = p.pitch - base.pitch, dr = p.roll - base.roll, now = Date.now();
      // turned far away from the pad: not answering
      if (Math.abs(dy) > 40 || Math.abs(dp) > 35) { downAt = 0; window.setTimeout(loop, FAST); return; }
      if (now < pauseUntil) { window.setTimeout(loop, FAST); return; }
      const press = (b: HTMLElement | undefined) => { if (!b) return; b.classList.add('is-head-press'); window.setTimeout(() => b.classList.remove('is-head-press'), 400); pauseUntil = now + 1300; base = null; rest.length = 0; b.click(); };
      // nod: down, then back up within a second (the head that stays down is reading)
      if (dp < -NOD && Math.abs(dy) < TURN) { if (!downAt) downAt = now; }
      else if (downAt && dp > -BACK) { const d = now - downAt; downAt = 0; if (d > 120 && d < 1000 && now - focusAt > 500) { press(buttons[focus]); window.setTimeout(loop, FAST); return; } }
      else if (downAt && now - downAt > 1000) downAt = 0;
      // 좌우 까딱: turned or tipped one way (the student's left is the screen's left), and back: one step that way
      const side = dy > TURN || dr > TIP ? -1 : dy < -TURN || dr < -TIP ? 1 : 0;
      const step = (d: number) => { focus = Math.max(0, Math.min(buttons.length - 1, focus + d)); focusAt = Date.now(); lastMove = Date.now(); downAt = 0; };
      if (side && !turnSide) { turnSide = side; turnAt = now; }
      else if (side && turnSide === side && now - turnAt > 900 && now - lastMove > 700) step(side);
      else if (!side && turnSide) { const s0 = turnSide; turnSide = 0; if (now - lastMove > 700) step(s0); }
      window.setTimeout(loop, FAST);
    };
    loop();
  })();
  return () => { stop = true; clearMarks(); };
}
