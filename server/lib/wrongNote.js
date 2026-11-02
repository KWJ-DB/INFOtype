// @ts-check
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

/**
 * 오답 노트: the questions a student got wrong, cut out of the original papers (as vector
 * graphics, so they print as sharp as the real paper) and laid out two columns per page
 * like a real 수능 문제지 — two questions a page (one per column), the rest of each column left for working —
 * one section per 과목, with the answers at the back.
 */

const FONT_DIR = new URL('../assets/fonts/', import.meta.url);
/** @type {Promise<[Uint8Array, Uint8Array]> | null} */
let fontBytes = null;
const fonts = () => (fontBytes ??= Promise.all([fs.readFile(fileURLToPath(new URL('Pretendard-Bold.note.ttf', FONT_DIR))), fs.readFile(fileURLToPath(new URL('Pretendard-Medium.note.ttf', FONT_DIR)))]).then(([a, b]) => [new Uint8Array(a), new Uint8Array(b)]));

/**
 * @typedef {{ page: number, x0: number, x1: number, top: number, bottom: number }} Seg
 * @typedef {{ kind: 'q' | 'g' | 'x', n: number, to?: number, page: number, col: number, y: number, h: number }} Point
 */

const FOOT = 112; // above the "n / N" page footer

/** Find every question ("15.") and passage set ("[1~3]") in a 평가원-style paper and the area each one covers. */
export async function locateQuestions(/** @type {Uint8Array} */ data) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: data.slice(), verbosity: 0 }).promise;
  /** @type {Point[]} */ const points = [];
  /** @type {{ w: number, h: number }[]} */ const sizes = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const [, , w, h] = page.view;
    sizes[p] = { w, h };
    const items = (await page.getTextContent()).items.map((/** @type {any} */ i) => ({ s: String(i.str).trim(), x: i.transform[4], y: i.transform[5], h: i.height }));
    const mid = w / 2;
    for (const it of items) {
      const col = it.x < mid ? 0 : 1;
      // Section labels ("5지선다형", "단답형") end the question above them.
      if (/(선\s*다\s*형|단\s*답\s*형|확인\s*사항)/.test(it.s) && it.y > FOOT && it.y < h - 120) { points.push({ kind: 'x', n: 0, page: p, col, y: it.y, h: it.h + 16 }); continue; }
      const lead = col === 0 ? it.x < 110 : it.x > mid && it.x < mid + 40;
      if (!lead) continue;
      const q = /^(\d{1,2})\.$/.exec(it.s);
      if (q && it.y > FOOT && it.y < h - 120) { points.push({ kind: 'q', n: Number(q[1]), page: p, col, y: it.y, h: it.h }); continue; }
      // A passage set "[a~b]": two small numbers on one line, the second ~18pt to the right.
      const a = /^(\d{1,2})$/.exec(it.s);
      if (a && it.y > FOOT && it.y < h - 120) {
        const b = items.find((o) => o !== it && /^\d{1,2}$/.test(o.s) && Math.abs(o.y - it.y) < 1.5 && o.x - it.x > 10 && o.x - it.x < 30);
        if (b && Number(b.s) > Number(a[1])) points.push({ kind: 'g', n: Number(a[1]), to: Number(b.s), page: p, col, y: it.y, h: it.h });
      }
    }
    page.cleanup();
  }
  await doc.destroy().catch(() => undefined);
  points.sort((a, b) => a.page - b.page || a.col - b.col || b.y - a.y);
  // Column box for a page: left margin taken from where question numbers start (≈88pt on 평가원 papers).
  const box = (/** @type {number} */ page, /** @type {number} */ col) => {
    const { w, h } = sizes[page];
    const margin = 70;
    return { x0: col === 0 ? margin : w / 2 + 2, x1: col === 0 ? w / 2 - 2 : w - margin, top: page === 1 ? h - 230 : h - 140 };
  };
  /** The area from one point down to the next one, possibly running over into later columns. */
  const area = (/** @type {number} */ i) => {
    const p = points[i], next = points[i + 1];
    const oneColumn = p.kind === 'q';
    /** @type {Seg[]} */ const segs = [];
    let page = p.page, col = p.col, top = p.y + p.h + 6;
    for (let guard = 0; guard < 6; guard++) {
      const b = box(page, col);
      const endsHere = next && next.page === page && next.col === col;
      segs.push({ page, x0: b.x0, x1: b.x1, top: Math.min(top, b.top + 20), bottom: endsHere ? next.y + next.h + 4 : FOOT });
      if (endsHere || !next || oneColumn) break;
      if (col === 0) col = 1; else { col = 0; page++; }
      if (page > p.page + 1 || !sizes[page]) break;
      top = box(page, col).top;
    }
    return segs;
  };
  // Papers hold several 형 (홀수형, 짝수형…): a new set starts whenever numbering goes back to 1.
  /** @type {{ q: Map<number, Seg[][]>, g: { from: number, to: number, segs: Seg[] }[] }[]} */ const sets = [];
  let last = Infinity;
  points.forEach((p, i) => {
    if (p.kind === 'q') {
      if (p.n === 1 && last > 1) sets.push({ q: new Map(), g: [] });
      if (!sets.length) sets.push({ q: new Map(), g: [] });
      const set = sets[sets.length - 1];
      set.q.set(p.n, [...(set.q.get(p.n) ?? []), area(i)]);
      last = p.n;
    } else if (p.kind === 'g') {
      if (p.n === 1 && last > 1) { sets.push({ q: new Map(), g: [] }); last = 0; }
      if (!sets.length) sets.push({ q: new Map(), g: [] });
      sets[sets.length - 1].g.push({ from: p.n, to: p.to ?? p.n, segs: area(i) });
    }
  });
  return sets;
}

/** Pick the right copy of a question: 홀수/짝수형 set, and the chosen 선택과목 when a number repeats. */
export function regionFor(/** @type {Awaited<ReturnType<typeof locateQuestions>>} */ sets, /** @type {number} */ q, /** @type {string} */ type, /** @type {number} */ elective) {
  const set = sets[type === '짝수' && sets.length > 1 ? 1 : 0];
  if (!set) return null;
  const copies = set.q.get(q);
  if (!copies?.length) return null;
  const segs = copies[Math.min(elective, copies.length - 1)];
  // The shared passage, when the question belongs to a "[a~b]" set (the copy nearest before it).
  const group = set.g.filter((g) => g.from <= q && q <= g.to && g.segs[0].page <= segs[0].page).pop();
  return { segs, passage: group?.segs ?? [] };
}

/**
 * @typedef {{ source: string, q: number, answer: number, mine: number, subject: string, group: string, paper: Uint8Array, regions: { segs: Seg[], passage: Seg[] }, slot?: number }} NoteItem
 */

/** Lay the wrong questions out like a real 문제지 (A3, two columns, 수능-style header), answers at the back. */
export async function buildWrongNote(/** @type {NoteItem[]} */ items, /** @type {string} */ owner, withAnswers = true) {
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  const [boldBytes, medBytes] = await fonts();
  const bold = await out.embedFont(boldBytes, { subset: false });
  const med = await out.embedFont(medBytes, { subset: false });
  const W = 842, H = 1191, M = 70, MID = W / 2, TOP_FIRST = H - 250, TOP = H - 120, BOTTOM = 112;
  const ink = rgb(0, 0, 0), grey = rgb(0.38, 0.38, 0.38), blue = rgb(0.16, 0.36, 0.86);
  /** @type {Map<Uint8Array, PDFDocument>} */ const sources = new Map();
  const srcDoc = async (/** @type {Uint8Array} */ bytes) => {
    let d = sources.get(bytes);
    if (!d) { d = await PDFDocument.load(bytes, { ignoreEncryption: true }); sources.set(bytes, d); }
    return d;
  };
  const centre = (/** @type {any} */ page, /** @type {string} */ text, /** @type {any} */ font, /** @type {number} */ size, /** @type {number} */ y, x = W / 2, color = ink) => page.drawText(text, { x: x - font.widthOfTextAtSize(text, size) / 2, y, size, font, color });
  /** @type {any[]} */ const pages = [];
  const groups = [...new Set(items.map((i) => i.group))];
  for (const group of groups) {
    const list = items.filter((i) => i.group === group);
    let page = /** @type {any} */ (null), col = 0, y = 0, colTop = 0, first = true;
    const newPage = () => {
      page = out.addPage([W, H]);
      pages.push({ page, group });
      col = 0;
      if (first) {
        centre(page, `${owner ? `${owner} · ` : ''}오답 모음 문제지`, med, 17, H - 92);
        centre(page, `${group} 영역`, bold, 46, H - 160);
        // 교시 oval and the big page number, like the real paper
        page.drawEllipse({ x: M + 52, y: H - 146, xScale: 48, yScale: 18, borderColor: ink, borderWidth: 1.4 });
        centre(page, '오답 노트', bold, 15, H - 151, M + 52);
        page.drawLine({ start: { x: M, y: H - 200 }, end: { x: W - M, y: H - 200 }, thickness: 2.2, color: ink });
        page.drawLine({ start: { x: M, y: H - 205 }, end: { x: W - M, y: H - 205 }, thickness: 0.7, color: ink });
        y = TOP_FIRST;
      } else {
        page.drawLine({ start: { x: M, y: H - 92 }, end: { x: W - M, y: H - 92 }, thickness: 1.6, color: ink });
        centre(page, `${group} 영역`, bold, 17, H - 82, W / 2);
        y = TOP;
      }
      page.drawLine({ start: { x: MID, y: BOTTOM - 6 }, end: { x: MID, y: (first ? H - 215 : H - 100) }, thickness: 0.6, color: ink });
      colTop = y;
      first = false;
    };
    newPage();
    for (const it of list) {
      const d = await srcDoc(it.paper);
      const parts = [...it.regions.passage, ...it.regions.segs];
      /** @type {{ emb: any, w: number, h: number }[]} */ const pieces = [];
      for (const s of parts) {
        const src = d.getPage(s.page - 1);
        const emb = await out.embedPage(src, { left: s.x0, right: s.x1, bottom: s.bottom, top: s.top });
        pieces.push({ emb, w: s.x1 - s.x0, h: s.top - s.bottom });
      }
      const colW = MID - M - 14;
      const label = it.slot ? `${it.slot}번  ·  ${it.source} ${it.q}번` : `${it.source} ${it.q}번`;
      // Each piece goes where it fits: next column / page when the column runs out.
      let labelled = false;
      for (const piece of pieces) {
        const scale = Math.min(1, colW / piece.w, (TOP - BOTTOM - 40) / piece.h);
        const ph = piece.h * scale;
        const need = ph + (labelled ? 0 : 26);
        if (y - need < BOTTOM && y < colTop - 1) {
          if (col === 0) { col = 1; y = colTop; } else newPage();
        }
        const x = col === 0 ? M : MID + 14;
        if (!labelled) {
          page.drawRectangle({ x, y: y - 17, width: med.widthOfTextAtSize(label, 10.5) + 14, height: 17, color: rgb(0.93, 0.95, 1) });
          page.drawText(label, { x: x + 7, y: y - 12.5, size: 10.5, font: med, color: blue });
          y -= 26;
          labelled = true;
        }
        page.drawPage(piece.emb, { x, y: y - ph, xScale: scale, yScale: scale });
        y -= ph + 4;
      }
      // 한 쪽에 두 문제: 문제마다 한 단을 쓰고, 그 아래는 전부 풀이 공간.
      const x = col === 0 ? M : MID + 14;
      if (y - 40 > BOTTOM) {
        page.drawLine({ start: { x, y: y - 10 }, end: { x: x + colW, y: y - 10 }, thickness: 0.5, color: rgb(0.75, 0.75, 0.75), dashArray: [3, 3] });
        page.drawText('풀이', { x, y: y - 26, size: 9.5, font: med, color: rgb(0.6, 0.6, 0.6) });
      }
      if (it !== list[list.length - 1]) { if (col === 0) { col = 1; y = colTop; } else newPage(); }
    }
  }
  // Answers at the back (not on a sheet that will be graded with the OMR card).
  if (withAnswers) {
  let ap = out.addPage([W, H]);
  pages.push({ page: ap, group: '' });
  centre(ap, '오답 노트 정답', bold, 30, H - 120);
  ap.drawLine({ start: { x: M, y: H - 145 }, end: { x: W - M, y: H - 145 }, thickness: 1.6, color: ink });
  let ay = H - 180, acol = 0;
  const circled = (/** @type {number} */ n) => String(n);
  for (const it of items) {
    if (ay < BOTTOM + 10) { if (acol === 0) { acol = 1; ay = H - 180; } else { ap = out.addPage([W, H]); pages.push({ page: ap, group: '' }); ay = H - 120; acol = 0; } }
    const x = acol === 0 ? M : MID + 14;
    ap.drawText(`${it.group} · ${it.source} ${it.q}번`, { x, y: ay, size: 11.5, font: med, color: ink });
    ap.drawText(`정답 ${circled(it.answer)}`, { x: x + 255, y: ay, size: 11.5, font: bold, color: blue });
    ap.drawText(`내 답 ${it.mine ? circled(it.mine) : '-'}`, { x: x + 315, y: ay, size: 10, font: med, color: grey });
    ay -= 22;
  }
  }
  // Footer "n / N" box on every page, like the paper.
  const total = pages.length;
  pages.forEach(({ page: p }, i) => {
    const t = `${i + 1} / ${total}`;
    const tw = med.widthOfTextAtSize(t, 11);
    p.drawRectangle({ x: W / 2 - tw / 2 - 10, y: 80, width: tw + 20, height: 20, borderColor: ink, borderWidth: 0.8 });
    p.drawText(t, { x: W / 2 - tw / 2, y: 86, size: 11, font: med, color: ink });
  });
  return Buffer.from(await out.save());
}

/** One question (with its passage) as a small one-page PDF, for viewing in the app. */
export async function questionPdf(/** @type {Uint8Array} */ paper, /** @type {{ segs: Seg[], passage: Seg[] }} */ regions) {
  const src = await PDFDocument.load(paper, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const parts = [...regions.passage, ...regions.segs];
  const pad = 10;
  const width = Math.max(...parts.map((s) => s.x1 - s.x0)) + pad * 2;
  const height = parts.reduce((n, s) => n + (s.top - s.bottom) + 6, 0) + pad * 2;
  const page = out.addPage([width, height]);
  let y = height - pad;
  for (const s of parts) {
    const emb = await out.embedPage(src.getPage(s.page - 1), { left: s.x0, right: s.x1, bottom: s.bottom, top: s.top });
    const h = s.top - s.bottom;
    page.drawPage(emb, { x: pad, y: y - h });
    y -= h + 6;
  }
  return Buffer.from(await out.save());
}
