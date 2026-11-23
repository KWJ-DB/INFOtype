/**
 * Telling the planner's hand-drawn status marks apart: ○ (done), ✓ (done), △ (half), □ or ✕ (not done), → (later).
 * Points are [x, y, pressure?] in page units (the page is 1000 wide). Everything works on the stroke resampled to
 * even spacing, so a slow or a fast hand gives the same answer.
 */
export type InkMark = 'done' | 'half' | 'no' | 'later';
type P = [number, number];

const N = 64;

function resample(points: number[][], n = N): P[] {
  const src: P[] = [];
  for (const p of points) {
    const last = src[src.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) src.push([p[0], p[1]]);
  }
  if (src.length < 2) return src;
  let total = 0;
  for (let i = 1; i < src.length; i++) total += Math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1]);
  if (total === 0) return [src[0]];
  const step = total / (n - 1);
  const out: P[] = [src[0]];
  let acc = 0;
  let prev = src[0];
  for (let i = 1; i < src.length; i++) {
    let cur = src[i];
    let d = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    while (acc + d >= step && out.length < n) {
      const t = (step - acc) / d;
      const q: P = [prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])];
      out.push(q);
      prev = q;
      d = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
      acc = 0;
    }
    acc += d;
    prev = cur;
    cur = src[i];
  }
  while (out.length < n) out.push(src[src.length - 1]);
  return out;
}

const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const pathLen = (p: P[]) => { let s = 0; for (let i = 1; i < p.length; i++) s += dist(p[i], p[i - 1]); return s; };
function box(p: P[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of p) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

/** Where two segments cross (t along a, u along b), or null. */
function cross(a1: P, a2: P, b1: P, b2: P) {
  const dx = a2[0] - a1[0], dy = a2[1] - a1[1], ex = b2[0] - b1[0], ey = b2[1] - b1[1];
  const den = dx * ey - dy * ex;
  if (Math.abs(den) < 1e-9) return null;
  const qx = b1[0] - a1[0], qy = b1[1] - a1[1];
  const t = (qx * ey - qy * ex) / den, u = (qx * dy - qy * dx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u, x: a1[0] + t * dx, y: a1[1] + t * dy } : null;
}

/** Sharp turns along a closed outline (each counted once); `open` does not wrap round the ends. */
function corners(p: P[], open = false) {
  const n = p.length;
  const k = Math.max(2, Math.round(n / 14));
  const ang: number[] = [];
  for (let i = 0; i < n; i++) {
    if (open && (i < k || i >= n - k)) { ang.push(0); continue; }
    const a = p[(i - k + n) % n], b = p[i], c = p[(i + k) % n];
    const v1x = b[0] - a[0], v1y = b[1] - a[1], v2x = c[0] - b[0], v2y = c[1] - b[1];
    const l = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    ang.push(l ? Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / l))) : 0);
  }
  const sharp = 0.9; // about 52 degrees over the window
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (ang[i] < sharp) continue;
    let peak = true;
    for (let j = -k; j <= k && peak; j++) if (j && (ang[(i + j + n) % n] > ang[i] || (ang[(i + j + n) % n] === ang[i] && j < 0))) peak = false;
    if (peak) count++;
  }
  return count;
}

function closedShape(p: P[]): InkMark | null {
  const b = box(p);
  const diag = Math.hypot(b.w, b.h);
  if (b.w < diag * 0.28 || b.h < diag * 0.28) return null; // a thin loop is writing, not a mark
  // Going round more than about twice is a scribble.
  if (pathLen(p) > Math.PI * Math.max(b.w, b.h) * 2.4) return null;
  let area = 0;
  for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; area += p[i][0] * q[1] - q[0] * p[i][1]; }
  const fill = Math.abs(area) / 2 / (b.w * b.h || 1);
  const cx = p.reduce((s, q) => s + q[0], 0) / p.length, cy = p.reduce((s, q) => s + q[1], 0) / p.length;
  // Radii measured in the box's own proportions, so an oval counts as round.
  const rs = p.map((q) => Math.hypot((q[0] - cx) / (b.w || 1), (q[1] - cy) / (b.h || 1)));
  const mean = rs.reduce((s, r) => s + r, 0) / rs.length;
  const cv = Math.sqrt(rs.reduce((s, r) => s + (r - mean) ** 2, 0) / rs.length) / (mean || 1);
  const c = corners(p);
  if (c === 3 && fill < 0.75) return 'half';
  if (c >= 4 && c <= 6 && fill >= 0.62) return 'no';
  if (c <= 2 && cv < 0.2 && fill >= 0.6) return 'done';
  if (c <= 3 && fill < 0.6 && fill > 0.3) return 'half';
  if (c <= 2 && fill >= 0.6 && fill <= 0.92) return 'done';
  return null;
}

/** One continuous ✕ (down one diagonal, round, and down the other). */
function singleCross(p: P[]) {
  const b = box(p);
  if (b.w < 12 || b.h < 12 || b.w > b.h * 2.6 || b.h > b.w * 2.6) return false;
  // two diagonals and the link between them: a few long legs, not a tangle
  if (corners(p, true) > 3 || pathLen(p) > (b.w + b.h) * 2.4) return false;
  for (let i = 0; i < p.length - 1; i++) for (let j = i + 4; j < p.length - 1; j++) {
    const x = cross(p[i], p[i + 1], p[j], p[j + 1]);
    if (!x) continue;
    if (x.x < b.x0 + b.w * 0.25 || x.x > b.x1 - b.w * 0.25 || x.y < b.y0 + b.h * 0.25 || x.y > b.y1 - b.h * 0.25) continue;
    // The two strokes through the crossing lean opposite ways and are long.
    const lean = (from: number) => { const a = p[Math.max(0, from - 6)], c = p[Math.min(p.length - 1, from + 7)]; return [c[0] - a[0], c[1] - a[1]]; };
    const [ax, ay] = lean(i), [bx, by] = lean(j);
    if (Math.abs(ax) < 3 || Math.abs(ay) < 3 || Math.abs(bx) < 3 || Math.abs(by) < 3) continue;
    if (Math.sign(ax * ay) !== Math.sign(bx * by) && j - i >= 10) return true;
  }
  return false;
}

/** ✓: a short stroke down, then a longer one up to the right. A V counts too. */
function tick(p: P[]) {
  const b = box(p);
  if (b.w < 7 || b.h < 6) return false;
  let low = 0;
  for (let i = 1; i < p.length; i++) if (p[i][1] > p[low][1]) low = i;
  if (low < 3 || low > p.length - 5) return false;
  const a = p[0], m = p[low], e = p[p.length - 1];
  if (m[1] - a[1] < b.h * 0.12) return false; // first leg goes down
  if (m[1] - e[1] < b.h * 0.45) return false; // second leg comes back up well
  if (e[0] <= m[0] + b.w * 0.15) return false; // and to the right
  if (m[0] < a[0] - b.w * 0.25) return false;
  const l1 = pathLen(p.slice(0, low + 1)), l2 = pathLen(p.slice(low));
  // both legs fairly straight
  if (l1 > dist(a, m) * 1.5 + 4 || l2 > dist(m, e) * 1.35 + 4) return false;
  if (l2 < l1 * 0.7) return false;
  return true;
}

/** → : mostly level and going right; an arrowhead drawn on the end in the same stroke is fine. */
function arrow(p: P[]) {
  let right = 0;
  for (let i = 1; i < p.length; i++) if (p[i][0] > p[right][0]) right = i;
  // the tip is where the shaft first gets there (the head may come back to it later)
  let tip = right;
  for (let i = 0; i < p.length; i++) if (p[i][0] >= p[right][0] - 2) { tip = i; break; }
  if (tip < p.length * 0.3) return false;
  const a = p[0], t = p[tip];
  const dx = t[0] - a[0], dy = Math.abs(t[1] - a[1]);
  // up and to the right may lean more; down and to the right is kept flat, as that is how an X starts
  if (dx < 10 || dy > dx * (t[1] < a[1] ? 0.5 : 0.38)) return false;
  const shaft = p.slice(0, tip + 1);
  if (pathLen(shaft) > dx * 1.25 + 4) return false;
  // whatever follows the tip (the head) stays near it
  for (let i = tip; i < p.length; i++) if (dist(p[i], t) > dx * 0.6) return false;
  return true;
}

/** › on its own: two legs meeting at a point on the right. */
export function isChevron(points: number[][]) {
  if (points.length < 3) return false;
  const p = resample(points, 32);
  const b = box(p);
  if (b.w < 5 || b.h < 7 || b.w > 90 || b.h > 90) return false;
  let tip = 0;
  for (let i = 1; i < p.length; i++) if (p[i][0] > p[tip][0]) tip = i;
  if (tip < 6 || tip > p.length - 7) return false;
  const a = p[0], t = p[tip], e = p[p.length - 1];
  if (a[0] > t[0] - b.w * 0.5 || e[0] > t[0] - b.w * 0.5) return false;
  if (!((a[1] < t[1] && e[1] > t[1]) || (a[1] > t[1] && e[1] < t[1]))) return false;
  return pathLen(p.slice(0, tip + 1)) < dist(a, t) * 1.4 + 3 && pathLen(p.slice(tip)) < dist(t, e) * 1.4 + 3;
}

/** The mark one stroke makes, or null when it is ordinary writing. */
export function classifyStroke(points: number[][]): InkMark | null {
  if (points.length < 3) return null;
  const raw = box(points.map((q) => [q[0], q[1]] as P));
  if (raw.w > 130 || raw.h > 110) return null;
  const diag = Math.hypot(raw.w, raw.h);
  if (diag < 12) return null;
  const p = resample(points);
  if (p.length < 8) return null;
  // Closed (or overshooting back past the start): cut it where it comes back nearest the start.
  let close = -1, best = Infinity;
  for (let i = Math.floor(p.length * 0.55); i < p.length; i++) { const d = dist(p[i], p[0]); if (d < best) { best = d; close = i; } }
  if (best < diag * 0.3 && close > 0 && corners(p, true) <= 7) {
    const loop = resample(p.slice(0, close + 1), N);
    const r = closedShape(loop);
    if (r) return r;
  }
  if (singleCross(p)) return 'no';
  if (tick(p)) return 'done';
  if (arrow(p)) return 'later';
  return null;
}

/** Two separate strokes making a ✕. */
export function isCross(a: number[][], b: number[][]): boolean {
  const seg = (q: number[][]) => {
    if (q.length < 2) return null;
    const p = resample(q, 24);
    const s = p[0], e = p[p.length - 1];
    const dx = e[0] - s[0], dy = e[1] - s[1];
    const chord = Math.hypot(dx, dy);
    if (Math.abs(dx) < 7 || Math.abs(dy) < 7 || pathLen(p) > chord * 1.35 + 4) return null;
    const slope = Math.abs(dy / dx);
    if (slope < 0.3 || slope > 3.3) return null;
    return { s, e, dx, dy };
  };
  const x = seg(a), y = seg(b);
  if (!x || !y) return false;
  if (Math.sign(x.dx * x.dy) === Math.sign(y.dx * y.dy)) return false;
  const c = cross(x.s, x.e, y.s, y.e);
  if (!c || c.t < 0.15 || c.t > 0.85 || c.u < 0.15 || c.u > 0.85) return false;
  const all = box([...a, ...b].map((q) => [q[0], q[1]] as P));
  return all.w >= 12 && all.h >= 12 && all.w <= 130 && all.h <= 110;
}
