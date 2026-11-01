// @ts-check
import { createRequire } from 'node:module';

/**
 * Read an official 정답표 PDF into { 홀수: columns, 짝수: columns }. Each column is { from, map: { 번호: 정답 } }, found by
 * grouping the (번호, 정답, 배점) triples of a table row by where the 번호 sits on the page.
 */
const CIRCLED = '①②③④⑤';

/** @param {Uint8Array} data */
export async function parseKeyPdf(data) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise;
  /** @type {{ type: string, columns: { x: number, map: Record<number, number> }[] }[]} */
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    /** @type {{ s: string, x: number, y: number }[]} */
    const items = content.items.filter((/** @type {any} */ i) => i.str.trim()).map((/** @type {any} */ i) => ({ s: i.str.trim(), x: i.transform[4], y: Math.round(i.transform[5]) }));
    const whole = items.map((i) => i.s).join(' ');
    const type = /짝수/.test(whole) ? '짝수' : /홀수/.test(whole) ? '홀수' : '공통';
    // Rows: items sharing a y (±2).
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    /** @type {{ s: string, x: number, y: number }[][]} */
    const rows = [];
    for (const it of items) {
      const last = rows[rows.length - 1];
      if (last && Math.abs(last[0].y - it.y) <= 2) last.push(it); else rows.push([it]);
    }
    /** @type {{ x: number, map: Record<number, number> }[]} */
    const cols = [];
    for (const row of rows) {
      row.sort((a, b) => a.x - b.x);
      for (let i = 0; i + 2 < row.length; i++) {
        const n = row[i].s, ans = row[i + 1].s, pts = row[i + 2].s;
        if (!/^\d{1,2}$/.test(n) || !/^[1-4]$/.test(pts) || !(CIRCLED.includes(ans) && ans.length === 1 || /^\d{1,3}$/.test(ans))) continue;
        const value = CIRCLED.includes(ans) && ans.length === 1 ? CIRCLED.indexOf(ans) + 1 : Number(ans);
        let col = cols.find((c) => Math.abs(c.x - row[i].x) < 14);
        if (!col) { col = { x: row[i].x, map: {} }; cols.push(col); }
        col.map[Number(n)] = value;
        i += 2;
      }
    }
    cols.sort((a, b) => a.x - b.x);
    if (cols.length) pages.push({ type, columns: cols });
  }
  await doc.destroy().catch(() => undefined);
  return pages;
}
