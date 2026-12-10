// @ts-check
import { fileURLToPath } from 'node:url';

const FONT_DIR = fileURLToPath(new URL('../assets/fonts/', import.meta.url));
const W = 600;
const PAD = 36;
const C = { bg: '#0d0e12', card: '#1a1c23', text: '#f2f2f7', dim: '#8e8e93', now: '#30d158', next: '#64d2ff', meal: '#ffd60a', task: '#ff9f0a', event: '#bf5af2' };

const esc = (/** @type {string} */ t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c);
/** Rough text width in px: Hangul/CJK take a full em, Latin and digits about half. */
const width = (/** @type {string} */ t, /** @type {number} */ size) => [...t].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? size : size * 0.56), 0);

/** Break text into lines that fit `max` px; the last line is cut with an ellipsis when it runs over `maxLines`. */
function wrap(/** @type {string} */ text, /** @type {number} */ size, /** @type {number} */ max, /** @type {number} */ maxLines) {
  /** @type {string[]} */
  const lines = [];
  let line = '';
  // Break at spaces so a menu item or a word stays whole; a single word wider than the line is cut by character.
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (width(next, size) <= max) { line = next; continue; }
    if (line) lines.push(line);
    line = '';
    for (const ch of word) {
      if (width(line + ch, size) > max) { lines.push(line); line = ch; } else line += ch;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last && width(`${last}…`, size) > max) last = last.slice(0, -1);
    kept[maxLines - 1] = `${last}…`;
    return kept;
  }
  return lines;
}

/**
 * @param {{ date: string, time: string, current: null | { title: string, start: string, end: string, minutesLeft: number, progress: number },
 *   upcoming: { title: string, start: string }[], lunch: string[], tasks: string[], events: string[] }} d
 */
export function widgetSvg(d) {
  /** @type {string[]} */
  const out = [];
  let y = 0;
  const text = (/** @type {string} */ s, /** @type {number} */ x, /** @type {number} */ size, /** @type {string} */ fill, weight = 500) => {
    out.push(`<text x="${x}" y="${y}" font-family="Pretendard" font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(s)}</text>`);
  };
  const [, mm, dd] = d.date.split('-');
  const dow = ['일', '월', '화', '수', '목', '금', '토'][new Date(`${d.date}T12:00:00+09:00`).getDay()];
  y = 62;
  text(`${Number(mm)}/${Number(dd)} ${dow}요일`, PAD, 26, C.dim, 500);
  out.push(`<text x="${W - PAD}" y="${y}" text-anchor="end" font-family="Pretendard" font-size="26" font-weight="700" fill="${C.text}">${d.time}</text>`);

  // Now: the lesson or event in progress, with a bar for how far along it is.
  y += 78;
  if (d.current) {
    const title = wrap(d.current.title, 52, W - PAD * 2, 1)[0];
    text(title, PAD, 52, C.now, 700);
    y += 40;
    text(`${d.current.minutesLeft}분 남음 · ${d.current.start}–${d.current.end}`, PAD, 26, C.dim, 500);
    y += 26;
    out.push(`<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="10" rx="5" fill="${C.card}"/>`);
    out.push(`<rect x="${PAD}" y="${y}" width="${Math.max(10, (W - PAD * 2) * d.current.progress)}" height="10" rx="5" fill="${C.now}"/>`);
    y += 22;
  } else {
    text('지금은 빈 시간', PAD, 44, C.dim, 700);
    y += 12;
  }

  // Next up
  y += 44;
  if (!d.upcoming.length) text('오늘 남은 일정이 없어요', PAD, 28, C.dim, 500);
  for (const [i, b] of d.upcoming.slice(0, 3).entries()) {
    text(b.start, PAD, 30, i === 0 ? C.next : C.dim, 700);
    text(wrap(b.title, 30, W - PAD * 2 - 110, 1)[0], PAD + 110, 30, i === 0 ? C.text : '#d1d1d6', i === 0 ? 700 : 500);
    y += 46;
  }

  /** @param {string} label @param {string} body @param {string} color @param {number} lines */
  const card = (label, body, color, lines) => {
    const rows = wrap(body, 25, W - PAD * 2 - 32 - 74, lines);
    const h = 28 + Math.max(1, rows.length) * 34;
    y += 8;
    out.push(`<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="${h}" rx="18" fill="${C.card}"/>`);
    out.push(`<rect x="${PAD}" y="${y}" width="6" height="${h}" rx="3" fill="${color}"/>`);
    const top = y + 40;
    out.push(`<text x="${PAD + 24}" y="${top}" font-family="Pretendard" font-size="23" font-weight="700" fill="${color}">${esc(label)}</text>`);
    rows.forEach((r, i) => out.push(`<text x="${PAD + 24 + 74}" y="${top + i * 34}" font-family="Pretendard" font-size="25" font-weight="500" fill="${C.text}">${esc(r)}</text>`));
    y += h + 14;
  };
  y += 6;
  if (d.lunch.length) card('급식', d.lunch.join(', '), C.meal, 3);
  if (d.tasks.length) card('할 일', `${d.tasks.length}개 · ${d.tasks.slice(0, 2).join(', ')}`, C.task, 2);
  for (const e of d.events.slice(0, 2)) card('학교', e, C.event, 1);

  const height = Math.max(y + 24, 560);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}"><rect width="${W}" height="${height}" fill="${C.bg}"/>${out.join('')}</svg>`;
}

/** @returns {Promise<Buffer>} */
export async function renderWidget(/** @type {Parameters<typeof widgetSvg>[0]} */ data) {
  // This native renderer is used by the Node deployment only. Cloudflare Workers
  // return the same vector artwork as SVG and do not bundle a native binary.
  const rendererPackage = '@resvg/resvg-js';
  const { Resvg } = await import(rendererPackage);
  const resvg = new Resvg(widgetSvg(data), {
    fitTo: { mode: 'width', value: W },
    font: { fontFiles: [`${FONT_DIR}Pretendard-Bold.otf`, `${FONT_DIR}Pretendard-Medium.otf`], loadSystemFonts: false, defaultFontFamily: 'Pretendard' },
  });
  return resvg.render().asPng();
}
