/**
 * Reads a photographed 수능형 answer sheet (OMR): finds the answer bands, the question
 * columns and the five bubbles of every question, then picks the filled bubble.
 * Works on any turn of the photo and a moderate tilt. Pure function over RGBA pixels.
 *
 * Result per question: 1-5 the marked choice, 0 nothing marked, -1 two or more marked.
 */
export type ScanImage = { width: number; height: number; data: Uint8ClampedArray | Uint8Array };
export type SheetResult = { answers: number[]; found: number } | { error: string };

const median = (a: ArrayLike<number>) => {
  const s = Array.from(a).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

/** Least squares polynomial (degree 1 or 2), returned as an evaluator. */
function polyfit(xs: number[], ys: number[], deg: number): (x: number) => number {
  const n = xs.length;
  const m = mean(xs);
  const t = xs.map((x) => x - m);
  if (deg >= 2 && n >= 3) {
    let s0 = n, s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) {
      const a = t[i], a2 = a * a;
      s1 += a; s2 += a2; s3 += a2 * a; s4 += a2 * a2;
      y0 += ys[i]; y1 += ys[i] * a; y2 += ys[i] * a2;
    }
    const M = [[s0, s1, s2, y0], [s1, s2, s3, y1], [s2, s3, s4, y2]];
    for (let c = 0; c < 3; c++) {
      let p = c;
      for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      if (Math.abs(M[c][c]) < 1e-12) return polyfit(xs, ys, 1);
      for (let r = 0; r < 3; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
      }
    }
    const c0 = M[0][3] / M[0][0], c1 = M[1][3] / M[1][1], c2 = M[2][3] / M[2][2];
    return (x) => { const a = x - m; return c0 + c1 * a + c2 * a * a; };
  }
  let sxx = 0, sxy = 0;
  const my = mean(ys);
  for (let i = 0; i < n; i++) { sxx += t[i] * t[i]; sxy += t[i] * (ys[i] - my); }
  const b = sxx > 1e-12 ? sxy / sxx : 0;
  return (x) => my + b * (x - m);
}
/** Slope and intercept of a straight-line fit. */
function linefit(xs: number[], ys: number[]): [number, number] {
  const f = polyfit(xs, ys, 1);
  const a = f(0);
  return [f(1) - a, a];
}
const interp = (x: number, xp: number[], fp: number[]) => {
  if (x <= xp[0]) return fp[0];
  if (x >= xp[xp.length - 1]) return fp[fp.length - 1];
  let i = 1;
  while (xp[i] < x) i++;
  return fp[i - 1] + (fp[i] - fp[i - 1]) * (x - xp[i - 1]) / (xp[i] - xp[i - 1]);
};

type Box = { x0: number; y0: number; x1: number; y1: number; area: number };
/** 4-connected components of a mask, as bounding boxes. */
function components(mask: Uint8Array, W: number, H: number): Box[] {
  const lab = new Int32Array(W * H);
  const parent: number[] = [0];
  const find = (a: number) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      const l = x > 0 ? lab[i - 1] : 0;
      const t = y > 0 ? lab[i - W] : 0;
      if (!l && !t) { parent.push(parent.length); lab[i] = parent.length - 1; }
      else if (l && t) { const a = find(l), b = find(t); lab[i] = Math.min(a, b); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); }
      else lab[i] = l || t;
    }
  }
  const boxes = new Map<number, Box>();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const l = lab[y * W + x];
      if (!l) continue;
      const r = find(l);
      const b = boxes.get(r);
      if (!b) boxes.set(r, { x0: x, y0: y, x1: x + 1, y1: y + 1, area: 1 });
      else { if (x < b.x0) b.x0 = x; if (x + 1 > b.x1) b.x1 = x + 1; if (y < b.y0) b.y0 = y; if (y + 1 > b.y1) b.y1 = y + 1; b.area++; }
    }
  }
  return [...boxes.values()];
}

/** Scale the photo so its long side is 1600px (bilinear), returning brightness channels. */
function prepare(img: ScanImage, side: number) {
  const s = side / Math.max(img.width, img.height);
  const W = Math.round(img.width * s), H = Math.round(img.height * s);
  const mx = new Float32Array(W * H), lum = new Float32Array(W * H);
  const src = img.data, sw = img.width, sh = img.height;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) / s - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), wy = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) / s - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), wx = fx - x0;
      let r = 0, g = 0, b = 0;
      const add = (xx: number, yy: number, w: number) => { const k = (yy * sw + xx) * 4; r += src[k] * w; g += src[k + 1] * w; b += src[k + 2] * w; };
      add(x0, y0, (1 - wx) * (1 - wy)); add(x1, y0, wx * (1 - wy)); add(x0, y1, (1 - wx) * wy); add(x1, y1, wx * wy);
      const i = y * W + x;
      mx[i] = Math.max(r, g, b);
      lum[i] = 0.3 * r + 0.59 * g + 0.11 * b;
    }
  }
  // the paper's brightness changes with the light: scale it to sit near 225
  const hist = new Uint32Array(256);
  for (let i = 0; i < mx.length; i++) hist[Math.min(255, Math.round(mx[i]))]++;
  let acc = 0, p90 = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= mx.length * 0.9) { p90 = v; break; } }
  const k = 225 / Math.max(60, p90);
  for (let i = 0; i < mx.length; i++) { mx[i] = Math.min(255, mx[i] * k); lum[i] = Math.min(255, lum[i] * k); }
  return { W, H, mx, lum };
}

function boxMean(a: Float32Array, W: number, H: number, size: number) {
  const r = size >> 1;
  const S = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) { row += a[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; }
  }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const ya = Math.max(0, y - r), yb = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(W, x + r + 1);
      const sum = S[yb * (W + 1) + xb] - S[ya * (W + 1) + xb] - S[yb * (W + 1) + xa] + S[ya * (W + 1) + xa];
      out[y * W + x] = sum / ((yb - ya) * (xb - xa));
    }
  }
  return out;
}

function close(mask: Uint8Array, W: number, H: number) {
  const d = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    d[i] = mask[i] || (x > 0 && mask[i - 1]) || (x < W - 1 && mask[i + 1]) || (y > 0 && mask[i - W]) || (y < H - 1 && mask[i + W]) ? 1 : 0;
  }
  const e = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    e[i] = d[i] && d[i - 1] && d[i + 1] && d[i - W] && d[i + W] ? 1 : 0;
  }
  return e;
}

type Band = { u0: number[]; cols: number[]; hits: number[]; fits: [number, number][]; uu: number[]; vv: number[] };

/** Reads the sheet at a few working sizes and keeps the cleanest reading. */
export function scanAnswerSheet(img: ScanImage, total: number): SheetResult {
  let best: SheetResult | null = null, bestScore = -Infinity;
  for (const side of [1600, 1400, 1800]) {
    let r: SheetResult;
    try { r = scanAt(img, total, side); } catch { r = { error: '답안지를 읽지 못했어요' }; }
    if ('error' in r) { if (!best) best = r; continue; }
    const score = r.answers.filter((a) => a > 0).length - 2 * r.answers.filter((a) => a < 0).length;
    if (score > bestScore) { best = r; bestScore = score; }
    if (r.answers.length === total && r.answers.every((a) => a > 0)) break;
  }
  return best ?? { error: '답안지를 읽지 못했어요' };
}

function scanAt(img: ScanImage, total: number, side: number): SheetResult {
  const { W, H, mx, lum } = prepare(img, side);
  const N = W * H;

  // filled marks give the bubble size
  const dark = new Uint8Array(N);
  for (let i = 0; i < N; i++) dark[i] = mx[i] < 100 ? 1 : 0;
  const marks: [number, number][] = [];
  for (const b of components(dark, W, H)) {
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (Math.max(w, h) < 6 || Math.max(w, h) > 60) continue;
    if (b.area / (w * h) > 0.55 && Math.max(w, h) / Math.max(1, Math.min(w, h)) < 2.6) marks.push([w, h]);
  }
  if (marks.length < 3) return { error: '마킹을 찾지 못했어요' };
  const ms = median(marks.map(([w, h]) => Math.max(w, h)));
  const mn = median(marks.map(([w, h]) => Math.min(w, h)));

  // every bubble, marked or not
  const bg = boxMean(lum, W, H, Math.floor(ms * 4) | 1);
  const ink0 = new Uint8Array(N);
  for (let i = 0; i < N; i++) ink0[i] = lum[i] < bg[i] - 14 || dark[i] ? 1 : 0;
  const ink = close(ink0, W, H);
  const P: [number, number][] = [];
  for (const b of components(ink, W, H)) {
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (mn * 0.6 <= Math.min(w, h) && Math.max(w, h) <= ms * 1.5 && Math.max(w, h) >= mn * 0.9) P.push([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]);
  }
  const n = P.length;
  if (n < 30) return { error: '답안지를 찾지 못했어요' };

  // nearest neighbours -> bubble spacing and the direction of the choices
  const nn = new Int32Array(n), nd = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let best = Infinity, bj = -1;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const dx = P[j][0] - P[i][0], dy = P[j][1] - P[i][1], d = dx * dx + dy * dy;
      if (d < best) { best = d; bj = j; }
    }
    nn[i] = bj; nd[i] = Math.sqrt(best);
  }
  const sp = median(nd);
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const lim = (sp * 1.9) ** 2;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const dx = P[j][0] - P[i][0], dy = P[j][1] - P[i][1];
    if (dx * dx + dy * dy < lim) { const a = find(i), b = find(j); if (a !== b) parent[a] = b; }
  }
  const hist = new Array(90).fill(0);
  for (let i = 0; i < n; i++) {
    const a = ((Math.atan2(P[nn[i]][1] - P[i][1], P[nn[i]][0] - P[i][0]) * 180) / Math.PI + 360) % 180;
    hist[Math.min(89, Math.floor(a / 2))]++;
  }
  let hb = 0, hv = -1;
  for (let i = 0; i < 90; i++) { const s = hist[i] + hist[(i + 89) % 90] + hist[(i + 1) % 90]; if (s > hv) { hv = s; hb = i; } }
  const th = ((hb * 2 + 1) * Math.PI) / 180;
  const Ux = Math.cos(th), Uy = Math.sin(th), Vx = -Math.sin(th), Vy = Math.cos(th);
  const u = P.map(([x, y]) => x * Ux + y * Uy);
  const v = P.map(([x, y]) => x * Vx + y * Vy);

  // answer bands: five evenly spaced lines of bubbles
  const groupsOf = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { const r = find(i); (groupsOf.get(r) ?? groupsOf.set(r, []).get(r)!).push(i); }
  const findBand = (uu: number[]) => {
    const lo = Math.min(...uu), hi = Math.max(...uu);
    let bk = -1, bs = 0;
    for (let start = lo - sp; start < hi; start += sp / 6) {
      let k = 0;
      for (const x of uu) {
        let dd = Infinity;
        for (let j = 0; j < 5; j++) dd = Math.min(dd, Math.abs(x - (start + sp * j)));
        if (dd < sp * 0.3) k++;
      }
      if (k > bk) { bk = k; bs = start; }
    }
    return [bk, bs] as const;
  };
  const bands: Band[] = [];
  for (const idx of groupsOf.values()) {
    if (idx.length < 12) continue;
    let UU = idx.map((i) => u[i]), VV = idx.map((i) => v[i]);
    for (let rep = 0; rep < 4; rep++) {
      if (UU.length < 12) break;
      const [k, start] = findBand(UU);
      if (k < 10) break;
      const inSpan = UU.map((x) => x > start - sp * 0.5 && x < start + sp * 4.5);
      const uu = UU.filter((_, i) => inSpan[i]), vv = VV.filter((_, i) => inSpan[i]);
      UU = UU.filter((_, i) => !inSpan[i]); VV = VV.filter((_, i) => !inSpan[i]);
      const onLine = (x: number) => { let dd = Infinity; for (let j = 0; j < 5; j++) dd = Math.min(dd, Math.abs(x - (start + sp * j))); return dd < sp * 0.3; };
      const vs = vv.filter((_, i) => onLine(uu[i])).sort((a, b) => a - b);
      if (!vs.length) continue;
      const gs: number[][] = [[vs[0]]];
      for (const x of vs.slice(1)) { const g = gs[gs.length - 1]; if (x - g[g.length - 1] < sp * 0.6) g.push(x); else gs.push([x]); }
      const cols = gs.filter((g) => g.length >= 2).map(mean);
      if (cols.length < 3) continue;
      const u0 = [0, 1, 2, 3, 4].map((j) => {
        const L = start + sp * j;
        const sel = uu.filter((x) => Math.abs(x - L) < sp * 0.3);
        return sel.length ? median(sel) : L;
      });
      bands.push({ u0, cols, hits: [], fits: u0.map((L) => [L, 0] as [number, number]), uu, vv });
    }
  }
  // sub-boxes of one band merge; then fit each choice line with a slight tilt
  bands.sort((a, b) => a.u0[0] - b.u0[0]);
  const merged: Band[] = [];
  for (const b of bands) {
    const last = merged[merged.length - 1];
    // overlapping five-line spans are one band: keep the lines of the better-filled part
    if (last && Math.abs(last.u0[0] - b.u0[0]) < sp * 4.5) {
      if (b.uu.length > last.uu.length && Math.abs(last.u0[0] - b.u0[0]) >= sp * 0.5) last.u0 = b.u0;
      last.uu = last.uu.concat(b.uu); last.vv = last.vv.concat(b.vv);
    }
    else merged.push({ ...b });
  }
  for (const b of merged) {
    b.fits = b.u0.map((L) => {
      let aa = L, bb = 0;
      for (let it = 0; it < 3; it++) {
        const xs: number[] = [], ys: number[] = [];
        b.uu.forEach((x, i) => { if (Math.abs(x - (aa + bb * b.vv[i])) < sp * 0.3) { xs.push(b.vv[i]); ys.push(x); } });
        if (xs.length >= 4) [bb, aa] = linefit(xs, ys);
      }
      return [aa, bb] as [number, number];
    });
    // question columns from every bubble on the band's lines
    const on: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      let dd = Infinity, li = 0;
      b.fits.forEach(([aa, bb], j) => { const d = Math.abs(u[i] - (aa + bb * v[i])); if (d < dd) { dd = d; li = j; } });
      if (dd < sp * 0.3) on.push([v[i], li]);
    }
    on.sort((a, c) => a[0] - c[0]);
    const gs: [number, number][][] = [];
    for (const e of on) { const g = gs[gs.length - 1]; if (g && e[0] - g[g.length - 1][0] < sp * 0.5) g.push(e); else gs.push([e]); }
    const real = gs.filter((g) => new Set(g.map((e) => e[1])).size >= 3);
    b.cols = real.map((g) => mean(g.map((e) => e[0])));
    b.hits = real.map((g) => new Set(g.map((e) => e[1])).size);
  }
  let good = merged.filter((b) => {
    if (b.cols.length < 2) return false;
    const p = median(b.cols.slice(1).map((c, i) => c - b.cols[i]));
    return p >= 1.3 * sp && p <= 2.4 * sp && mean(b.hits) >= 3.5;
  });
  if (!good.length) return { error: '답란을 찾지 못했어요' };
  good.sort((a, b) => a.u0[0] - b.u0[0]);
  {
    let big = 0;
    good.forEach((b, i) => { if (b.cols.length > good[big].cols.length) big = i; });
    let lo = big, hi = big;
    while (lo > 0 && good[lo].u0[0] - good[lo - 1].u0[0] < 20 * sp) lo--;
    while (hi < good.length - 1 && good[hi + 1].u0[0] - good[hi].u0[0] < 20 * sp) hi++;
    good = good.slice(lo, hi + 1);
  }
  // which way the sheet is turned: the short band is the last one, and sits at the start of the long ones
  let short = 0;
  good.forEach((b, i) => { if (b.cols.length < good[short].cols.length) short = i; });
  const flipu = short === 0 && good.length > 1;
  if (flipu) good.reverse();
  const nb = good.length;
  let sgn = 1;
  if (nb > 1) {
    const longb = good.slice(0, -1);
    const loEnd = mean(longb.map((b) => Math.min(...b.cols))), hiEnd = mean(longb.map((b) => Math.max(...b.cols)));
    const sc = mean(good[nb - 1].cols);
    sgn = Math.abs(sc - loEnd) < Math.abs(sc - hiEnd) ? 1 : -1;
  }
  let counts = [total];
  if (nb > 1) {
    const ns = good[nb - 1].cols.length;
    const cands: number[] = [];
    for (let L = 5; L <= total; L += 5) if (total - L * (nb - 1) > 0 && total - L * (nb - 1) <= L) cands.push(L);
    if (!cands.length) return { error: '문항 수가 답안지와 맞지 않아요' };
    const L = cands.reduce((a, c) => (Math.abs(total - c * (nb - 1) - ns) < Math.abs(total - a * (nb - 1) - ns) ? c : a));
    counts = [...Array(nb - 1).fill(L), total - L * (nb - 1)];
  }

  // a lattice of question positions along each band
  const lattice = (b: Band) => {
    const order = b.cols.map((_, i) => i).sort((i, j) => sgn * b.cols[i] - sgn * b.cols[j]);
    const xs = order.map((i) => sgn * b.cols[i]), wt = order.map((i) => b.hits[i]);
    const m = xs.length;
    const d = xs.slice(1).map((x, i) => x - xs[i]);
    const ok = d.filter((x) => x > sp * 1.2 && x < sp * 2.6);
    const p = ok.length ? median(ok) : sp * 1.7;
    const idx = new Array(m).fill(0);
    const mid = m >> 1;
    let pl = p;
    for (let k = mid + 1; k < m; k++) { const st = Math.max(1, Math.round((xs[k] - xs[k - 1]) / pl)); idx[k] = idx[k - 1] + st; if (st === 1) pl = xs[k] - xs[k - 1]; }
    pl = p;
    for (let k = mid - 1; k >= 0; k--) { const st = Math.max(1, Math.round((xs[k + 1] - xs[k]) / pl)); idx[k] = idx[k + 1] - st; if (st === 1) pl = xs[k + 1] - xs[k]; }
    let keep = new Array(m).fill(true);
    let f = polyfit(idx, xs, 1);
    for (let it = 0; it < 3; it++) {
      const ki = idx.filter((_, i) => keep[i]), kx = xs.filter((_, i) => keep[i]);
      f = polyfit(ki, kx, ki.length >= 6 ? 2 : 1);
      keep = xs.map((x, i) => Math.abs(f(idx[i]) - x) < p * 0.3);
      if (keep.filter(Boolean).length < 3) keep = new Array(m).fill(true);
    }
    return { f, I: idx.filter((_, i) => keep[i]), Wt: wt.filter((_, i) => keep[i]) };
  };
  const windowStart = (I0: number[], W0: number[], cnt: number) => {
    const o = I0.map((_, i) => i).sort((a, b) => I0[a] - I0[b]);
    let I = o.map((i) => I0[i]), Wt = o.map((i) => W0[i]);
    // drop short runs cut off from the rest (header text, other boxes)
    while (I.length > 3) {
      const g = I.slice(1).map((x, i) => x - I[i]);
      if (g[0] >= 3) { I = I.slice(1); Wt = Wt.slice(1); continue; }
      if (g[g.length - 1] >= 3) { I = I.slice(0, -1); Wt = Wt.slice(0, -1); continue; }
      if (g.length > 1 && g[1] >= 3) { I = I.slice(2); Wt = Wt.slice(2); continue; }
      if (g.length > 1 && g[g.length - 2] >= 3) { I = I.slice(0, -2); Wt = Wt.slice(0, -2); continue; }
      break;
    }
    const lo = Math.min(...I), hi = Math.max(...I);
    let best: [number, boolean] | null = null, bw = lo;
    for (let w0 = Math.min(lo, hi - cnt + 1); w0 <= Math.max(lo, hi - cnt + 1); w0++) {
      let c = 0;
      I.forEach((x, i) => { if (x >= w0 && x < w0 + cnt) c += Wt[i]; });
      const key: [number, boolean] = [c, w0 === lo];
      if (!best || key[0] > best[0] || (key[0] === best[0] && key[1] && !best[1])) { best = key; bw = w0; }
    }
    return bw;
  };
  const lat = good.map(lattice);
  let ref = 0, refScore = -1;
  lat.forEach((l, i) => {
    const s = (l.Wt.reduce((a, b) => a + b, 0) / Math.max(1, counts[i])) * Math.min(1, l.I.length / counts[i]);
    if (s > refScore) { refScore = s; ref = i; }
  });
  const wRef = windowStart(lat[ref].I, lat[ref].Wt, counts[ref]);
  const startV = lat[ref].f(wRef);
  const starts = lat.map((l, i) => {
    if (i === ref) return wRef;
    // question 1, 21 and 41 share a row
    let bw = 0, bd = Infinity;
    for (let w0 = Math.min(...l.I) - counts[i]; w0 <= Math.max(...l.I); w0++) {
      const dd = Math.abs(l.f(w0) - startV);
      if (dd < bd) { bd = dd; bw = w0; }
    }
    return bw;
  });

  // read every question
  const answers: number[] = [];
  good.forEach((b, bi) => {
    const fits = flipu ? [...b.fits].reverse() : b.fits;
    const sortedCols = [...b.cols].sort((x, y) => x - y);
    const pitch = sortedCols.length > 1 ? median(sortedCols.slice(1).map((c, i) => c - sortedCols[i])) : sp * 1.7;
    let shift = 0;
    const vqs: number[] = [];
    const offs: ([number, number] | null)[] = [];
    for (let qi = 0; qi < counts[bi]; qi++) {
      const q = lat[bi].f(starts[bi] + qi);
      let vq = q * sgn + shift * sgn;
      let ul = fits.map(([aa, bb]) => aa + bb * vq);
      const near: number[] = [];
      for (let i = 0; i < n; i++) if (Math.abs(v[i] - vq) < pitch * 0.4 && u[i] > Math.min(...ul) - sp * 0.5 && u[i] < Math.max(...ul) + sp * 0.5) near.push(v[i]);
      if (near.length >= 2) { const nv = median(near); shift += (nv - vq) * sgn; vq = nv; }
      ul = fits.map(([aa, bb]) => aa + bb * vq);
      const us: number[] = [];
      for (let i = 0; i < n; i++) if (Math.abs(v[i] - vq) < pitch * 0.3 && u[i] > Math.min(...ul) - 3 * sp && u[i] < Math.max(...ul) + 3 * sp) us.push(u[i]);
      us.sort((x, y) => x - y);
      const dist = (t: number) => { let d = Infinity; for (const x of us) d = Math.min(d, Math.abs(x - t)); return d; };
      let best: { got: number; near: number; st: number; step: number } | null = null;
      for (const st of us) {
        for (let s = 0; s < 19; s++) {
          const step = sp * (0.8 + (0.45 * s) / 18);
          const hit = [0, 1, 2, 3, 4].map((j) => dist(st + j * step) < step * 0.22);
          if (!hit[0]) continue;
          const got = hit.filter(Boolean).length, nr = -Math.abs(st - ul[0]);
          if (!best || got > best.got || (got === best.got && nr > best.near)) best = { got, near: nr, st, step };
        }
      }
      vqs.push(vq);
      if (best && best.got >= 5) {
        const J: number[] = [], X: number[] = [];
        for (let j = 0; j < 5; j++) {
          const t = best.st + j * best.step;
          let bx = us[0];
          for (const x of us) if (Math.abs(x - t) < Math.abs(bx - t)) bx = x;
          if (Math.abs(bx - t) < best.step * 0.22) { J.push(j); X.push(bx); }
        }
        const [step, st] = linefit(J, X);
        offs.push([st, step]);
      } else offs.push(null);
    }
    const okI = offs.map((o, i) => (o ? i : -1)).filter((i) => i >= 0);
    vqs.forEach((vq, qi) => {
      let st: number, step: number;
      const o = offs[qi];
      if (o) [st, step] = o;
      else {
        if (okI.length) { st = interp(qi, okI, okI.map((i) => offs[i]![0])); step = interp(qi, okI, okI.map((i) => offs[i]![1])); }
        else { st = fits[0][0]; step = sp; }
        // a bubble may be covered by correction tape: use the ones that agree with the neighbours
        const res: number[] = [];
        for (let i = 0; i < n; i++) {
          if (!(Math.abs(v[i] - vq) < pitch * 0.3 && u[i] > st - sp && u[i] < st + 5 * step)) continue;
          const j = Math.round((u[i] - st) / step);
          if (j >= 0 && j <= 4) res.push(u[i] - (st + step * j));
        }
        if (res.length >= 2 && Math.abs(median(res)) < step * 0.4) st += median(res);
      }
      let dens: number[] = [];
      for (let j = 0; j < 5; j++) {
        const uq = st + j * step;
        const x = uq * Ux + vq * Vx, y = uq * Uy + vq * Vy;
        const rr = sp * 0.28;
        const y0 = Math.trunc(y - rr), y1 = Math.trunc(y + rr) + 1, x0 = Math.trunc(x - rr * 0.6), x1 = Math.trunc(x + rr * 0.6) + 1;
        if (y0 < 0 || x0 < 0 || y1 > H || x1 > W) { dens.push(0); continue; }
        let c = 0, t = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { t++; if (mx[yy * W + xx] < 110) c++; }
        dens.push(t ? c / t : 0);
      }
      if (flipu) dens = dens.reverse();
      let k = 0;
      dens.forEach((d, i) => { if (d > dens[k]) k = i; });
      const second = [...dens].sort((a, c) => c - a)[1];
      answers.push(dens[k] > 0.15 && second < dens[k] * 0.5 ? k + 1 : second > 0.15 ? -1 : 0);
    });
  });
  return { answers: answers.slice(0, total), found: answers.filter((a) => a > 0).length };
}

/** Decode a photo (respecting its orientation) and read it. */
export async function scanAnswerPhoto(file: Blob, total: number): Promise<SheetResult> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { error: '사진을 열 수 없어요' };
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const data = ctx.getImageData(0, 0, w, h).data;
  await new Promise((r) => setTimeout(r, 0));
  return scanAnswerSheet({ width: w, height: h, data }, total);
}
