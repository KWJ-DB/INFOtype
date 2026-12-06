/**
 * 졸음 감지, from what the kiosk camera already reads each look (about once a second): the eyes (blink scores), the
 * mouth (jaw open), the head's pitch, whether the face is seen at all, and whether the hands and page move.
 *
 * Signs, each scored, over the last five minutes:
 *   - 눈 감김: eyes shut 3 s or more (1), 8 s or more at once asks right away
 *   - PERCLOS: of the last minute, eyes shut 35 % of the time or more (1.5, once a minute)
 *   - 고개 떨굼: the head drops 12° or more within a second and a half and comes back up within four (1)
 *   - 하품: mouth wide open 2.5 s or more (0.5)
 *   - 엎드림: the face gone and nothing moving at the desk for 90 s while studying, asks right away
 * Three points ask. "Shut" is measured against the student's own open eyes (their usual score while awake), so looking
 * down at a book, which lowers the lids a little, does not count as closing them.
 */
export type Look = { t: number; seen: boolean; eyes: number; jaw: number; pitch: number | null; moving: boolean };

export function makeDrowsy() {
  let open = 0.25; // the student's usual blink score with the eyes open (learnt)
  let shutAt = 0, yawnAt = 0, goneAt = 0, stillAt = 0, perclosAt = 0;
  const looks: { t: number; shut: boolean }[] = [];
  const pitches: { t: number; p: number }[] = [];
  let dropAt = 0, dropFrom = 0;
  let events: { t: number; w: number }[] = [];
  const add = (t: number, w: number) => { events = [...events.filter((e) => t - e.t < 5 * 60_000), { t, w }]; };

  function update(l: Look): 'sleepy' | null {
    const { t } = l;
    let now = false;
    if (l.seen && l.eyes >= 0) {
      // learn the open-eye score slowly from looks that are clearly open
      if (l.eyes < open + 0.2) open = open * 0.98 + l.eyes * 0.02;
      const thr = Math.min(0.85, Math.max(0.55, open + 0.38));
      const shut = l.eyes >= thr;
      looks.push({ t, shut });
      while (looks.length && t - looks[0].t > 60_000) looks.shift();
      if (shut) { if (!shutAt) shutAt = t; if (t - shutAt >= 8000) now = true; }
      else if (shutAt) { if (t - shutAt >= 3000) add(t, 1); shutAt = 0; }
      if (looks.length >= 30 && t - perclosAt > 60_000) {
        const share = looks.filter((x) => x.shut).length / looks.length;
        if (share >= 0.35) { add(t, 1.5); perclosAt = t; }
      }
      if (l.jaw >= 0.6) { if (!yawnAt) yawnAt = t; } else if (yawnAt) { if (t - yawnAt >= 2500) add(t, 0.5); yawnAt = 0; }
    } else { shutAt = 0; yawnAt = 0; }
    // the head dropping and snapping back
    if (l.seen && l.pitch != null) {
      pitches.push({ t, p: l.pitch });
      while (pitches.length && t - pitches[0].t > 6000) pitches.shift();
      const before = pitches.filter((x) => t - x.t >= 900 && t - x.t <= 1500);
      if (!dropAt && before.length) {
        const ref = before.reduce((a, x) => a + x.p, 0) / before.length;
        if (Math.abs(l.pitch - ref) >= 12) { dropAt = t; dropFrom = ref; }
      } else if (dropAt) {
        if (Math.abs(l.pitch - dropFrom) <= 5) { add(t, 1); dropAt = 0; }
        else if (t - dropAt > 4000) dropAt = 0; // stayed down: reading, not a nod
      }
    }
    // face down on the desk: no face and no movement
    if (!l.seen) { if (!goneAt) goneAt = t; } else goneAt = 0;
    if (!l.moving) { if (!stillAt) stillAt = t; } else stillAt = 0;
    if (goneAt && stillAt && t - goneAt >= 90_000 && t - stillAt >= 90_000) now = true;
    const score = events.reduce((a, e) => a + e.w, 0);
    if (now || score >= 3) { events = []; shutAt = 0; goneAt = 0; stillAt = 0; return 'sleepy'; }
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
