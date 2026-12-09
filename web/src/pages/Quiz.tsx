import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, FileText, Printer, Trash2 } from 'lucide-react';
import { get, post, del } from '../lib/api';
import { useToast } from '../components/ui';

type Q = { type: 'mc' | 'short' | 'essay'; q: string; svg?: string; choices?: string[]; answer: number | string; rubric?: string[]; points?: number; explain: string; concept: string };
type Block = { kind: 'heading' | 'blank' | 'table' | 'figure'; level?: number; text?: string; label?: string; hint?: string; lines?: number; headers?: string[]; rows?: string[][]; svg?: string; answer?: unknown };
type Page = { image: string; boxes: number[][]; board?: number[][] | null; frame?: string | null };
type Quiz = { id: string; type?: 'blank'; code?: string; pages?: Page[]; title: string; subject: string; concepts: string[]; summary?: string[]; questions: Q[]; blocks?: Block[]; created_at: string };
type Item = { id: string; title: string; subject: string; n: number; type?: string | null; created_at: string };
const MARK = ['①', '②', '③', '④', '⑤'];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const para = (s: string) => esc(s).replace(/\n/g, '<br>');

/** The print's barcode (Code 128) as SVG markup, the same kind as the 자료함 labels: scanned to start the test. */
async function barcodeSvg(code: string | undefined) {
  if (!code) return '';
  const { default: JsBarcode } = await import('jsbarcode');
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  JsBarcode(el, code, { format: 'CODE128', height: 40, width: 1.6, margin: 0, displayValue: false, background: '#ffffff', lineColor: '#000' });
  return `<div class="bc">${el.outerHTML}<span>${code}</span></div>`;
}
const BC_CSS = '.bc { display: inline-grid; justify-items: center; gap: 1px; } .bc svg { height: 11mm; width: auto; } .bc span { font: 700 7.5pt monospace; letter-spacing: .08em; }';

/** A window opened at once (still inside the tap), written when the barcode is ready. */
function openPrint(make: () => Promise<string>) {
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open(); w.document.write('<!doctype html><title>인쇄 준비</title>'); 
  void make().then((html) => { w.document.open(); w.document.write(html); w.document.close(); });
  return true;
}

/** A photo made small enough to send (long side 1600 px, JPEG). */
async function shrink(file: File): Promise<string> {
  const img = await createImageBitmap(file);
  const k = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, c.width, c.height);
  correct(g, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.86);
}

/**
 * 보정 for photos of a blackboard or of notes: each colour stretched between its 1st and 99th percentile (glare and
 * a grey board become clean dark and bright), a dark board's chalk lifted a little more, then a light sharpening so
 * thin strokes read clearly. Colours stay (coloured chalk carries meaning).
 */
function correct(g: CanvasRenderingContext2D, w: number, h: number) {
  const im = g.getImageData(0, 0, w, h), d = im.data;
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let lum = 0;
  for (let i = 0; i < d.length; i += 16) { hist[0][d[i]]++; hist[1][d[i + 1]]++; hist[2][d[i + 2]]++; lum += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; }
  const n = d.length / 16;
  const dark = lum / n < 110;
  const cut = (hs: Uint32Array, q: number) => { let a = 0; for (let v = 0; v < 256; v++) { a += hs[v]; if (a >= n * q) return v; } return 255; };
  const lut = hist.map((hs) => {
    const lo = cut(hs, 0.01), hi = Math.max(lo + 1, cut(hs, 0.99));
    const t = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) { const x = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); t[v] = Math.round(255 * (dark ? Math.pow(x, 0.8) : Math.pow(x, 1.15))); }
    return t;
  });
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[0][d[i]]; d[i + 1] = lut[1][d[i + 1]]; d[i + 2] = lut[2][d[i + 2]]; }
  // sharpen (3x3 unsharp), on a copy
  const src = new Uint8ClampedArray(d);
  const at = (x: number, y: number, ch: number) => src[(y * w + x) * 4 + ch];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) for (let ch = 0; ch < 3; ch++) {
    const v = 5 * at(x, y, ch) - at(x - 1, y, ch) - at(x + 1, y, ch) - at(x, y - 1, ch) - at(x, y + 1, ch);
    d[(y * w + x) * 4 + ch] = Math.round(at(x, y, ch) * 0.6 + Math.max(0, Math.min(255, v)) * 0.4);
  }
  g.putImageData(im, 0, 0);
}

/** How many choices share a line, as on the exam papers: short ones five across, longer ones in two or one column. */
const perRow = (cs: string[]) => { const m = Math.max(...cs.map((c) => c.length)); const t = cs.reduce((a, c) => a + c.length, 0); return t <= 22 && m <= 6 ? 5 : m <= 10 ? 3 : m <= 20 ? 2 : 1; };

/**
 * The test as its own A4 document laid out like the 평가원 모의고사 papers: the 교시 box, the subject in large type,
 * 성명·수험번호 boxes, a thick rule, two columns split by a line, bold numbers, [N점] at the end, choices across a line,
 * 명조 type, the page number at the foot; the answer key on its own pages.
 */
function printQuiz(z: Quiz, withKey: boolean) {
  return openPrint(async () => quizHtml(z, withKey, await barcodeSvg(z.code)));
}

function quizHtml(z: Quiz, withKey: boolean, bc: string) {
  const n = (i: number) => i + 1;
  const stem = (q: Q) => q.q.split(/\n\s*<보기>\s*\n/);
  const body = z.questions.map((q, i) => {
    const [top, bogi] = stem(q);
    const cs = q.choices ?? [];
    return `
    <section class="q ${q.type}">
      <p class="qt"><b class="no">${n(i)}.</b> ${para(top).replace(/&lt;(보기|보 기)&gt;/g, '<span class="nb">&lt;보기&gt;</span>')}${q.points && q.points >= 3 && q.type !== 'essay' ? ` <span class="pt">[${q.points}점]</span>` : ''}${q.type === 'essay' ? ` <span class="pt">[서술형 ${q.points ?? ''}점]</span>` : ''}</p>
      ${q.svg ? `<div class="fig">${q.svg}</div>` : ''}
      ${bogi ? `<div class="bogi"><i>&lt;보 기&gt;</i>${para(bogi)}</div>` : ''}
      ${q.type === 'mc' ? `<ol class="ch r${perRow(cs)}">${cs.map((c, k) => `<li><span>${MARK[k]}</span> ${para(c)}</li>`).join('')}</ol>` : ''}
      ${q.type === 'short' ? '<div class="ans">답 : <span></span></div>' : ''}
      ${q.type === 'essay' ? '<div class="box"></div>' : ''}
    </section>`;
  }).join('');
  const key = z.questions.map((q, i) => `
    <section class="k">
      <p><b>${n(i)}.</b> <b class="a">${q.type === 'mc' ? MARK[Number(q.answer) - 1] ?? esc(String(q.answer)) : para(String(q.answer))}</b>${q.concept ? ` <span class="c">${esc(q.concept)}</span>` : ''}</p>
      ${q.rubric?.length ? `<ul class="rb">${q.rubric.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
      <p class="ex">${para(q.explain)}</p>
    </section>`).join('');
  // 빠른 정답: ten to a row
  const rows = Array.from({ length: Math.ceil(z.questions.length / 10) }, (_, r) => z.questions.slice(r * 10, r * 10 + 10).map((q, k) => ({ q, i: r * 10 + k })));
  const grid = `<table class="fast">${rows.map((row) => `<tr>${row.map(({ i }) => `<th>${n(i)}</th>`).join('')}${'<th></th>'.repeat(10 - row.length)}</tr><tr>${row.map(({ q }) => `<td>${q.type === 'mc' ? MARK[Number(q.answer) - 1] ?? '' : q.type === 'short' ? '단답' : '서술'}</td>`).join('')}${'<td></td>'.repeat(10 - row.length)}</tr>`).join('')}</table>`;
  const total = z.questions.reduce((a, q) => a + (q.points ?? 0), 0);
  const year = new Date().getFullYear() + 1;
  // the 교시 and 영역 the subject sits in on the real papers
  const sj = z.subject || z.title;
  const area = /국어|문학|독서|언어|화법|작문|매체/.test(sj) ? ['1', '국어 영역'] : /수학|미적|확률|기하/.test(sj) ? ['2', '수학 영역'] : /영어/.test(sj) ? ['3', '영어 영역'] : /한국사/.test(sj) ? ['4', '한국사 영역']
    : /과학|물리|화학|생명|지구/.test(sj) ? ['4', '과학탐구 영역'] : /사회|지리|역사|윤리|정치|법|경제|문화/.test(sj) ? ['4', '사회탐구 영역'] : ['', '모의고사'];
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(z.title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Nanum+Myeongjo:wght@400;700;800&family=Noto+Serif+KR:wght@700;900&family=Noto+Sans+KR:wght@400;500;700;900&display=swap" rel="stylesheet">
  <style>
    /* 신명조 → 나눔명조 (body), 견명조 → Noto Serif KR 900 (영역 title), 견고딕 → Noto Sans KR 900 (numbers, labels) */
    @page { size: A4 portrait; margin: 15mm 13mm 17mm; @bottom-center { content: counter(page); font: 700 10pt 'Noto Sans KR', sans-serif; } }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { font-family: 'Nanum Myeongjo', 'AppleMyungjo', 'Batang', serif; color: #000; font-size: 10pt; line-height: 1.68; margin: 0; word-break: keep-all; letter-spacing: -.01em; }
    .sans { font-family: 'Noto Sans KR', 'Apple SD Gothic Neo', sans-serif; }
    .head { position: relative; padding-top: 1mm; }
    .yr { text-align: center; font: 500 9.5pt 'Noto Sans KR', sans-serif; letter-spacing: .04em; margin-bottom: 2mm; }
    .top { display: grid; grid-template-columns: 34mm 1fr 34mm; align-items: center; }
    .gyo { justify-self: start; border: 1.6px solid #000; border-radius: 3mm; padding: 1.2mm 4mm; font: 700 11pt 'Noto Sans KR', sans-serif; letter-spacing: .1em; }
    .area { text-align: center; font: 900 25pt 'Noto Serif KR', serif; letter-spacing: .28em; padding-left: .28em; line-height: 1.15; }
    .odd { justify-self: end; border: 1.6px solid #000; width: 18mm; height: 11mm; display: grid; place-items: center; font: 900 11pt 'Noto Sans KR', sans-serif; letter-spacing: .06em; }
    .mid { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 3mm; }
    .sub { border: 1.4px solid #000; border-radius: 2mm; padding: .8mm 5mm; font: 700 12pt 'Noto Sans KR', sans-serif; letter-spacing: .04em; }
    .who { display: flex; gap: 4mm; align-items: center; font: 500 9pt 'Noto Sans KR', sans-serif; }
    .who .f { display: flex; align-items: center; gap: 1.6mm; } .who .name { width: 22mm; height: 7mm; border: 1px solid #000; }
    .who .num { display: flex; } .who .num i { width: 4.2mm; height: 7mm; border: 1px solid #000; border-left: 0; } .who .num i:first-child { border-left: 1px solid #000; } .who .num b { width: 3mm; text-align: center; align-self: center; }
    .bcw { position: absolute; top: 0; left: 0; } .head { padding-top: 0; } .yr { min-height: 9mm; display: flex; align-items: flex-start; justify-content: center; }
    .rule { height: 0; border-top: 2.2px solid #000; margin: 2.4mm 0 .7mm; } .rule2 { height: 0; border-top: .6px solid #000; margin: 0 0 5mm; }
    .qs { column-count: 2; column-gap: 10mm; column-rule: .8px solid #000; }
    .q { break-inside: avoid; margin: 0 0 7.5mm; }
    .qt { margin: 0 0 2mm; text-align: justify; }
    .no { font: 900 10.5pt 'Noto Sans KR', sans-serif; margin-right: 1.2mm; }
    .pt { font: 700 9.5pt 'Noto Sans KR', sans-serif; white-space: nowrap; } .nb { white-space: nowrap; }
    .fig { margin: 2.5mm 0 3mm; text-align: center; } .fig svg { max-width: 92%; height: auto; max-height: 58mm; }
    .bogi { border: .9px solid #000; padding: 4.2mm 4mm 2.2mm; margin: 3.5mm 1mm 3mm; position: relative; line-height: 1.75; }
    .bogi i { position: absolute; top: -2.2mm; left: 50%; transform: translateX(-50%); background: #fff; padding: 0 2.5mm; font: 700 9pt 'Noto Sans KR', sans-serif; font-style: normal; letter-spacing: .5em; padding-left: 3em; }
    .ch { list-style: none; margin: 1.5mm 0 0; padding: 0 0 0 1mm; display: grid; gap: .6mm 2mm; }
    .ch.r5 { grid-template-columns: repeat(5, 1fr); } .ch.r5 li { white-space: nowrap; } .ch.r3 { grid-template-columns: repeat(3, 1fr); } .ch.r2 { grid-template-columns: repeat(2, 1fr); } .ch.r1 { grid-template-columns: 1fr; }
    .ch span { margin-right: .6mm; }
    .ans { margin: 3mm 0 0 1mm; font-family: 'Noto Sans KR', sans-serif; font-size: 9pt; } .ans span { display: inline-block; width: 68%; border-bottom: .8px solid #000; margin-left: 2mm; }
    .box { border: .9px solid #000; height: 52mm; margin: 2mm 0 0 1mm; }
    .check { break-inside: avoid; border: .9px solid #000; padding: 2.5mm 3.5mm; margin-top: 4mm; font: 500 8.8pt 'Noto Sans KR', sans-serif; line-height: 1.6; }
    .check b { font-weight: 900; }
    ${BC_CSS} .bc svg { height: 8mm; } .bc span { font-size: 6.5pt; }
    .key { break-before: page; }
    .key h2 { text-align: center; font: 900 16pt 'Noto Serif KR', serif; letter-spacing: .2em; margin: 0 0 1mm; }
    .key .meta { text-align: center; font: 500 9pt 'Noto Sans KR', sans-serif; margin: 0 0 4mm; }
    .fast { width: 100%; border-collapse: collapse; margin: 0 0 5mm; font: 500 9.5pt 'Noto Sans KR', sans-serif; text-align: center; table-layout: fixed; }
    .fast th, .fast td { border: .8px solid #000; padding: 1mm 0; } .fast th { background: #ececec; font-weight: 700; }
    .keys { column-count: 2; column-gap: 10mm; column-rule: .8px solid #000; } .k { break-inside: avoid; margin: 0 0 4mm; font-size: 9.3pt; line-height: 1.62; }
    .k p { margin: 0; } .k .a { font: 900 10pt 'Noto Sans KR', sans-serif; } .k .c { font: 500 8pt 'Noto Sans KR', sans-serif; color: #444; border: .6px solid #888; border-radius: 1mm; padding: 0 1.2mm; margin-left: 1mm; } .rb { margin: 1mm 0; padding-left: 5mm; }
    .sumh { margin-top: 6mm !important; } .sum { columns: 2; column-gap: 10mm; padding-left: 5mm; font-size: 9.3pt; } .sum li { break-inside: avoid; margin-bottom: 1mm; }
  </style></head><body>
    <div class="head">
      ${bc ? `<div class="bcw">${bc}</div>` : ''}
      <div class="yr">${year}학년도 개념 응용 모의평가 문제지</div>
      <div class="top">
        <div class="gyo">${area[0] ? `제 ${area[0]} 교시` : '모의평가'}</div>
        <div class="area">${esc(area[1])}</div>
        <div class="odd">홀수형</div>
      </div>
      <div class="mid">
        <div class="sub">${esc(z.subject || z.title)}</div>
        <div class="who"><div class="f">성명 <span class="name"></span></div><div class="f">수험 번호 <span class="num"><i></i><i></i><i></i><i></i><i></i><b>-</b><i></i><i></i><i></i></span></div></div>
      </div>
    </div>
    <div class="rule"></div><div class="rule2"></div>
    <div class="qs">${body}
      <div class="check"><b>* 확인 사항</b><br>○ 답안지의 해당란에 필요한 내용을 정확히 기입(표기)했는지 확인하시오.</div>
    </div>
    ${withKey ? `<div class="key"><h2>정답 및 해설</h2><p class="meta">${esc(z.title)} · ${z.questions.length}문항${total ? ` · ${total}점 만점` : ''}</p>${grid}<div class="keys">${key}</div>${z.summary?.length ? `<h2 class="sumh">암기 정리</h2><ul class="sum">${z.summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>` : ''}
    <script>document.fonts && document.fonts.ready.then(() => setTimeout(() => window.print(), 250)); if (!document.fonts) window.onload = () => setTimeout(() => window.print(), 500);</script>
  </body></html>`;
  return html;
}

/** 백지 테스트 as an A4 sheet: the outline with empty lines, boxes and tables; the filled-in key on its own pages. */
function printBlank(z: Quiz, withKey: boolean) {
  return openPrint(async () => blankHtml(z, withKey, await barcodeSvg(z.code)));
}

function blankHtml(z: Quiz, withKey: boolean, bc: string) {
  const ans = (a: unknown) => (Array.isArray(a) ? '' : esc(String(a ?? '')).replace(/\n/g, '<br>'));
  const block = (b: Block, key: boolean) => {
    if (b.kind === 'heading') return `<h${(b.level ?? 1) + 1}>${esc(b.text ?? '')}</h${(b.level ?? 1) + 1}>`;
    if (b.kind === 'blank') return `<div class="bl"><p>${esc(b.label ?? '')}${b.hint ? ` <span class="hint">(${esc(b.hint)})</span>` : ''}</p>${key ? `<p class="a">${ans(b.answer)}</p>` : `<div class="ln" style="height:${(b.lines ?? 1) * 9}mm"></div>`}</div>`;
    if (b.kind === 'table') {
      const rows = key && Array.isArray(b.answer) ? (b.answer as string[][]) : (b.rows ?? []);
      return `<table><tr>${(b.headers ?? []).map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join('')}</tr>`).join('')}</table>`;
    }
    return `<figure>${b.svg ?? '<div class="empty"></div>'}${b.label ? `<figcaption>${esc(b.label)}</figcaption>` : ''}${key && b.answer ? `<p class="a">${ans(b.answer)}</p>` : ''}</figure>`;
  };
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(z.title)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Nanum+Myeongjo:wght@400;700&family=Noto+Sans+KR:wght@500;700;900&display=swap" rel="stylesheet">
  <style>
    @page { size: A4 portrait; margin: 13mm 12mm 15mm; }
    * { box-sizing: border-box; } body { font-family: 'Nanum Myeongjo', serif; font-size: 10.5pt; line-height: 1.6; margin: 0; color: #000; word-break: keep-all; }
    header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px double #000; padding-bottom: 6px; margin-bottom: 10px; }
    h1 { font-family: 'Noto Sans KR', sans-serif; font-weight: 900; font-size: 17pt; margin: 0; } .who { font-family: 'Noto Sans KR', sans-serif; font-size: 9.5pt; } .who span { display: inline-block; width: 80px; border-bottom: 1px solid #000; margin-left: 4px; }
    h2 { font-family: 'Noto Sans KR', sans-serif; font-size: 13pt; margin: 14px 0 6px; border-left: 5px solid #000; padding-left: 8px; } h3 { font-family: 'Noto Sans KR', sans-serif; font-size: 11.5pt; margin: 10px 0 4px; } h4 { font-size: 10.5pt; margin: 8px 0 4px; }
    .bl { break-inside: avoid; margin: 0 0 8px; } .bl p { margin: 0 0 2px; font-weight: 700; } .hint { font-weight: 400; color: #555; font-size: 9pt; }
    .ln { background: repeating-linear-gradient(to bottom, transparent 0, transparent calc(9mm - 1px), #999 calc(9mm - 1px), #999 9mm); border-left: 2px solid #000; margin-left: 4px; }
    table { width: 100%; border-collapse: collapse; margin: 6px 0 10px; break-inside: avoid; } th, td { border: 1px solid #000; padding: 6px; height: 12mm; vertical-align: top; } th { background: #f0f0f0; font-family: 'Noto Sans KR', sans-serif; font-size: 9.5pt; }
    figure { margin: 8px 0 12px; text-align: center; break-inside: avoid; } figure svg { max-width: 100%; max-height: 70mm; height: auto; } figcaption { font-size: 9pt; } .empty { border: 1px solid #000; height: 60mm; }
    .a { font-weight: 400 !important; color: #000; background: #f4f4f4; padding: 4px 6px; margin: 2px 0 0 4px !important; }
    ${BC_CSS} .who { text-align: right; }
    .key { break-before: page; } .key > h1 { text-align: center; margin-bottom: 8px; }
  </style></head><body>
    <header><h1>${esc(z.title)}</h1><div class="who">${bc}<br>날짜<span></span> 이름<span></span></div></header>
    ${(z.blocks ?? []).map((b) => block(b, false)).join('')}
    ${withKey ? `<div class="key"><h1>채점용 원본</h1>${(z.blocks ?? []).map((b) => block(b, true)).join('')}</div>` : ''}
    <script>document.fonts && document.fonts.ready.then(() => setTimeout(() => window.print(), 200));</script>
  </body></html>`;
  return html;
}

/**
 * The photo with its writing wiped: each box (from the AI, 0–1000) grown a little and filled with the colour just
 * around it (the median of its edge), so the paper or board shows through and lines, boxes and drawings stay.
 */
async function wipe(p: Page): Promise<string> {
  const img = new Image();
  img.src = p.image;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const src = g.getImageData(0, 0, c.width, c.height).data;
  const W = c.width, H = c.height;
  const med = (a: number[]) => { a.sort((x, y) => x - y); return a[a.length >> 1] ?? 255; };
  for (const [y0, x0, y1, x1] of p.boxes) {
    const padX = Math.max(3, (x1 - x0) * W / 1000 * 0.06), padY = Math.max(3, (y1 - y0) * H / 1000 * 0.12);
    const ax = Math.max(0, Math.floor(x0 * W / 1000 - padX)), ay = Math.max(0, Math.floor(y0 * H / 1000 - padY));
    const bx = Math.min(W - 1, Math.ceil(x1 * W / 1000 + padX)), by = Math.min(H - 1, Math.ceil(y1 * H / 1000 + padY));
    const r: number[] = [], gg: number[] = [], b: number[] = [];
    const take = (x: number, y: number) => { const i = (y * W + x) * 4; r.push(src[i]); gg.push(src[i + 1]); b.push(src[i + 2]); };
    for (let x = ax; x <= bx; x += 2) { take(x, Math.max(0, ay - 2)); take(x, Math.min(H - 1, by + 2)); }
    for (let y = ay; y <= by; y += 2) { take(Math.max(0, ax - 2), y); take(Math.min(W - 1, bx + 2), y); }
    g.fillStyle = `rgb(${med(r)},${med(gg)},${med(b)})`;
    g.fillRect(ax, ay, bx - ax + 1, by - ay + 1);
  }
  return c.toDataURL('image/jpeg', 0.9);
}

/**
 * 보정: the board (or page) cut out by its four corners and squared up, so a photo taken at an angle comes out flat
 * and only the board is left. A perspective map from the output rectangle back into the photo, pixel by pixel.
 */
async function straighten(src: string, board: number[][] | null | undefined): Promise<HTMLCanvasElement> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const sc = document.createElement('canvas');
  sc.width = iw; sc.height = ih;
  const sg = sc.getContext('2d', { willReadFrequently: true })!;
  sg.drawImage(img, 0, 0);
  const ok = board && board.length === 4 && board.every((q) => q.length === 2);
  const q = ok ? board!.map(([x, y]) => [x * iw / 1000, y * ih / 1000]) : [[0, 0], [iw, 0], [iw, ih], [0, ih]];
  const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), H = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const k = Math.min(1, 1800 / Math.max(W, H)); W = Math.round(W * k); H = Math.round(H * k);
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const og = out.getContext('2d', { willReadFrequently: true })!;
  if (!ok) { og.drawImage(img, 0, 0, W, H); return out; }
  // homography: (u, v) in the W×H rectangle → (x, y) in the photo
  const dst = [[0, 0], [W, 0], [W, H], [0, H]];
  const A: number[][] = [], B: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i], [x, y] = q[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); B.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); B.push(y);
  }
  // Gaussian elimination
  for (let i = 0; i < 8; i++) {
    let m = i; for (let r = i + 1; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    [A[i], A[m]] = [A[m], A[i]]; [B[i], B[m]] = [B[m], B[i]];
    for (let r = 0; r < 8; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let cc = i; cc < 8; cc++) A[r][cc] -= f * A[i][cc]; B[r] -= f * B[i]; }
  }
  const h = B.map((b, i) => b / A[i][i]);
  const sd = sg.getImageData(0, 0, iw, ih).data;
  const od = og.createImageData(W, H);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    const w = h[6] * u + h[7] * v + 1;
    const x = Math.round((h[0] * u + h[1] * v + h[2]) / w), y = Math.round((h[3] * u + h[4] * v + h[5]) / w);
    const o = (v * W + u) * 4;
    if (x < 0 || y < 0 || x >= iw || y >= ih) { od.data[o] = od.data[o + 1] = od.data[o + 2] = 255; od.data[o + 3] = 255; continue; }
    const i = (y * iw + x) * 4;
    od.data[o] = sd[i]; od.data[o + 1] = sd[i + 1]; od.data[o + 2] = sd[i + 2]; od.data[o + 3] = 255;
  }
  og.putImageData(od, 0, 0);
  return out;
}

/**
 * Only the frame, on white: the writing wiped, then every stroke that stands out from the board or paper around it
 * (chalk lighter than a dark board, ink darker than paper; compared with a wide local average, so shadows and glare
 * do not count) drawn black on white; the rest white.
 */
async function frame(p: Page): Promise<string> {
  // the AI's own clean redrawing (보정한 백지 양식) when it gave one; otherwise worked out from the photo below
  if (p.frame) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.frame.replace(/<svg\b/, '<svg style="background:#fff"'))}`;
  const c = await straighten(await wipe(p), p.board);
  const W = c.width, H = c.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const im = g.getImageData(0, 0, W, H), d = im.data;
  // chalk of any colour (white, yellow, pink, green, blue) on a board, or ink on paper: a pixel counts when its colour
  // is far from the board's colour around it (the average over a wide box), not only when it is lighter or darker
  const N = W * H;
  const ch = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  let sum = 0;
  for (let i = 0; i < N; i++) { ch[0][i] = d[i * 4]; ch[1][i] = d[i * 4 + 1]; ch[2][i] = d[i * 4 + 2]; sum += d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11; }
  const dark = sum / N < 110;
  const R = Math.max(8, Math.round(Math.max(W, H) / 30));
  const integ = (a: Float32Array) => {
    const S = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += a[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
    return S;
  };
  const S = ch.map(integ);
  const box = (Sx: Float64Array, x0: number, y0: number, x1: number, y1: number) => Sx[y1 * (W + 1) + x1] - Sx[y0 * (W + 1) + x1] - Sx[y1 * (W + 1) + x0] + Sx[y0 * (W + 1) + x0];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.max(0, x - R), x1 = Math.min(W, x + R + 1), y0 = Math.max(0, y - R), y1 = Math.min(H, y + R + 1);
    const n = (x1 - x0) * (y1 - y0), i = y * W + x;
    const dr = ch[0][i] - box(S[0], x0, y0, x1, y1) / n, dg = ch[1][i] - box(S[1], x0, y0, x1, y1) / n, db = ch[2][i] - box(S[2], x0, y0, x1, y1) / n;
    const lift = dr * 0.3 + dg * 0.59 + db * 0.11;
    const far = Math.sqrt(dr * dr + dg * dg + db * db);
    // on a board, chalk is lighter than the board (or a strongly different colour); on paper, ink is darker
    const ink = dark ? (lift > 14 || (far > 38 && lift > -4)) : (lift < -16 || (far > 45 && lift < 4));
    const o = i * 4;
    d[o] = d[o + 1] = d[o + 2] = ink ? 0 : 255;
  }
  // the board's own edge (and any wall caught at the corners): a thin margin all round is left white
  const mx = Math.round(W * 0.015), my = Math.round(H * 0.015);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < mx || y < my || x >= W - mx || y >= H - my) { const o = (y * W + x) * 4; d[o] = d[o + 1] = d[o + 2] = 255; }
  // specks (camera noise, chalk dust): an ink pixel with fewer than 3 ink neighbours goes white
  const inkAt = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) inkAt[i] = d[i * 4] === 0 ? 1 : 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (!inkAt[i]) continue;
    const nb = inkAt[i - 1] + inkAt[i + 1] + inkAt[i - W] + inkAt[i + W] + inkAt[i - W - 1] + inkAt[i - W + 1] + inkAt[i + W - 1] + inkAt[i + W + 1];
    if (nb < 3) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255;
  }
  // what is left, piece by piece (connected strokes): small pieces are letters and marks (the writing the AI missed)
  // and go; solid patches (an eraser, a sticker, the tray) go; long strokes (table lines, brackets, arrows) stay
  const lab = new Int32Array(N).fill(-1);
  const stack = new Int32Array(N);
  const big = Math.max(W, H) * 0.045;
  for (let start = 0; start < N; start++) {
    if (d[start * 4] !== 0 || lab[start] !== -1) continue;
    let top = 0, count = 0, minx = W, maxx = 0, miny = H, maxy = 0;
    stack[top++] = start; lab[start] = start;
    const members: number[] = [];
    while (top) {
      const i = stack[--top]; members.push(i); count++;
      const x = i % W, y = (i / W) | 0;
      if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (d[j * 4] === 0 && lab[j] === -1) { lab[j] = start; stack[top++] = j; }
      }
    }
    const bw = maxx - minx + 1, bh = maxy - miny + 1;
    const small = Math.max(bw, bh) < big;
    const solid = count > 300 && count / (bw * bh) > 0.4;
    if (small || solid) for (const i of members) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255;
  }
  g.putImageData(im, 0, 0);
  return c.toDataURL('image/png');
}

/** 백지 테스트 on A4 landscape: each photo as it was with the writing wiped, one to a page; the originals after. */
function printWiped(z: Quiz, withKey: boolean) {
  return openPrint(async () => {
    const frames = await Promise.all((z.pages ?? []).map(frame));
    const bc = await barcodeSvg(z.code);
    const n = frames.length;
    const cols = n <= 1 ? 1 : n <= 4 ? 2 : 3;
    const sheet = (srcs: string[], key: boolean) => `<section class="pg">
      <header><b>${esc(z.title)}</b>${key ? '<span class="tag">원본</span>' : `<span class="who">날짜 <i></i> 이름 <i></i></span>${bc}`}</header>
      <div class="grid" style="grid-template-columns: repeat(${cols}, 1fr)">${srcs.map((src) => `<div class="cell"><img src="${src}" alt=""></div>`).join('')}</div>
    </section>`;
    return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(z.title)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@500;700;900&display=swap" rel="stylesheet"><style>
      @page { size: A4 landscape; margin: 7mm; }
      * { box-sizing: border-box; } body { margin: 0; background: #fff; font-family: 'Noto Sans KR', sans-serif; }
      .pg { width: 283mm; height: 196mm; display: grid; grid-template-rows: auto 1fr; gap: 2mm; break-after: page; }
      .pg:last-child { break-after: auto; }
      header { display: flex; align-items: center; gap: 4mm; border-bottom: 1.5px solid #000; padding-bottom: 1.5mm; }
      header b { font-weight: 900; font-size: 13pt; flex: 1; }
      .who { font-size: 9pt; } .who i { display: inline-block; width: 26mm; border-bottom: 1px solid #000; margin: 0 3mm 0 1mm; }
      ${BC_CSS} .bc svg { height: 7mm; } .bc span { font-size: 6pt; }
      .tag { background: #000; color: #fff; font-weight: 700; font-size: 9pt; padding: .5mm 3mm; }
      .grid { display: grid; gap: 3mm; min-height: 0; }
      .cell { min-height: 0; display: grid; place-items: center; overflow: hidden; }
      .cell img { max-width: 100%; max-height: 100%; object-fit: contain; }
    </style></head><body>
      ${sheet(frames, false)}
      ${withKey ? sheet(await Promise.all((z.pages ?? []).map(async (p) => (await straighten(p.image, p.board)).toDataURL('image/jpeg', 0.88))), true) : ''}
      <script>window.onload = () => setTimeout(() => window.print(), 300);</script>
    </body></html>`;
  });
}

function Wiped({ page }: { page: Page }) {
  const [src, setSrc] = useState('');
  useEffect(() => { let on = true; void frame(page).then((x) => { if (on) setSrc(x); }); return () => { on = false; }; }, [page]);
  return src ? <img className="qz-wiped" src={src} alt="글자를 지운 필기" /> : <div className="qz-wiped is-wait" />;
}

export default function QuizPage() {
  const { id } = useParams();
  return id ? <QuizView id={id} /> : <QuizMake />;
}

function QuizMake() {
  const toast = useToast();
  const nav = useNavigate();
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [pics, setPics] = useState<string[]>([]);
  const list = useQuery({ queryKey: ['quizzes'], queryFn: () => get<Item[]>('/api/quizzes') });
  const subjects = [...new Set((list.data ?? []).map((x) => x.subject).filter(Boolean))];
  const groups = subjects.map((sj) => ({ sj, items: (list.data ?? []).filter((x) => x.subject === sj) })).concat((list.data ?? []).some((x) => !x.subject) ? [{ sj: '', items: (list.data ?? []).filter((x) => !x.subject) }] : []);
  // the notes alone: subject, how many and how hard are the model's call
  const [mode, setMode] = useState<'quiz' | 'blank'>('quiz');
  const [fail, setFail] = useState('');
  const make = useMutation({
    // started as a job, then asked every 3 seconds (it takes a minute or two)
    mutationFn: async (body: { images: string[]; subject?: string; blank?: boolean }) => {
      setFail('');
      const { job } = await (body.blank ? post<{ job: string }>('/api/quiz/blank', { images: body.images }) : post<{ job: string }>('/api/quiz', { images: body.images, subject: body.subject }));
      for (let i = 0; i < 200; i += 1) {
        await new Promise((r) => setTimeout(r, 3000));
        const j = await get<{ status: string; result: Quiz | null; error: string | null }>(`/api/quiz/jobs/${job}`);
        if (j.status === 'done' && j.result) return j.result;
        if (j.status === 'error') throw new Error(j.error || '시험지를 만들지 못했어요.');
      }
      throw new Error('너무 오래 걸려요. 다시 해 주세요.');
    },
    onSuccess: (z) => { setPics([]); qc.invalidateQueries({ queryKey: ['quizzes'] }); nav(`/quiz/${z.id}`); },
    onError: (e: Error) => { setFail(e.message); toast(e.message); },
  });
  const pick = async (fs: FileList | null) => {
    if (!fs?.length) return;
    const imgs = (await Promise.all(Array.from(fs).slice(0, 8).map((f) => shrink(f).catch(() => '')))).filter(Boolean);
    if (!imgs.length) return;
    setPics(imgs);
    make.mutate({ images: imgs, blank: mode === 'blank' });
  };
  return (
    <div className="page qz">
      <div className="page-head"><div><h1>시험지 만들기</h1></div></div>
      <section className="qz-card">
        {make.isPending ? (
          <div className="qz-wait">
            <div className="qz-pics">{pics.map((p, i) => <figure key={i}><img src={p} alt={`필기 ${i + 1}`} /></figure>)}</div>
            <b>만드는 중</b>
          </div>
        ) : (
          <div className="qz-modes">
            <button className="qz-drop" onClick={() => { setMode('quiz'); file.current?.click(); }}><Camera size={34} /><b>시험지</b></button>
            <button className="qz-drop" onClick={() => { setMode('blank'); file.current?.click(); }}><FileText size={34} /><b>백지 테스트</b></button>
          </div>
        )}
        {fail && !make.isPending && <p className="qz-fail" role="alert">{fail}</p>}
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { void pick(e.target.files); e.target.value = ''; }} />
        {subjects.length > 0 && !make.isPending && (
          <div className="qz-subs" aria-label="누적 복습">
            {subjects.map((x) => <button key={x} onClick={() => make.mutate({ images: [], subject: x })}>{x} 누적 복습</button>)}
          </div>
        )}
      </section>
      {groups.map((g) => (
        <section key={g.sj || '-'} className="qz-group">
          <h2>{g.sj || '과목 없음'}<span>{g.items.length}장 · {g.items.reduce((a, x) => a + (x.n ?? 0), 0)}문항</span></h2>
          <ul className="qz-list">
            {g.items.map((x) => <li key={x.id}><Link to={`/quiz/${x.id}`}><b>{x.title}</b><span>{x.type === 'blank' ? '백지 테스트' : `${x.n}문항`} · {new Date(x.created_at).toLocaleDateString('ko-KR')}</span></Link></li>)}
          </ul>
        </section>
      ))}
    </div>
  );
}

function QuizView({ id }: { id: string }) {
  const toast = useToast();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['quiz', id], queryFn: () => get<Quiz>(`/api/quizzes/${id}`) });
  const [key, setKey] = useState(true);
  const z = q.data;
  if (!z) return <div className="page qz"><div className="page-head"><div><h1>시험지</h1></div></div></div>;
  if (z.type === 'blank' && z.pages?.length) return (
    <div className="page qz">
      <div className="page-head"><div><h1>{z.title}</h1></div>
        <div className="row">
          <label className="qz-key"><input type="checkbox" checked={key} onChange={(e) => setKey(e.target.checked)} /> 원본</label>
          <button className="btn btn-primary" onClick={() => { if (!printWiped(z, key)) toast('팝업이 막혀 있어요. 팝업을 허용해 주세요.'); }}><Printer size={18} /> 인쇄</button>
          <button className="icon-btn" aria-label="지우기" onClick={async () => { await del(`/api/quizzes/${id}`); qc.invalidateQueries({ queryKey: ['quizzes'] }); nav('/quiz'); }}><Trash2 /></button>
        </div>
      </div>
      <div className="qz-pages">{z.pages.map((p, i) => <Wiped key={i} page={p} />)}</div>
    </div>
  );
  if (z.type === 'blank') return (
    <div className="page qz">
      <div className="page-head"><div><h1>{z.title}</h1></div>
        <div className="row">
          <label className="qz-key"><input type="checkbox" checked={key} onChange={(e) => setKey(e.target.checked)} /> 채점용 원본</label>
          <button className="btn btn-primary" onClick={() => { if (!printBlank(z, key)) toast('팝업이 막혀 있어요. 팝업을 허용해 주세요.'); }}><Printer size={18} /> 인쇄</button>
          <button className="icon-btn" aria-label="지우기" onClick={async () => { await del(`/api/quizzes/${id}`); qc.invalidateQueries({ queryKey: ['quizzes'] }); nav('/quiz'); }}><Trash2 /></button>
        </div>
      </div>
      <div className="qz-blank">
        {(z.blocks ?? []).map((b, i) => b.kind === 'heading' ? <h3 key={i} className={`lv${b.level ?? 1}`}>{b.text}</h3>
          : b.kind === 'blank' ? <div key={i} className="qz-bl"><b>{b.label}</b>{b.hint && <span> ({b.hint})</span>}<div className="qz-ln" style={{ height: (b.lines ?? 1) * 28 }} /></div>
          : b.kind === 'table' ? <table key={i}><thead><tr>{b.headers?.map((h, k) => <th key={k}>{h}</th>)}</tr></thead><tbody>{b.rows?.map((r, k) => <tr key={k}>{r.map((c, j) => j === 0 ? <th key={j}>{c}</th> : <td key={j}>{c}</td>)}</tr>)}</tbody></table>
          : <figure key={i} className="qz-fig">{b.svg ? <div dangerouslySetInnerHTML={{ __html: b.svg }} /> : null}{b.label && <figcaption>{b.label}</figcaption>}</figure>)}
      </div>
    </div>
  );
  return (
    <div className="page qz">
      <div className="page-head"><div><h1>{z.title}</h1></div>
        <div className="row">
          <label className="qz-key"><input type="checkbox" checked={key} onChange={(e) => setKey(e.target.checked)} /> 정답·해설</label>
          <button className="btn btn-primary" onClick={() => { if (!printQuiz(z, key)) toast('팝업이 막혀 있어요. 팝업을 허용해 주세요.'); }}><Printer size={18} /> 인쇄</button>
          <button className="icon-btn" aria-label="지우기" onClick={async () => { await del(`/api/quizzes/${id}`); qc.invalidateQueries({ queryKey: ['quizzes'] }); nav('/quiz'); }}><Trash2 /></button>
        </div>
      </div>
      {z.concepts.length > 0 && <p className="qz-concepts">{z.concepts.join(' · ')}</p>}
      {(z.summary?.length ?? 0) > 0 && <details className="qz-sum"><summary>암기 정리</summary><ul>{z.summary!.map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
      <ol className="qz-qs">
        {z.questions.map((x, i) => (
          <li key={i} className={`is-${x.type}`}>
            <p>{x.q}{x.points ? <span className="qz-pt"> [{x.points}점]</span> : null}</p>
            {x.svg && <div className="qz-fig" dangerouslySetInnerHTML={{ __html: x.svg }} />}
            {x.type === 'mc' && <ol className="qz-ch">{x.choices?.map((c, k) => <li key={k}><span>{MARK[k]}</span>{c}</li>)}</ol>}
            <details><summary>정답</summary><p><b>{x.type === 'mc' ? MARK[Number(x.answer) - 1] : String(x.answer)}</b></p>{x.rubric?.length ? <ul>{x.rubric.map((r, k) => <li key={k}>{r}</li>)}</ul> : null}<p>{x.explain}</p></details>
          </li>
        ))}
      </ol>
    </div>
  );
}
