/**
 * 고개로 누르기 (kiosk, a setting): while a popup is up and the student faces the pad, the head answers it.
 *   - 끄덕이기 (down and back up within a second): presses the chosen button
 *   - 좌우로 젓기 (both ways within a second and a half): presses the popup's "no" button, if it has one
 *   - 고개를 한쪽으로 돌렸다 돌아오기: the choice moves to the next button that way (held turned, it keeps moving)
 * The head's turn is read from the face's transformation matrix, about 8 times a second, only while a popup is up,
 * and measured from where the head rests when the popup appears. Reading the book (the head down and staying
 * down) never presses; nothing happens while typing, and after a press it rests a moment.
 */
import { detectFace, loadPresenceFaceModel } from './studyWatch';
import type { FaceLandmarker } from '@mediapipe/tasks-vision';

const FAST = 120, SLOW = 600;
const TURN = 13, NOD = 9, BACK = 4;
const NO = /아니|취소|못|나중|닫기|안 할|건너/;

function pose(face: FaceLandmarker, video: HTMLVideoElement): { yaw: number; pitch: number } | null {
  let r;
  try { r = detectFace(face, video); } catch { return null; }
  const m = r.facialTransformationMatrixes?.[0]?.data;
  if (!m || m.length < 16) return null;
  return { yaw: (Math.asin(Math.max(-1, Math.min(1, -m[2]))) * 180) / Math.PI, pitch: (Math.atan2(m[6], m[10]) * 180) / Math.PI };
}

export function startHeadControl(getVideo: () => HTMLVideoElement | null, isOn: () => boolean) {
  let stop = false;
  let popEl: Element | null = null;
  let base: { yaw: number; pitch: number } | null = null;
  const rest: { yaw: number; pitch: number }[] = [];
  let focus = -1, focusAt = 0, pauseUntil = 0;
  let turnSide = 0, turnAt = 0, lastMove = 0;
  let downAt = 0;
  const swings: { side: number; t: number }[] = [];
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
        popEl = pop; base = null; rest.length = 0; swings.length = 0; downAt = 0; turnSide = 0;
        // the main button first (the last one in a row of choices is usually the answer)
        const main = buttons.findIndex((b) => b.classList.contains('kio-pop__btn') || b.classList.contains('btn-primary') || b.classList.contains('round-send'));
        focus = main >= 0 ? main : 0; focusAt = Date.now(); pauseUntil = Date.now() + 700;
      }
      if (focus >= buttons.length) focus = buttons.length - 1;
      mark(buttons);
      const p = pose(face, video);
      if (!p) { window.setTimeout(loop, FAST); return; }
      // where the head rests on this popup
      if (!base) { rest.push(p); if (rest.length >= 5) { const med = (k: 'yaw' | 'pitch') => rest.map((x) => x[k]).sort((a, b) => a - b)[2]; base = { yaw: med('yaw'), pitch: med('pitch') }; } window.setTimeout(loop, FAST); return; }
      const dy = p.yaw - base.yaw, dp = p.pitch - base.pitch, now = Date.now();
      // turned far away from the pad: not answering
      if (Math.abs(dy) > 40 || Math.abs(dp) > 35) { downAt = 0; window.setTimeout(loop, FAST); return; }
      if (now < pauseUntil) { window.setTimeout(loop, FAST); return; }
      const press = (b: HTMLElement | undefined) => { if (!b) return; b.classList.add('is-head-press'); window.setTimeout(() => b.classList.remove('is-head-press'), 400); pauseUntil = now + 1300; base = null; rest.length = 0; b.click(); };
      // nod: down, then back up within a second (the head that stays down is reading)
      if (dp < -NOD && Math.abs(dy) < TURN) { if (!downAt) downAt = now; }
      else if (downAt && dp > -BACK) { const d = now - downAt; downAt = 0; if (d > 120 && d < 1000 && now - focusAt > 500) { press(buttons[focus]); window.setTimeout(loop, FAST); return; } }
      else if (downAt && now - downAt > 1000) downAt = 0;
      // turns: a swing each way within 1.5 s is a shake (no); one way and back moves the choice
      const side = dy > TURN ? 1 : dy < -TURN ? -1 : 0;
      if (side && side !== turnSide) { swings.push({ side, t: now }); while (swings.length && now - swings[0].t > 1500) swings.shift(); }
      if (swings.some((s) => s.side === 1) && swings.some((s) => s.side === -1)) {
        swings.length = 0; turnSide = 0;
        const no = buttons.find((b) => NO.test(b.textContent || '') || NO.test(b.getAttribute('aria-label') || ''));
        if (no) press(no);
        window.setTimeout(loop, FAST); return;
      }
      if (side && !turnSide) { turnSide = side; turnAt = now; }
      else if (side && turnSide === side && now - turnAt > 900 && now - lastMove > 700) { lastMove = now; focus = Math.max(0, Math.min(buttons.length - 1, focus + side)); focusAt = now; }
      else if (!side && turnSide) {
        // back to the middle: one step that way (unless it was a shake in the making: wait a moment for that)
        const s = turnSide; turnSide = 0;
        if (now - lastMove > 700) window.setTimeout(() => { if (!swings.some((w) => w.side === -s && w.t > now)) { focus = Math.max(0, Math.min(buttons.length - 1, focus + s)); focusAt = Date.now(); lastMove = Date.now(); } }, 450);
      }
      window.setTimeout(loop, FAST);
    };
    loop();
  })();
  return () => { stop = true; clearMarks(); };
}
