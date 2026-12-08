/**
 * 졸음 감지, from what the kiosk camera already reads each look (about once a second): the eyes (blink scores and how far
 * they look down), the mouth (jaw open), the head's pitch, whether the face is seen at all, and whether the hands and
 * page move. Strict: reading, writing and looking down at a book are not sleep.
 *
 * Signs, each scored, over the last five minutes, none counted while the hands or the page are moving:
 *   - 눈 감김: eyes really shut 5 s or more (1); 15 s or more at once asks right away
 *   - PERCLOS: of the last minute, eyes shut half the time or more (1.5, once a minute)
 *   - 고개 떨굼: the head drops 15° or more within a second and a half with the eyes shut, and comes back up within four (1)
 *   - 하품: mouth wide open 2.5 s or more (0.5)
 *   - 엎드림: the face gone and nothing moving at the desk for 5 minutes while studying, asks right away
 * Four points ask. "Shut" is measured against the student's own open eyes and never counted while the eyes look down
 * (a look down at the page lowers the lids and reads like closing them).
 */
export type Look = { t: number; seen: boolean; eyes: number; jaw: number; pitch: number | null; moving: boolean; down?: number };

export function makeDrowsy() {
  let open = 0.25; // the student's usual blink score with the eyes open (learnt)
  let shutAt = 0, yawnAt = 0, goneAt = 0, stillAt = 0, perclosAt = 0, movedAt = 0;
  const looks: { t: number; shut: boolean }[] = [];
  const pitches: { t: number; p: number }[] = [];
  let dropAt = 0, dropFrom = 0, dropShut = false;
  let events: { t: number; w: number }[] = [];
  const add = (t: number, w: number) => { if (t - movedAt < 10_000) return; events = [...events.filter((e) => t - e.t < 5 * 60_000), { t, w }]; };

  function update(l: Look): 'sleepy' | null {
    const { t } = l;
    let now = false;
    if (l.moving) movedAt = t;
    let shut = false;
    if (l.seen && l.eyes >= 0) {
      // learn the open-eye score slowly from looks that are clearly open
      if (l.eyes < open + 0.2) open = open * 0.98 + l.eyes * 0.02;
      const thr = Math.min(0.9, Math.max(0.75, open + 0.5));
      // looking down at the page lowers the lids: only a nearly full close counts then
      shut = l.eyes >= thr && ((l.down ?? 0) < 0.45 || l.eyes >= 0.92);
      looks.push({ t, shut });
      while (looks.length && t - looks[0].t > 60_000) looks.shift();
      if (shut) { if (!shutAt) shutAt = t; if (t - shutAt >= 15_000 && t - movedAt > 15_000) now = true; }
      else if (shutAt) { if (t - shutAt >= 5000) add(t, 1); shutAt = 0; }
      if (looks.length >= 40 && t - perclosAt > 60_000) {
        const share = looks.filter((x) => x.shut).length / looks.length;
        if (share >= 0.5) { add(t, 1.5); perclosAt = t; }
      }
      if (l.jaw >= 0.6) { if (!yawnAt) yawnAt = t; } else if (yawnAt) { if (t - yawnAt >= 2500) add(t, 0.5); yawnAt = 0; }
    } else { shutAt = 0; yawnAt = 0; }
    // the head dropping with the eyes shut and snapping back (a look down at the book and up again is not it)
    if (l.seen && l.pitch != null) {
      pitches.push({ t, p: l.pitch });
      while (pitches.length && t - pitches[0].t > 6000) pitches.shift();
      const before = pitches.filter((x) => t - x.t >= 900 && t - x.t <= 1500);
      if (!dropAt && before.length) {
        const ref = before.reduce((a, x) => a + x.p, 0) / before.length;
        if (Math.abs(l.pitch - ref) >= 15) { dropAt = t; dropFrom = ref; dropShut = shut; }
      } else if (dropAt) {
        if (shut) dropShut = true;
        if (Math.abs(l.pitch - dropFrom) <= 5) { if (dropShut) add(t, 1); dropAt = 0; }
        else if (t - dropAt > 4000) dropAt = 0; // stayed down: reading, not a nod
      }
    }
    // face down on the desk: no face and no movement
    if (!l.seen) { if (!goneAt) goneAt = t; } else goneAt = 0;
    if (!l.moving) { if (!stillAt) stillAt = t; } else stillAt = 0;
    if (goneAt && stillAt && t - goneAt >= 5 * 60_000 && t - stillAt >= 5 * 60_000) now = true;
    const score = events.reduce((a, e) => a + e.w, 0);
    if (now || score >= 4) { events = []; shutAt = 0; goneAt = 0; stillAt = 0; return 'sleepy'; }
    return null;
  }
  return { update, reset: () => { events = []; shutAt = 0; yawnAt = 0; goneAt = 0; stillAt = 0; dropAt = 0; } };
}

/** The head's pitch in degrees from MediaPipe's facial transformation matrix (column-major 4×4). */
export function pitchOf(m?: { data?: ArrayLike<number> } | null): number | null {
  const d = m?.data;
  if (!d || d.length < 16) return null;
  return (Math.atan2(d[6], d[10]) * 180) / Math.PI;
}
