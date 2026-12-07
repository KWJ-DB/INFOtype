/**
 * 고개로 누르기, the judging part (no camera here, so it can be tried with made-up looks).
 *
 * Each look gives:
 *   turn  — where the nose sits between the two sides of the face, in the camera's own picture (-0.5…0.5). The
 *           camera faces the student, so the nose moving to the picture's right is the student turning to their left.
 *           Read from the points, not from an angle whose sign a camera may flip.
 *   pitch — the head's up/down angle in degrees (either sign: only its change counts)
 *   open  — eyes open
 * From where the head rests when a popup appears:
 *   - turning picks a button: each step of about 8° (0.07 of the face) is one button that way, steady for 0.25 s
 *   - 끄덕 (a dip of 5°+ either way, back within 1.2 s, the turn holding still meanwhile) presses the chosen one
 * Eyes shut, the head turned far, or the face lost: nothing is judged.
 */
export type Look = { t: number; turn: number; pitch: number; open: boolean };
export type Act = { kind: 'choose'; index: number } | { kind: 'press'; index: number } | null;

const STEP = 0.07, HYST = 0.018, FAR = 0.33, NOD = 5, BACK = 2.5;

export function makeHeadCore(count: number, main: number) {
  const rest: Look[] = [];
  let base: { turn: number; pitch: number } | null = null;
  let choice = main, pending = main, pendingAt = 0, chosenAt = 0;
  let dipAt = 0, dipSign = 0, dipTurn = 0, pauseUntil = 0;
  const med = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
  return {
    get choice() { return choice; },
    get ready() { return base !== null; },
    look(l: Look | null): Act {
      if (!l || !l.open) { dipAt = 0; return null; }
      if (!base) {
        rest.push(l);
        if (rest.length >= 6) base = { turn: med(rest.map((x) => x.turn)), pitch: med(rest.map((x) => x.pitch)) };
        if (base) { pauseUntil = l.t + 400; chosenAt = l.t; }
        return null;
      }
      const dx = l.turn - base.turn, dp = l.pitch - base.pitch;
      if (Math.abs(dx) > FAR) { dipAt = 0; return null; }
      if (l.t < pauseUntil) return null;
      // 끄덕: watched before the turn, so the dip of a nod never moves the choice
      if (!dipAt && Math.abs(dp) > NOD) { dipAt = l.t; dipSign = Math.sign(dp); dipTurn = dx; }
      if (dipAt) {
        if (Math.abs(dx - dipTurn) > STEP * 0.8) { dipAt = 0; }
        else if (Math.sign(dp) !== dipSign || Math.abs(dp) < BACK) {
          const d = l.t - dipAt; dipAt = 0;
          if (d > 80 && d < 1200 && l.t - chosenAt > 350) { pauseUntil = l.t + 1200; return { kind: 'press', index: choice }; }
        } else if (l.t - dipAt > 1200) { dipAt = 0; }
        if (dipAt) return null;
      }
      // turning: the student's left (nose to the picture's right, dx > 0) is the screen's left (a lower index)
      const want = Math.max(0, Math.min(count - 1, main - Math.round(dx / STEP)));
      // hysteresis: well inside the new button's span (past the edge by a margin), not on the line
      const edge = (main - want) * STEP;
      if (want !== choice && Math.abs(dx - edge) < STEP / 2 - HYST) { if (want !== pending) { pending = want; pendingAt = l.t; } }
      else if (want === choice) pending = choice;
      if (pending !== choice && l.t - pendingAt >= 250) { choice = pending; chosenAt = l.t; return { kind: 'choose', index: choice }; }
      return null;
    },
  };
}
