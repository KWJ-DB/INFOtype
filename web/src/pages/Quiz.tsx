import { useRef, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Printer, Trash2, X } from 'lucide-react';
import { get, post, del } from '../lib/api';
import { useToast } from '../components/ui';

type Q = { type: 'mc' | 'short' | 'essay'; q: string; choices?: string[]; answer: number | string; rubric?: string[]; points?: number; explain: string; concept: string };
type Quiz = { id: string; title: string; subject: string; concepts: string[]; summary?: string[]; questions: Q[]; created_at: string };
type Item = { id: string; title: string; subject: string | null; n: number; created_at: string };
const MARK = ['①', '②', '③', '④', '⑤'];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const para = (s: string) => esc(s).replace(/\n/g, '<br>');

/** A photo made small enough to send (long side 1600 px, JPEG). */
async function shrink(file: File): Promise<string> {
  const img = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

/** The test as its own A4 document (questions, then the answer key on a new page), opened to print. */
function printQuiz(z: Quiz, withKey: boolean) {
  const n = (i: number) => i + 1;
  const body = z.questions.map((q, i) => `
    <section class="q ${q.type}">
      <p class="qt"><b>${n(i)}.</b> ${para(q.q.split(/\n\s*<보기>\s*\n/)[0])}${q.points ? ` <span class="pt">[${q.points}점]</span>` : ''}${q.type === 'essay' ? ' <span class="pt">서술형</span>' : ''}</p>
      ${/\n\s*<보기>\s*\n/.test(q.q) ? `<div class="bogi"><i>보기</i>${para(q.q.split(/\n\s*<보기>\s*\n/)[1] ?? '')}</div>` : ''}
      ${q.type === 'mc' ? `<ol class="ch">${(q.choices ?? []).map((c, k) => `<li><span>${MARK[k]}</span> ${para(c)}</li>`).join('')}</ol>` : ''}
      ${q.type === 'short' ? '<div class="ans">답: ____________________________</div>' : ''}
      ${q.type === 'essay' ? '<div class="box"></div>' : ''}
    </section>`).join('');
  const key = z.questions.map((q, i) => `
    <section class="k">
      <p><b>${n(i)}.</b> ${q.type === 'mc' ? MARK[Number(q.answer) - 1] ?? esc(String(q.answer)) : para(String(q.answer))}${q.concept ? ` <span class="c">${esc(q.concept)}</span>` : ''}</p>
      ${q.rubric?.length ? `<ul class="rb">${q.rubric.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
      <p class="ex">${para(q.explain)}</p>
    </section>`).join('');
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(z.title)}</title><style>
    @page { size: A4 portrait; margin: 14mm 13mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Pretendard', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif; color: #111; font-size: 10.5pt; line-height: 1.6; margin: 0; }
    header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #111; padding-bottom: 6px; margin-bottom: 12px; }
    h1 { font-size: 16pt; margin: 0; } .sub { font-size: 10pt; color: #444; }
    .who { font-size: 10pt; white-space: nowrap; } .who span { display: inline-block; width: 70px; border-bottom: 1px solid #111; margin: 0 10px 0 4px; }
    .qs { column-count: 2; column-gap: 9mm; column-rule: 1px solid #bbb; }
    .q { break-inside: avoid; margin: 0 0 14px; }
    .q.essay { column-span: all; }
    .qt { margin: 0 0 6px; } .pt { font-size: 9pt; color: #555; }
    .ch { list-style: none; margin: 0; padding: 0 0 0 14px; } .ch li { margin: 1px 0; } .ch span { margin-right: 2px; }
    .ans { margin: 8px 0 0 14px; }
    .box { border: 1px solid #888; height: 46mm; margin: 6px 0 0 14px; border-radius: 3px; }
    .key { break-before: page; } .key h2 { font-size: 13pt; border-bottom: 2px solid #111; padding-bottom: 4px; }
    .keys { column-count: 2; column-gap: 9mm; } .k { break-inside: avoid; margin: 0 0 9px; font-size: 9.5pt; }
    .bogi { display: block; border: 1px solid #555; padding: 12px 10px 6px; margin: 8px 0 4px; position: relative; } .bogi i { position: absolute; top: -9px; left: 50%; transform: translateX(-50%); background: #fff; padding: 0 6px; font-style: normal; font-size: 9pt; }
    .sum { columns: 2; column-gap: 9mm; padding-left: 16px; font-size: 9.5pt; } .sum li { break-inside: avoid; margin-bottom: 3px; }
    .k p { margin: 0; } .c { font-size: 8.5pt; color: #555; } .ex { color: #333; } .rb { margin: 2px 0; padding-left: 16px; }
  </style></head><body>
    <header><div><h1>${esc(z.title)}</h1><div class="sub">${esc(z.subject || '')}${z.subject ? ' · ' : ''}${z.questions.length}문항 · ${z.questions.reduce((a, q) => a + (q.points ?? 0), 0) || ''}${z.questions.some((q) => q.points) ? '점' : ''}</div></div>
      <div class="who">이름<span></span>점수<span></span></div></header>
    <div class="qs">${body}</div>
    ${withKey ? `<div class="key"><h2>정답 및 해설</h2><div class="keys">${key}</div>${z.summary?.length ? `<h2>암기 정리</h2><ul class="sum">${z.summary.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>` : ''}
    <script>window.onload = () => setTimeout(() => window.print(), 300);</script>
  </body></html>`;
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.open(); w.document.write(html); w.document.close();
  return true;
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
  const [subject, setSubject] = useState('');
  const [mc, setMc] = useState(10);
  const [short, setShort] = useState(5);
  const [essay, setEssay] = useState(2);
  const [level, setLevel] = useState<'basic' | 'normal' | 'hard'>('normal');
  const list = useQuery({ queryKey: ['quizzes'], queryFn: () => get<Item[]>('/api/quizzes') });
  const make = useMutation({
    mutationFn: () => post<Quiz>('/api/quiz', { images: pics, subject, mc, short, essay, level }),
    onSuccess: (z) => { qc.invalidateQueries({ queryKey: ['quizzes'] }); nav(`/quiz/${z.id}`); },
    onError: (e: Error) => toast(e.message),
  });
  const add = async (fs: FileList | null) => {
    if (!fs) return;
    const next = [...pics];
    for (const f of Array.from(fs).slice(0, 8 - pics.length)) next.push(await shrink(f).catch(() => ''));
    setPics(next.filter(Boolean));
  };
  const num = (label: string, v: number, set: (n: number) => void, max: number) => (
    <label className="qz-num"><span>{label}</span>
      <input className="input" type="number" min={0} max={max} value={v} onChange={(e) => set(Math.max(0, Math.min(max, Number(e.target.value) || 0)))} inputMode="numeric" />
    </label>
  );
  return (
    <div className="page qz">
      <div className="page-head"><div><h1>시험지 만들기</h1></div></div>
      <section className="qz-card">
        <div className="qz-pics">
          {pics.map((p, i) => (
            <figure key={i}><img src={p} alt={`필기 ${i + 1}`} /><button className="icon-btn" aria-label="빼기" onClick={() => setPics(pics.filter((_, k) => k !== i))}><X size={16} /></button></figure>
          ))}
          {pics.length < 8 && <button className="qz-add" onClick={() => file.current?.click()}><Camera /><span>필기 사진</span></button>}
          <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
        </div>
        <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="과목" maxLength={30} />
        <div className="qz-nums">{num('객관식', mc, setMc, 30)}{num('단답·빈칸', short, setShort, 20)}{num('서술형', essay, setEssay, 10)}</div>
        <div className="qz-level" role="radiogroup" aria-label="난이도">
          {([['basic', '기본'], ['normal', '중'], ['hard', '상']] as const).map(([k, w]) => <button key={k} role="radio" aria-checked={level === k} className={level === k ? 'is-on' : ''} onClick={() => setLevel(k)}>{w}</button>)}
        </div>
        <button className="btn btn-primary qz-go" disabled={!pics.length || make.isPending || mc + short + essay === 0} onClick={() => make.mutate()}>{make.isPending ? '만드는 중' : '시험지 만들기'}</button>
      </section>
      {(list.data?.length ?? 0) > 0 && (
        <ul className="qz-list">
          {list.data!.map((x) => <li key={x.id}><Link to={`/quiz/${x.id}`}><b>{x.title}</b><span>{x.subject ? `${x.subject} · ` : ''}{x.n}문항 · {new Date(x.created_at).toLocaleDateString('ko-KR')}</span></Link></li>)}
        </ul>
      )}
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
            {x.type === 'mc' && <ol className="qz-ch">{x.choices?.map((c, k) => <li key={k}><span>{MARK[k]}</span>{c}</li>)}</ol>}
            <details><summary>정답</summary><p><b>{x.type === 'mc' ? MARK[Number(x.answer) - 1] : String(x.answer)}</b></p>{x.rubric?.length ? <ul>{x.rubric.map((r, k) => <li key={k}>{r}</li>)}</ul> : null}<p>{x.explain}</p></details>
          </li>
        ))}
      </ol>
    </div>
  );
}
