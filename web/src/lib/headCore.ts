/**
 * 고개로 누르기, the judging part (no camera here, so it can be tried with made-up looks).
 * Built like the head mice people with little movement use (Google's Project Gameface, iOS head tracking):
 * a small head turn moves the choice, a face gesture presses, both measured against how this face rests.
 *
 * Each look gives:
 *   turn  — where the nose sits between the two sides of the face, in the camera's own picture (-0.5…0.5). The
 *           camera faces the student, so the nose moving to the picture's right is the student turning to their left.
 *           A share of the face's width, so it reads the same near or far.
 *   pitch — the head's up/down angle in degrees (either sign: only its change counts)
 *   mouth — how open the jaw is (0…1)
 *   open  — eyes open
 * From where the head rests when a popup appears:
 *   - turning picks a button: about 4° (0.04 of the face) per button, smoothed, steady for 0.2 s
 *   - pressing: a short "아" (the mouth opened past the resting face for 0.25 s or more, then closed within 1.4 s, the head still), or a
 *     small 끄덕 (a dip of 4°+ either way, back within 1.2 s)
 * Eyes shut, the head turned far, a long open mouth (a yawn), or the face lost: nothing is judged.
 */
export type Look = { t: number; turn: number; pitch: number; open: boolean; mouth?: number };
export type Act = { kind: 'choose'; index: number } | { kind: 'press'; index: number } | null;

const STEP = 0.04, HYST = 0.01, FAR = 0.3, NOD = 4, BACK = 2, HOLD = 200;
const MOUTH_ON = 0.4, MOUTH_OFF = 0.15, MOUTH_MIN = 250, MOUTH_MAX = 1400;
/** smoothing that follows a real move quickly and holds still against camera jitter (a 1€ filter) */
function smoother(minCut = 1.2, beta = 8, dCut = 1) {
  let x = 0, dx = 0, last = 0, has = false;
  const a = (cut: number, dt: number) => { const r = 2 * Math.PI * cut * dt; return r / (r + 1); };
  return (v: number, t: number) => {
    if (!has) { has = true; x = v; last = t; return v; }
    const dt = Math.max(0.001, (t - last) / 1000); last = t;
    const d = (v - x) / dt;
    dx += a(dCut, dt) * (d - dx);
    x += a(minCut + beta * Math.abs(dx), dt) * (v - x);
    return x;
  };
}

export function makeHeadCore(count: number, main: number) {
  const rest: Look[] = [];
  let base: { turn: number; pitch: number; mouth: number } | null = null;
  let choice = main, pending = main, pendingAt = 0, chosenAt = 0;
  let dipAt = 0, dipSign = 0, dipTurn = 0, dipPast = 0, pauseUntil = 0;
  let mouthAt = 0, mouthTurn = 0, mouthBad = false;
  const smooth = smoother();
  // pitch and mouth: the middle of the last three looks, so one jumpy frame is not a nod or a mouth
  const pq: number[] = [], mq: number[] = [];
  const mid3 = (q: number[], v: number) => { q.push(v); if (q.length > 3) q.shift(); return q.length < 3 ? v : med(q); };
  const med = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const press = (t: number): Act => { pauseUntil = t + 1200; dipAt = 0; mouthAt = 0; return { kind: 'press', index: choice }; };
  return {
    get choice() { return choice; },
    get ready() { return base !== null; },
    look(l: Look | null): Act {
      if (!l || !l.open) { dipAt = 0; mouthAt = 0; return null; }
      const turn = smooth(l.turn, l.t), mouth = mid3(mq, l.mouth ?? 0), pitch = mid3(pq, l.pitch);
      if (!base) {
        rest.push(l);
        if (rest.length >= 6) base = { turn: med(rest.map((x) => x.turn)), pitch: med(rest.map((x) => x.pitch)), mouth: Math.min(0.2, med(rest.map((x) => x.mouth ?? 0))) };
        if (base) { pauseUntil = l.t + 400; chosenAt = l.t; }
        return null;
      }
      const dx = turn - base.turn, dp = pitch - base.pitch, dm = mouth - base.mouth;
      if (Math.abs(dx) > FAR) { dipAt = 0; mouthAt = 0; return null; }
      if (l.t < pauseUntil) { if (dm > MOUTH_OFF) mouthBad = true; return null; }
      // "아": opened past the resting face, closed again soon, the head held where it was
      if (mouthAt) {
        if (Math.abs(dx - mouthTurn) > STEP * 1.5) mouthBad = true;
        if (l.t - mouthAt > MOUTH_MAX) mouthBad = true;
        if (dm < MOUTH_OFF) {
          const d = l.t - mouthAt, bad = mouthBad; mouthAt = 0; mouthBad = false;
          if (!bad && d >= MOUTH_MIN && l.t - chosenAt > 300) return press(l.t);
        }
        return null;
      }
      if (dm > MOUTH_ON) { if (!mouthBad) { mouthAt = l.t; mouthTurn = dx; } return null; }
      if (mouthBad && dm < MOUTH_OFF) mouthBad = false;
      // 끄덕: watched before the turn, so the dip of a nod never moves the choice
      if (!dipAt && Math.abs(dp) > NOD) { dipAt = l.t; dipSign = Math.sign(dp); dipTurn = dx; dipPast = 0; }
      if (dipAt && Math.sign(dp) === dipSign && Math.abs(dp) > NOD) dipPast++;
      if (dipAt) {
        if (Math.abs(dx - dipTurn) > STEP * 1.5) { dipAt = 0; }
        else if (Math.sign(dp) !== dipSign || Math.abs(dp) < BACK) {
          const d = l.t - dipAt; dipAt = 0;
          if (dipPast >= 3 && d > 120 && d < 1200 && l.t - chosenAt > 350) return press(l.t);
        } else if (l.t - dipAt > 1200) { dipAt = 0; }
        if (dipAt) return null;
      }
      // turning: the student's left (nose to the picture's right, dx > 0) is the screen's left (a lower index)
      const want = Math.max(0, Math.min(count - 1, main - Math.round(dx / STEP)));
      // hysteresis: well inside the new button's span (past the edge by a margin), not on the line
      const edge = (main - want) * STEP;
      if (want !== choice && Math.abs(dx - edge) < STEP / 2 - HYST) { if (want !== pending) { pending = want; pendingAt = l.t; } }
      else if (want === choice) pending = choice;
      if (pending !== choice && l.t - pendingAt >= HOLD) { choice = pending; chosenAt = l.t; return { kind: 'choose', index: choice }; }
      return null;
    },
  };
}
