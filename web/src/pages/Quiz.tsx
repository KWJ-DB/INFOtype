import { useRef, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, FileText, Printer, Trash2 } from 'lucide-react';
import { get, post, del } from '../lib/api';
import { useToast } from '../components/ui';

type Q = { type: 'mc' | 'short' | 'essay'; q: string; svg?: string; choices?: string[]; answer: number | string; rubric?: string[]; points?: number; explain: string; concept: string };
type Block = { kind: 'heading' | 'blank' | 'table' | 'figure'; level?: number; text?: string; label?: string; hint?: string; lines?: number; headers?: string[]; rows?: string[][]; svg?: string; answer?: unknown };
type Quiz = { id: string; type?: 'blank'; code?: string; title: string; subject: string; concepts: string[]; summary?: string[]; questions: Q[]; blocks?: Block[]; created_at: string };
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
  const k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

/** How many choices share a line, as on the exam papers: short ones five across, longer ones in two or one column. */
const perRow = (cs: string[]) => { const m = Math.max(...cs.map((c) => c.length)); return m <= 7 ? 5 : m <= 16 ? 3 : m <= 30 ? 2 : 1; };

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
      <p class="qt"><b class="no">${n(i)}.</b> ${para(top)}${q.points && q.points >= 3 && q.type !== 'essay' ? ` <span class="pt">[${q.points}점]</span>` : ''}${q.type === 'essay' ? ` <span class="pt">[서술형 ${q.points ?? ''}점]</span>` : ''}</p>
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
  // the 교시 the subject sits in on the real papers
  const sj = z.subject || z.title;
  const gyo = /국어|문학|독서|언어/.test(sj) ? 1 : /수학|미적|확률|기하/.test(sj) ? 2 : /영어/.test(sj) ? 3 : /한국사/.test(sj) ? 4 : /과학|물리|화학|생명|지구|사회|지리|역사|윤리|정치|경제|문화/.test(sj) ? 4 : 0;
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(z.title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Nanum+Myeongjo:wght@400;700;800&family=Noto+Sans+KR:wght@500;700;900&display=swap" rel="stylesheet">
  <style>
    @page { size: A4 portrait; margin: 13mm 12mm 16mm; @bottom-center { content: counter(page); font: 10pt 'Nanum Myeongjo', serif; } }
    * { box-sizing: border-box; }
    body { font-family: 'Nanum Myeongjo', 'AppleMyungjo', 'Batang', serif; color: #000; font-size: 10.5pt; line-height: 1.75; margin: 0; word-break: keep-all; }
    .head { text-align: center; }
    .head .yr { font-family: 'Noto Sans KR', sans-serif; font-weight: 700; font-size: 11pt; letter-spacing: .02em; }
    .head .row { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; margin: 6px 0 4px; }
    .gyo { justify-self: start; border: 2px solid #000; border-radius: 20px; padding: 3px 16px; font-family: 'Noto Sans KR', sans-serif; font-weight: 700; font-size: 11pt; }
    .subj { font-family: 'Noto Sans KR', sans-serif; font-weight: 900; font-size: 30pt; letter-spacing: .12em; line-height: 1.2; }
    .who { justify-self: end; font-family: 'Noto Sans KR', sans-serif; font-size: 9.5pt; display: grid; gap: 3px; }
    .who div { display: flex; align-items: center; gap: 6px; } .who span { display: inline-block; border: 1px solid #000; height: 22px; width: 96px; }
    .who .num { display: inline-flex; } .who .num span { width: 15px; border-left: 0; } .who .num span:first-child { border-left: 1px solid #000; }
    .rule { border: 0; border-top: 3px solid #000; border-bottom: 1px solid #000; height: 5px; margin: 6px 0 12px; }
    .qs { column-count: 2; column-gap: 9mm; column-rule: 1px solid #000; column-fill: auto; }
    .q { break-inside: avoid; margin: 0 0 20px; }
    .q.essay { break-inside: avoid; }
    .qt { margin: 0 0 6px; text-align: justify; } .no { font-family: 'Noto Sans KR', sans-serif; font-weight: 900; margin-right: 2px; } .pt { font-weight: 700; }
    .bogi { border: 1px solid #000; padding: 14px 12px 8px; margin: 10px 2px 8px; position: relative; } .bogi i { position: absolute; top: -10px; left: 50%; transform: translateX(-50%); background: #fff; padding: 0 8px; font-style: normal; letter-spacing: .3em; }
    .ch { list-style: none; margin: 4px 0 0; padding: 0 0 0 4px; display: grid; gap: 2px 6px; } .ch.r5 { grid-template-columns: repeat(5, auto); justify-content: space-between; } .ch.r5 li { white-space: nowrap; } .ch.r3 { grid-template-columns: repeat(3, 1fr); } .ch.r2 { grid-template-columns: repeat(2, 1fr); } .ch.r1 { grid-template-columns: 1fr; }
    .ch span { font-family: 'Noto Sans KR', sans-serif; }
    .fig { margin: 6px 0 8px; text-align: center; } .fig svg { max-width: 100%; height: auto; max-height: 62mm; }
    .ans { margin: 8px 0 0 4px; } .ans span { display: inline-block; width: 70%; border-bottom: 1px solid #000; }
    .box { border: 1px solid #000; height: 52mm; margin: 6px 0 0 4px; }
    ${BC_CSS} .who .bc { justify-self: end; margin-bottom: 2px; }
    .end { text-align: center; font-family: 'Noto Sans KR', sans-serif; font-weight: 700; margin-top: 8px; column-span: all; }
    .key { break-before: page; } .key h2 { font-family: 'Noto Sans KR', sans-serif; font-weight: 900; font-size: 15pt; text-align: center; margin: 0 0 6px; }
    .fast { width: 100%; border-collapse: collapse; margin: 0 0 12px; font-size: 9.5pt; text-align: center; } .fast th, .fast td { border: 1px solid #000; padding: 2px 0; } .fast th { background: #eee; font-family: 'Noto Sans KR', sans-serif; }
    .keys { column-count: 2; column-gap: 9mm; column-rule: 1px solid #000; } .k { break-inside: avoid; margin: 0 0 10px; font-size: 9.5pt; line-height: 1.6; }
    .k p { margin: 0; } .a { font-family: 'Noto Sans KR', sans-serif; } .c { font-size: 8.5pt; color: #444; } .rb { margin: 2px 0; padding-left: 16px; }
    .sumh { margin-top: 14px !important; } .sum { columns: 2; column-gap: 9mm; padding-left: 16px; font-size: 9.5pt; } .sum li { break-inside: avoid; margin-bottom: 3px; }
  </style></head><body>
    <div class="head">
      <div class="yr">${year}학년도 개념 응용 모의고사 문제지</div>
      <div class="row">
        <div class="gyo">${gyo ? `제 ${gyo} 교시` : '모의고사'}</div>
        <div class="subj">${esc(z.subject || z.title)}</div>
        <div class="who">${bc}<div>성명 <span></span></div><div>수험 번호 <span class="num"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></span></div></div>
      </div>
    </div>
    <hr class="rule">
    <div class="qs">${body}<p class="end">* 확인 사항: 답안지의 해당란에 필요한 내용을 정확히 기입(표기)했는지 확인하시오.</p></div>
    ${withKey ? `<div class="key"><h2>정답 및 해설</h2><p style="text-align:center;margin:0 0 8px">${esc(z.title)}${total ? ` · ${total}점 만점` : ''}</p>${grid}<div class="keys">${key}</div>${z.summary?.length ? `<h2 class="sumh">암기 정리</h2><ul class="sum">${z.summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>` : ''}
    <script>document.fonts && document.fonts.ready.then(() => setTimeout(() => window.print(), 200)); if (!document.fonts) window.onload = () => setTimeout(() => window.print(), 400);</script>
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
