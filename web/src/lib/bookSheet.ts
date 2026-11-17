import jsQR from 'jsqr';
import { measureLayout, readCard, toAnswers } from './omrScan';
import { scanAnswerPhoto } from './suneungScan';
import { get } from './api';

/** The book a sheet's QR code belongs to (someone else's book comes into my account with its answers). */
const sheetBooks = new Map<string, Promise<{ id: string; title: string } | null>>();
export function bookForSheet(code: string) {
  let p = sheetBooks.get(code);
  if (!p) {
    p = get<{ id: string; title: string }>(`/api/materials/sheet/${encodeURIComponent(code)}`).catch(() => { sheetBooks.delete(code); return null; });
    sheetBooks.set(code, p);
  }
  return p;
}

/** The address printed as a QR on a book's answer sheet: opening it shows that book's grading. */
export const bookSheetUrl = (code: string) => `${window.location.origin}/materials?omr=${encodeURIComponent(code)}`;
export const codeFromSheet = (text: string | null) => {
  if (!text) return null;
  try { return new URL(text).searchParams.get('omr'); } catch { return null; }
};

/** Find the QR on a photo (tries the whole picture, then larger looks at each part). */
export async function readSheetQr(file: Blob): Promise<string | null> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  const tryAt = (sx: number, sy: number, sw: number, sh: number, max: number) => {
    const s = Math.min(1, max / Math.max(sw, sh));
    const w = Math.round(sw * s), h = Math.round(sh * s);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
    return jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' })?.data ?? null;
  };
  const W = bmp.width, H = bmp.height;
  let text = tryAt(0, 0, W, H, 1800);
  for (let i = 0; !text && i < 4; i++) {
    const x = (i % 2) * W / 2, y = Math.floor(i / 2) * H / 2;
    text = tryAt(x, y, W / 2, H / 2, 1800);
  }
  bmp.close?.();
  return text;
}

export type SheetRead = { answers: number[]; round: number | null; code: string | null; own: boolean; name?: string } | { error: string };

/**
 * Read a photographed answer sheet: this site's printed sheet first (exact, with the 회차 marked and the book's QR),
 * then any 수능형 sheet.
 */
export async function readAnswerSheet(file: Blob, total: number, holder: HTMLElement | null, opts: { qr?: boolean; ownOnly?: boolean } = {}): Promise<SheetRead> {
  const code = opts.qr === false ? null : await readSheetQr(file).then(codeFromSheet).catch(() => null);
  if (holder) {
    const r = await readCard(file, measureLayout(holder)).catch(() => null);
    if (r && r.ok) {
      const { answers } = toAnswers(r.marks);
      // 회차: a tens row and a units row
      const one = (c: number) => { const v = r.marks.get(`r:${c}`) ?? []; return v.length === 1 ? v[0] : null; };
      const t = one(0), u = one(1);
      const round = t == null && u == null ? null : (t ?? 0) * 10 + (u ?? 0);
      // 성명: three letters, each 초성 + 중성 (+ 종성)
      let name = '';
      for (let k = 0; k < 3; k++) {
        const c = r.marks.get(`n:${k}:c`) ?? [], v = r.marks.get(`n:${k}:v`) ?? [], f = r.marks.get(`n:${k}:f`) ?? [];
        if (c.length !== 1 || v.length !== 1 || f.length > 1) continue;
        name += String.fromCharCode(0xac00 + (c[0] * 21 + v[0]) * 28 + (f[0] ?? 0));
      }
      const doubled = new Set<number>();
      for (const [k, v] of r.marks) { const [s, q] = k.split(':'); if (s === '0' && v.length > 1) doubled.add(Number(q)); }
      return { answers: Array.from({ length: total }, (_, i) => (doubled.has(i + 1) ? -1 : answers[i + 1] ?? 0)), round, code, own: true, name };
    }
  }
  if (opts.ownOnly) return { error: '답안지를 찾는 중' };
  const s = await scanAnswerPhoto(file, total).catch(() => ({ error: '사진을 읽지 못했어요' }));
  if ('error' in s) return s;
  return { answers: s.answers, round: null, code, own: false };
}
