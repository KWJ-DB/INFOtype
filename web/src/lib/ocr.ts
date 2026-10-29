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
