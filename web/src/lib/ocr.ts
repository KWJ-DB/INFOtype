import type { Worker } from 'tesseract.js';

/**
 * Reads the text on a photo of a page (Tesseract, Korean), for finding a printout that has no label.
 * The recogniser (~5 MB) is served by the site itself and downloaded only the first time it is used.
 */
let worker: Promise<Worker> | null = null;

function getWorker() {
  worker ??= import('tesseract.js').then(({ createWorker }) => createWorker('kor', 1, {
    workerPath: '/ocr/worker.min.js',
    corePath: '/ocr',
    langPath: '/ocr',
    gzip: true,
    workerBlobURL: false,
  })).catch((e) => { worker = null; throw e; });
  return worker;
}

/** Downscale so a phone photo reads in a second or two. */
function toCanvas(source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const c = document.createElement('canvas');
  c.width = Math.round(width * scale);
  c.height = Math.round(height * scale);
  const ctx = c.getContext('2d')!;
  ctx.filter = 'grayscale(1) contrast(1.3)';
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

/** Only letters and digits survive; that is all the matching uses. */
const clean = (t: string) => t.replace(/[^가-힣a-zA-Z0-9\n ]+/g, ' ').replace(/[ \t]+/g, ' ').trim().slice(0, 2000);

export async function readText(image: File | HTMLVideoElement): Promise<string> {
  let canvas: HTMLCanvasElement;
  if (image instanceof HTMLVideoElement) {
    if (!image.videoWidth) throw new Error('카메라가 아직 준비되지 않았어요.');
    canvas = toCanvas(image, image.videoWidth, image.videoHeight);
  } else {
    const bmp = await createImageBitmap(image);
    try { canvas = toCanvas(bmp, bmp.width, bmp.height); } finally { bmp.close(); }
  }
  const w = await getWorker();
  const { data } = await w.recognize(canvas);
  return clean(data.text);
}

/* Bookshelf: many spines in one photo ------------------------------------------------------------ */

let vertWorker: Promise<Worker> | null = null;
/** Korean written top-to-bottom (upright letters down a spine) needs its own model (~0.6 MB). */
function getVertWorker() {
  vertWorker ??= import('tesseract.js').then(async ({ createWorker }) => {
    const w = await createWorker('kor_vert', 1, { workerPath: '/ocr/worker.min.js', corePath: '/ocr', langPath: '/ocr', gzip: true, workerBlobURL: false });
    await w.setParameters({ tessedit_pageseg_mode: '5' as never }); // a single block of vertical text
    return w;
  }).catch((e) => { vertWorker = null; throw e; });
  return vertWorker;
}

/**
 * Where the spines are: each book is one colour band, so the gaps are where the average colour of the columns
 * (taken over the middle of the picture, so titles barely count) changes sharply.
 * Returns [left, right] pixel columns of each spine (or the whole picture when it is one book up close).
 */
export function findSpines(c: HTMLCanvasElement): [number, number][] {
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const { width: W, height: H } = c;
  const px = ctx.getImageData(0, 0, W, H).data;
  const y0 = Math.floor(H * 0.15), y1 = Math.floor(H * 0.85), step = Math.max(1, Math.floor((y1 - y0) / 160));
  // The middle value of each column (not the average), so the letters on a spine do not count as its colour.
  const med = (a: number[]) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  const col = Array.from({ length: W }, (_, x) => {
    const r: number[] = [], g: number[] = [], b: number[] = [];
    for (let y = y0; y < y1; y += step) { const i = (y * W + x) * 4; r.push(px[i]); g.push(px[i + 1]); b.push(px[i + 2]); }
    return [med(r), med(g), med(b)];
  });
  const k = Math.max(2, Math.floor(W / 200));
  const avg = (a: number, b: number) => { const s = [0, 0, 0]; for (let x = a; x < b; x++) for (let j = 0; j < 3; j++) s[j] += col[x][j]; return s.map((v) => v / (b - a)); };
  const diff = new Float32Array(W);
  for (let x = k; x < W - k; x++) {
    const L = avg(x - k, x), R = avg(x, x + k);
    diff[x] = Math.hypot(L[0] - R[0], L[1] - R[1], L[2] - R[2]);
  }
  const mean = diff.reduce((a, b) => a + b, 0) / W;
  const sd = Math.sqrt(diff.reduce((a, b) => a + (b - mean) ** 2, 0) / W);
  const minGap = Math.max(8, Math.floor(W * 0.03));
  const cuts = [0];
  for (let x = k; x < W - k; x++) {
    const peak = diff[x] >= diff[x - 1] && diff[x] >= diff[x + 1];
    if (!peak || diff[x] < Math.max(25, mean + 1.5 * sd)) continue;
    if (x - cuts[cuts.length - 1] < minGap) { if (cuts.length > 1 && diff[x] > diff[cuts[cuts.length - 1]]) cuts[cuts.length - 1] = x; continue; }
    cuts.push(x);
  }
  cuts.push(W - 1);
  const spines: [number, number][] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    // Trim the edge itself off each side.
    const a = cuts[i] + k, b = cuts[i + 1] - k;
    if (b - a >= W * 0.03 && b - a <= W * 0.4) spines.push([a, b]);
  }
  return spines.length ? spines.slice(0, 14) : [[0, W]];
}

/** The photo in colour (for finding spines), at most 1600 px. */
function toColorCanvas(source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const c = document.createElement('canvas');
  c.width = Math.round(width * scale);
  c.height = Math.round(height * scale);
  c.getContext('2d')!.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

function crop(src: HTMLCanvasElement, x0: number, x1: number, turn: 0 | 90 | 270) {
  const w = x1 - x0, h = src.height;
  const c = document.createElement('canvas');
  c.width = turn ? h : w;
  c.height = turn ? w : h;
  const ctx = c.getContext('2d')!;
  if (turn === 90) { ctx.translate(h, 0); ctx.rotate(Math.PI / 2); }
  if (turn === 270) { ctx.translate(0, w); ctx.rotate(-Math.PI / 2); }
  ctx.drawImage(src, x0, 0, w, h, 0, 0, w, h);
  return c;
}

/**
 * Reads the titles on a photo of a shelf: each spine is read sideways both ways (titles printed along the spine)
 * and top-to-bottom (letters stacked down the spine). One text per spine, for matching against book names.
 */
export async function readShelf(image: File, onProgress?: (done: number, total: number) => void): Promise<string[]> {
  const bmp = await createImageBitmap(image);
  let color: HTMLCanvasElement;
  try { color = toColorCanvas(bmp, bmp.width, bmp.height); } finally { bmp.close(); }
  const spines = findSpines(color);
  const [w, v] = await Promise.all([getWorker(), getVertWorker()]);
  await w.setParameters({ tessedit_pageseg_mode: '7' as never }); // one line of text
  const out: string[] = [];
  try {
    for (const [i, [a, b]] of spines.entries()) {
      onProgress?.(i, spines.length);
      // Read in colour: light letters on a dark spine come out better than after turning it grey.
      const texts = await Promise.all([
        w.recognize(crop(color, a, b, 90)).then((r) => r.data.text),
        w.recognize(crop(color, a, b, 270)).then((r) => r.data.text),
      ]);
      texts.push((await v.recognize(crop(color, a, b, 0))).data.text);
      out.push(clean(texts.join('\n')));
    }
  } finally {
    await w.setParameters({ tessedit_pageseg_mode: '6' as never });
  }
  onProgress?.(spines.length, spines.length);
  return out.filter((t) => t.replace(/\s/g, '').length >= 2);
}
