/** Read a photographed answer card: find its four corner squares, map the printed bubble positions onto the photo, see which are filled. */
export type Bubble = { k: string; v: number; x: number; y: number };
export type Layout = { bubbles: Bubble[]; regs: { x: number; y: number }[]; ink: [number, number, number]; bars?: { x: number; y: number }[] };

const SHEET_W = 297;

/** Where everything sits on the printed card, in millimetres, measured from the rendered card itself. */
export function measureLayout(sheet: HTMLElement): Layout {
  const box = sheet.getBoundingClientRect();
  const mm = box.width / SHEET_W;
  const at = (e: Element) => { const r = e.getBoundingClientRect(); return { x: (r.left + r.width / 2 - box.left) / mm, y: (r.top + r.height / 2 - box.top) / mm }; };
  const bubbles = [...sheet.querySelectorAll<HTMLElement>('.ob[data-k]')].map((e) => ({ k: e.dataset.k!, v: Number(e.dataset.v), ...at(e) }));
  const order = ['tl', 'tr', 'bl', 'br'];
  const regs = order.map((o) => at(sheet.querySelector(`.om-reg.${o}`)!));
  const hex = getComputedStyle(sheet).getPropertyValue('--oc').trim().replace('#', '');
  const ink: [number, number, number] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0) as [number, number, number];
  // the black bars along the top edge tell which way up the card was photographed
  const bars = [...sheet.querySelectorAll('.om-marks.top u')].map(at);
  return { bubbles, regs, ink, bars };
}

type Pt = { x: number; y: number };
/** 3×3 projective transform from 4 point pairs (mm → pixels). */
function homography(src: Pt[], dst: Pt[]): number[] | null {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-9) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return [...A.map((row, i) => row[8] / row[i]), 1];
}
const project = (h: number[], p: Pt): Pt => { const w = h[6] * p.x + h[7] * p.y + 1; return { x: (h[0] * p.x + h[1] * p.y + h[2]) / w, y: (h[3] * p.x + h[4] * p.y + h[5]) / w }; };

type Sq = { x: number; y: number; w: number; h: number; area: number };
/** Dark, square-ish blobs (the corner squares are solid black; ink and print stay bright in the brightest channel). */
function findSquares(v: Uint8Array, W: number, H: number): Sq[] {
  const integral = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += v[y * W + x]; integral[(y + 1) * (W + 1) + x + 1] = integral[y * (W + 1) + x + 1] + row; } }
  const r = Math.max(12, Math.round(Math.min(W, H) / 40));
  const dark = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    const sum = integral[y1 * (W + 1) + x1] - integral[y0 * (W + 1) + x1] - integral[y1 * (W + 1) + x0] + integral[y0 * (W + 1) + x0];
    const mean = sum / ((x1 - x0) * (y1 - y0));
    if (v[y * W + x] < mean * 0.62 && v[y * W + x] < 120) dark[y * W + x] = 1;
  }
  const seen = new Uint8Array(W * H);
  const out: Sq[] = [];
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (!dark[i] || seen[i]) continue;
    let minX = W, maxX = 0, minY = H, maxY = 0, area = 0;
    stack.push(i); seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!; const px = p % W, py = (p / W) | 0;
      area++; if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py;
      for (const q of [p - 1, p + 1, p - W, p + W]) {
        if (q < 0 || q >= W * H || seen[q] || !dark[q]) continue;
        if ((q === p - 1 && px === 0) || (q === p + 1 && px === W - 1)) continue;
        seen[q] = 1; stack.push(q);
      }
    }
    const w = maxX - minX + 1, h = maxY - minY + 1;
    const lo = Math.max(8, Math.min(W, H) * 0.012), hi = Math.min(W, H) * 0.09;
    if (w < lo || h < lo || w > hi || h > hi) continue;
    if (w / h < 0.7 || w / h > 1.43 || area / (w * h) < 0.78) continue;
    out.push({ x: minX + w / 2, y: minY + h / 2, w, h, area });
  }
  return out;
}

export type ScanResult = { ok: true; marks: Map<string, number[]>; preview: string } | { ok: false; reason: string };

/** Which option(s) are filled in each group (key → values), plus a picture with the reading drawn on it. */
export async function readCard(blob: Blob, layout: Layout): Promise<ScanResult> {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  const scale = Math.min(1, 1700 / Math.max(bmp.width, bmp.height));
  const W = Math.round(bmp.width * scale), H = Math.round(bmp.height * scale);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, W, H);
  const img = ctx.getImageData(0, 0, W, H).data;
  const vmax = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) vmax[i] = Math.max(img[i * 4], img[i * 4 + 1], img[i * 4 + 2]);
  const squares = findSquares(vmax, W, H);
  if (squares.length < 4) return { ok: false, reason: '답안지 네 모서리의 검은 네모를 찾지 못했어요. 종이 전체가 나오게, 밝은 곳에서 다시 찍어 주세요.' };
  const cx = squares.reduce((a, s) => a + s.x, 0) / squares.length, cy = squares.reduce((a, s) => a + s.y, 0) / squares.length;
  const pick = (sx: number, sy: number) => squares.filter((s) => Math.sign(s.x - cx) === sx && Math.sign(s.y - cy) === sy).sort((a, b) => Math.hypot(b.x - cx, b.y - cy) - Math.hypot(a.x - cx, a.y - cy))[0];
  const found = [pick(-1, -1), pick(1, -1), pick(-1, 1), pick(1, 1)];
  if (found.some((c) => !c)) return { ok: false, reason: '네 모서리가 모두 보이게 찍어 주세요.' };
  // The card may be photographed turned (portrait, or upside down): try each quarter turn and keep the one
  // whose top-edge bars land on dark ink.
  let corners = found;
  if (layout.bars?.length) {
    const ring = [found[0], found[1], found[3], found[2]]; // tl tr br bl, going round
    let best = Infinity;
    for (let k = 0; k < 4; k++) {
      const r = [0, 1, 2, 3].map((i) => ring[(i + k) % 4]);
      const cand = [r[0], r[1], r[3], r[2]];
      const h = homography(layout.regs, cand.map((c) => ({ x: c.x, y: c.y })));
      if (!h) continue;
      let sum = 0;
      for (const b of layout.bars) {
        const p = project(h, b);
        const x = Math.round(p.x), y = Math.round(p.y);
        sum += x >= 0 && y >= 0 && x < W && y < H ? vmax[y * W + x] : 255;
      }
      if (sum < best) { best = sum; corners = cand; }
    }
  }
  const sizes = corners.map((c) => c.w);
  if (Math.max(...sizes) / Math.min(...sizes) > 1.6) return { ok: false, reason: '모서리 네모 크기가 달라 보여요. 종이를 평평하게 두고 위에서 찍어 주세요.' };
  const H3 = homography(layout.regs, corners.map((c) => ({ x: c.x, y: c.y })));
  if (!H3) return { ok: false, reason: '답안지 위치를 계산하지 못했어요. 다시 찍어 주세요.' };
  const pxPerMm = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y) / Math.hypot(layout.regs[1].x - layout.regs[0].x, layout.regs[1].y - layout.regs[0].y);
  const ch = layout.ink.indexOf(Math.max(...layout.ink));
  const rad = Math.max(2, 1.25 * pxPerMm);
  const level = (b: Bubble) => {
    const c = project(H3, b);
    let sum = 0, n = 0;
    for (let dy = -rad; dy <= rad; dy += 1) for (let dx = -rad; dx <= rad; dx += 1) {
      if (dx * dx + dy * dy > rad * rad) continue;
      const x = Math.round(c.x + dx), y = Math.round(c.y + dy);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      sum += img[(y * W + x) * 4 + ch]; n++;
    }
    return { c, m: n ? sum / n : 255 };
  };
  const groups = new Map<string, { b: Bubble; m: number; c: Pt }[]>();
  for (const b of layout.bubbles) {
    const { c, m } = level(b);
    const key = b.k.split(':').slice(0, b.k.split(':').length).join(':');
    (groups.get(key) ?? groups.set(key, []).get(key)!).push({ b, m, c });
  }
  const marks = new Map<string, number[]>();
  const draw = ctx;
  draw.lineWidth = Math.max(2, pxPerMm * 0.5);
  for (const [key, list] of groups) {
    const sorted = list.map((x) => x.m).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const filled = list.filter((x) => x.m < med * 0.74 && x.m < med - 28);
    marks.set(key, filled.map((x) => x.b.v));
    for (const f of filled) { draw.strokeStyle = '#34c759'; draw.beginPath(); draw.arc(f.c.x, f.c.y, rad * 1.5, 0, Math.PI * 2); draw.stroke(); }
  }
  for (const c of corners) { draw.strokeStyle = '#2f6fec'; draw.strokeRect(c.x - c.w, c.y - c.h, c.w * 2, c.h * 2); }
  return { ok: true, marks, preview: cv.toDataURL('image/jpeg', 0.7) };
}

/** Turn the filled bubbles into answers: objective → 1..5 (0 blank/doubled), 단답형 → the 3-digit number. */
export function toAnswers(marks: Map<string, number[]>, sec = 0): { answers: Record<number, number>; doubled: number[] } {
  const answers: Record<number, number> = {};
  const doubled: number[] = [];
  const shortCols = new Map<number, (number | null)[]>();
  for (const [key, vals] of marks) {
    const parts = key.split(':').map(Number);
    if (parts[0] !== sec) continue;
    if (parts.length === 3) {
      const cols = shortCols.get(parts[1]) ?? [null, null, null];
      cols[parts[2]] = vals.length === 1 ? vals[0] : null;
      shortCols.set(parts[1], cols);
    } else if (vals.length === 1) answers[parts[1]] = vals[0];
    else { answers[parts[1]] = 0; if (vals.length > 1) doubled.push(parts[1]); }
  }
  for (const [q, cols] of shortCols) answers[q] = cols.every((c) => c == null) ? 0 : (cols[0] ?? 0) * 100 + (cols[1] ?? 0) * 10 + (cols[2] ?? 0);
  return { answers, doubled };
}
