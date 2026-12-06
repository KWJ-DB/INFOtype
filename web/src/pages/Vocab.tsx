import { askFocus } from '../components/FocusAsk';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Languages, Plus, Repeat, Trash2, Volume2, X } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { sameWord } from '../lib/vocabParse';
import { confirmMe } from '../lib/confirmMe';
import { publishAnimation } from '../lib/animations';
import { addDays, todayKST } from '../lib/format';
import { Dialog, Empty, Field, Skeleton, useAction } from '../components/ui';

type Kind = 'syn' | 'ant' | 'conf' | 'multi' | 'deriv';
type Part = { from: number; to: number; kind: Kind };
type Book = { id: string; title: string; daily_days: number; total: number; learning: number; mastered: number; due: number; days: number; parts?: Part[]; homework?: number; routines?: number };
type Word = { id: string; day: number; no: number; grp?: number | null; word: string; meaning: string; example: string; box: number; wrong: number; due?: string | null };
type Mode = 'learn' | 'card' | 'quiz' | 'write' | 'deep';
type Routine = { id: string; title: string; weekdays: number[]; duration_minutes: number; vocab_book_id?: string | null };
const MASTERED = 6;
/** Days from a word's first right answer to 외움 (the gaps of boxes 1 to 6). */
const TO_MASTER = 59;
const KIND: Record<Kind, string> = { syn: '유의어', ant: '반의어', conf: '혼동어', multi: '다의어', deriv: '파생어' };
/** Between a word and the rest of its group: same meaning, opposite, easily mixed up, one family. */
const REL: Record<Kind, string> = { syn: '=', ant: '↔', conf: '≠', multi: '', deriv: '+' };
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const kindOf = (parts: Part[] | undefined, day: number): Kind | null => parts?.find((p) => day >= p.from && day <= p.to)?.kind ?? null;
function groupsOf(pool: Word[]) {
  const m = new Map<number, Word[]>();
  for (const w of pool) if (w.grp != null) m.set(w.grp, [...(m.get(w.grp) ?? []), w]);
  for (const l of m.values()) l.sort((a, b) => a.day - b.day || a.no - b.no);
  return m;
}
const matesOf = (groups: Map<number, Word[]>, w: Word) => (w.grp != null ? (groups.get(w.grp) ?? []).filter((x) => x.id !== w.id) : []);
/** A meaning as the book prints it: a part-of-speech box (명 동 형 부) before each run of meanings. */
function Meaning({ text, className }: { text: string; className?: string }) {
  const runs = text.split(/\s+(?=(?:명|동|형|부|전)\s)/);
  return (
    <span className={`vb-meaning${className ? ` ${className}` : ''}`}>
      {runs.map((r, i) => {
        const m = r.match(/^(명|동|형|부|전)\s+([\s\S]*)$/);
        const body = m ? m[2] : r;
        // 다의어: each numbered sense on its own line
        const senses = /[①-⑳]/.test(body) ? body.split(/\s*(?=[①-⑳])/).filter(Boolean) : null;
        return <span key={i} className="vb-m">{m && <i className="vb-pos">{m[1]}</i>}{senses ? <span className="vb-senses">{senses.map((x, k) => { const n = x.codePointAt(0)! - 0x2460 + 1; const t = x.replace(/^[①-⑳]\s*/, ''); return <span key={k}>{n >= 1 && n <= 20 && /^[①-⑳]/.test(x) ? <i className="vb-n">{n}</i> : null}{t}</span>; })}</span> : body}</span>;
      })}
    </span>
  );
}
/** The plain words of a meaning (no part-of-speech boxes), e.g. the meaning a synonym set shares. */
const plainMeaning = (t: string) => t.replace(/(^|\s)(명|동|형|부|전)\s/g, '$1').replace(/\s*[①-⑳]\s*/g, (_x, o) => (o ? ', ' : '')).replace(/^,\s*/, '').trim();
/** A long meaning (다의어) cut to its first senses, for a quiz choice. */
const shortMeaning = (t: string) => { const p = plainMeaning(t).split(/,\s*/); return p.length > 4 ? `${p.slice(0, 4).join(', ')} …` : p.join(', '); };

/** Pronounced in English (on an iPad the voice comes out at once). */
function say(text: string) {
  try {
    if (!('speechSynthesis' in window)) return;
    // the kiosk makes no sound (music plays on the iPad)
    if ((window as unknown as { __silent?: boolean }).__silent || /^\/(kiosk|k\/)/.test(location.pathname)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US'; u.rate = 0.92;
    const v = speechSynthesis.getVoices().find((x) => x.lang === 'en-US' && /Samantha|Google US|Alex|Ava|Allison/.test(x.name)) ?? speechSynthesis.getVoices().find((x) => x.lang.startsWith('en'));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch { /* no voice */ }
}

/** 단어: a vocabulary book split into Days, learnt a Day at a time and reviewed when each word is due again. */
export default function Vocab() {
  const { id } = useParams();
  return id ? <BookPage id={id} /> : <Books />;
}

/** A word book's PDF: its fingerprint (SHA-256) finds the words read from it ahead of time. */
function PdfPick({ bookId, onDone, children, className }: { bookId?: string; onDone: (r: { book_id: string; added: number; days: number }) => void; children: React.ReactNode; className?: string }) {
  const run = useAction();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  async function pick(f: File | undefined) {
    if (!f) return;
    setBusy(true);
    try {
      const buf = await f.arrayBuffer();
      const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const r = await run(() => post<{ book_id: string; added: number; days: number }>('/api/vocab/pdf', { sha256: hex, book_id: bookId }));
      if (r) onDone(r);
    } finally { setBusy(false); if (input.current) input.current.value = ''; }
  }
  return (
    <>
      <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => void pick(e.target.files?.[0])} />
      <button className={className ?? 'btn btn-primary'} disabled={busy} onClick={() => input.current?.click()}>{busy ? '읽는 중' : children}</button>
    </>
  );
}

function Books() {
  const nav = useNavigate();
  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: ['vocab-books'], queryFn: () => get<Book[]>('/api/vocab/books') });
  const done = async (r: { book_id: string; added: number }) => { await refetch(); nav(`/vocab/${r.book_id}`); };

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div><h1>단어</h1></div>
        <PdfPick onDone={(r) => void done(r)}><Plus /> 단어장 PDF 추가</PdfPick>
      </div>
      {isLoading ? <Skeleton h={120} /> : isError ? (
        <Empty icon={<Languages />} title="단어장을 불러오지 못했어요" action={<button className="btn" onClick={() => void refetch()}>다시 불러오기</button>}>{(error as Error)?.message}</Empty>
      ) : !data?.length ? (
        <Empty icon={<Languages />} title="단어장이 없어요" action={<PdfPick onDone={(r) => void done(r)}><Plus /> 단어장 PDF 추가</PdfPick>} />
      ) : (
        <div className="vb-list">
          {data.map((b) => (
            <button key={b.id} className="vb-book" onClick={() => nav(`/vocab/${b.id}`)}>
              <div className="vb-book__top"><b>{b.title}</b>{b.due > 0 && <span className="vb-due">복습 {b.due}</span>}</div>
              <Progress total={b.total} learning={b.learning} mastered={b.mastered} />
              <small>{b.days ? `Day ${b.days}까지` : '단어 없음'} · {b.total}단어 · 외움 {b.mastered}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Progress({ total, learning, mastered }: { total: number; learning: number; mastered: number }) {
  const t = Math.max(1, total);
  return (
    <div className="vb-bar" aria-hidden>
      <i className="vb-bar__m" style={{ width: `${(mastered / t) * 100}%` }} />
      <i className="vb-bar__l" style={{ width: `${(Math.max(0, learning - mastered) / t) * 100}%` }} />
    </div>
  );
}

function BookPage({ id }: { id: string }) {
  const run = useAction();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const books = useQuery({ queryKey: ['vocab-books'], queryFn: () => get<Book[]>('/api/vocab/books') });
  const book = books.data?.find((b) => b.id === id);
  const words = useQuery({ queryKey: ['vocab-words', id], queryFn: () => get<Word[]>(`/api/vocab/books/${id}/words`) });
  const routines = useQuery({ queryKey: ['routines'], queryFn: () => get<Routine[]>('/api/tasks/routines'), staleTime: 60_000 });
  const mine = (routines.data ?? []).filter((r) => r.vocab_book_id === id);
  const [openDay, setOpenDay] = useState<number | null>(null);
  const [study, setStudy] = useState<{ words: Word[]; title: string; today: boolean } | null>(null);
  const [settings, setSettings] = useState(false);
  const [hw, setHw] = useState(false);

  const byDay = useMemo(() => {
    const m = new Map<number, Word[]>();
    for (const w of words.data ?? []) m.set(w.day, [...(m.get(w.day) ?? []), w]);
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [words.data]);
  // the Days by part of the book (유의어 Day 1–11, 반의어 …); a book without parts is one run of Days
  const sections = useMemo(() => {
    const parts = book?.parts ?? [];
    if (!parts.length) return [{ kind: null as Kind | null, from: 0, to: 0, days: byDay }];
    const out = parts.map((p) => ({ kind: p.kind as Kind | null, from: p.from, to: p.to, days: byDay.filter(([d]) => d >= p.from && d <= p.to) }));
    const rest = byDay.filter(([d]) => !parts.some((p) => d >= p.from && d <= p.to));
    if (rest.length) out.push({ kind: null, from: 0, to: 0, days: rest });
    return out.filter((x) => x.days.length);
  }, [book?.parts, byDay]);
  const refresh = () => { for (const k of ['vocab-books', 'tasks', 'planner']) void qc.invalidateQueries({ queryKey: [k] }); void qc.invalidateQueries({ queryKey: ['vocab-words', id] }); };

  async function startToday() {
    const r = await run(() => get<{ words: Word[]; fresh: Word[]; newDays?: number[] }>(`/api/vocab/books/${id}/study`));
    if (!r) return;
    const all = [...r.fresh, ...r.words];
    if (!all.length) {
      // today's words were done before the homework came: it is handed in as it is
      if (book?.homework) {
        const me = await confirmMe();
        if (!me.ok) { await run(async () => { throw new Error(me.reason); }); return; }
        const d = await run(() => post<{ done: number; title: string }>(`/api/vocab/books/${id}/done`, {}));
        if (d?.done) publishAnimation(d.title, 'done');
        refresh(); return;
      }
      await run(async () => { throw new Error('오늘 할 단어를 다 했어요.'); }); return;
    }
    setStudy({ words: all, today: true, title: r.newDays?.length ? `Day ${r.newDays.join(', ')}${r.words.length ? ` + 복습 ${r.words.length}` : ''}` : `복습 ${r.words.length}` });
  }
  async function startPart(from: number, to: number, kind: Kind) {
    const r = await run(() => get<{ words: Word[] }>(`/api/vocab/books/${id}/study?from=${from}&to=${to}`));
    if (r?.words.length) setStudy({ words: r.words, title: KIND[kind], today: false });
    else if (r) await run(async () => { throw new Error('이 부분은 지금 할 단어가 없어요.'); });
  }
  async function startWrong() {
    const r = await run(() => get<{ words: Word[] }>(`/api/vocab/books/${id}/study?wrong=1`));
    if (r?.words.length) setStudy({ words: r.words, title: '틀린 단어', today: false });
    else if (r) await run(async () => { throw new Error('틀린 단어가 없어요.'); });
  }
  // started from a 단어 homework (planner, 공부 시작): today's round opens at once
  const went = useRef(false);
  useEffect(() => {
    if (params.get('go') !== '1' || went.current || !book) return;
    went.current = true;
    setParams({}, { replace: true });
    void startToday();
  }, [book?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (books.isLoading || words.isLoading) return <div className="page page-narrow"><Skeleton h={200} /></div>;
  if (!book) return <div className="page page-narrow"><Empty title="단어장을 찾을 수 없어요" action={<button className="btn" onClick={() => nav('/vocab')}>단어장 목록</button>} /></div>;

  // when the whole book is learnt for good at this pace: the Days not started, then a word's last gap
  const left = byDay.filter(([, l]) => l.every((w) => w.box === 0)).length;
  const perWeek = new Set(mine.flatMap((r) => r.weekdays)).size || 7;
  const finish = book.total && book.mastered < book.total
    ? addDays(todayKST(), Math.ceil((Math.ceil(left / Math.max(1, book.daily_days)) * 7) / perWeek) + TO_MASTER)
    : null;
  const [, fm, fd] = (finish ?? '').split('-').map(Number);

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div className="vb-head">
          <button className="btn btn-icon btn-ghost" onClick={() => nav('/vocab')} aria-label="단어장 목록"><ArrowLeft /></button>
          <h1>{book.title}</h1>
        </div>
        <div className="row">
          <button className="btn" onClick={() => setHw(true)}><Repeat size={16} /> {mine.length ? [1, 2, 3, 4, 5, 6, 0].filter((d) => mine.some((r) => r.weekdays.includes(d))).map((d) => WD[d]).join('') : '숙제'}</button>
          <button className="btn" onClick={() => setSettings(true)}>설정</button>
          <PdfPick bookId={id} onDone={() => refresh()} className="btn"><Plus /> PDF</PdfPick>
        </div>
      </div>

      <section className="vb-hero">
        <div className="vb-stats">
          <div><b>{book.total}</b><span>전체</span></div>
          <div><b>{book.learning - book.mastered}</b><span>외우는 중</span></div>
          <div><b>{book.mastered}</b><span>외움</span></div>
          <div><b>{book.due}</b><span>오늘 복습</span></div>
        </div>
        <Progress total={book.total} learning={book.learning} mastered={book.mastered} />
        {finish && <div className="vb-finish"><span>마스터</span><b>{fm}월 {fd}일</b></div>}
        <div className="vb-hero__go">
          <button className="btn btn-primary btn-lg" onClick={() => void startToday()} disabled={!book.total}>{book.homework ? '오늘 숙제' : '오늘 단어'}</button>
          <button className="btn btn-lg" onClick={() => void startWrong()} disabled={!book.total}>틀린 단어</button>
        </div>
      </section>

      {!byDay.length ? (
        <Empty icon={<Languages />} title="단어가 없어요" action={<PdfPick bookId={id} onDone={() => refresh()}><Plus /> PDF로 추가</PdfPick>} />
      ) : sections.map((sec) => {
        const all = sec.days.flatMap(([, l]) => l);
        const m = all.filter((w) => w.box >= MASTERED).length, l = all.filter((w) => w.box > 0).length;
        return (
          <section key={`${sec.kind}-${sec.from}`} className="vb-part">
            {sec.kind && (
              <div className="vb-part__head">
                <b>{KIND[sec.kind]}</b>
                <span>Day {sec.from}–{sec.to}</span>
                <span className="vb-part__n">{m} / {all.length}</span>
                <button className="btn btn-sm" onClick={() => void startPart(sec.from, sec.to, sec.kind as Kind)}>공부</button>
              </div>
            )}
            {sec.kind && <Progress total={all.length} learning={l} mastered={m} />}
            <div className="vb-days">
              {sec.days.map(([day, list]) => {
                const dm = list.filter((w) => w.box >= MASTERED).length, dl = list.filter((w) => w.box > 0).length;
                return (
                  <button key={day} className={`vb-day${dl === 0 ? ' is-new' : dm === list.length ? ' is-done' : ''}`} onClick={() => setOpenDay(day)}>
                    <b>Day {day}</b>
                    <Progress total={list.length} learning={dl} mastered={dm} />
                    <small>{list.length}단어</small>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}

      {openDay != null && (
        <DaySheet
          words={byDay.find(([d]) => d === openDay)?.[1] ?? []}
          day={openDay}
          kind={kindOf(book.parts, openDay)}
          onClose={() => setOpenDay(null)}
          onStudy={(ws) => { setOpenDay(null); setStudy({ words: ws, title: `Day ${openDay}`, today: false }); }}
          onChanged={refresh}
        />
      )}
      {settings && <BookSettings book={book} onClose={() => setSettings(false)} onDone={refresh} onDeleted={() => { refresh(); nav('/vocab'); }} />}
      {hw && <HomeworkDialog book={book} routines={mine} onClose={() => setHw(false)} onChanged={() => { void routines.refetch(); refresh(); }} />}
      {study && <Study bookId={id} title={study.title} today={study.today} homework={book.homework ?? 0} words={study.words} pool={words.data ?? []} parts={book.parts ?? []} onClose={() => { setStudy(null); refresh(); }} />}
    </div>
  );
}

/** 반복 숙제 for this book: on the chosen weekdays the planner gets "단어", and finishing today's round hands it in. */
function HomeworkDialog({ book, routines, onClose, onChanged }: { book: Book; routines: Routine[]; onClose: () => void; onChanged: () => void }) {
  const run = useAction();
  const [days, setDays] = useState<number[]>([]);
  const [minutes, setMinutes] = useState(20);
  const toggle = (d: number) => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]));
  async function add() {
    if (await run(() => post('/api/tasks/routines', { title: `단어 · ${book.title}`, weekdays: days, duration_minutes: minutes, vocab_book_id: book.id }), '반복 숙제를 만들었어요.')) { setDays([]); onChanged(); }
  }
  return (
    <Dialog title="반복 숙제" onClose={onClose} footer={<button className="btn btn-primary" disabled={!days.length} onClick={() => void add()}>추가</button>}>
      <div className="stack">
        <div className="field"><span>요일</span>
          <div className="row-wrap">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <button type="button" key={d} className={`btn btn-sm ${days.includes(d) ? 'btn-primary' : ''}`} aria-pressed={days.includes(d)} onClick={() => toggle(d)} style={{ minWidth: 44 }}>{WD[d]}</button>
            ))}
          </div>
        </div>
        <Field label="걸리는 시간">
          <div className="segmented" role="group">
            {[10, 15, 20, 30, 45, 60].map((m) => <button key={m} type="button" aria-pressed={minutes === m} onClick={() => setMinutes(m)}>{m}분</button>)}
          </div>
        </Field>
        {!!routines.length && (
          <div className="list" style={{ margin: '0 -16px' }}>
            {routines.map((r) => (
              <div key={r.id} className="list-row">
                <Repeat size={16} />
                <div className="grow"><div className="title">매주 {[1, 2, 3, 4, 5, 6, 0].filter((d) => r.weekdays.includes(d)).map((d) => WD[d]).join('·')}</div><div className="meta">{r.duration_minutes}분</div></div>
                <button className="icon-btn sm" aria-label="삭제" onClick={async () => { if (await run(() => del(`/api/tasks/routines/${r.id}`), '지웠어요.')) onChanged(); }}><Trash2 /></button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function DaySheet({ words, day, kind, onClose, onStudy, onChanged }: { words: Word[]; day: number; kind: Kind | null; onClose: () => void; onStudy: (w: Word[]) => void; onChanged: () => void }) {
  const run = useAction();
  const [edit, setEdit] = useState<{ id: string; word: string; meaning: string } | null>(null);
  async function save() {
    if (!edit) return;
    if (await run(() => patch(`/api/vocab/words/${edit.id}`, { word: edit.word.trim(), meaning: edit.meaning.trim() }))) { setEdit(null); onChanged(); }
  }
  return (
    <Dialog title={kind ? `Day ${day} · ${KIND[kind]}` : `Day ${day}`} onClose={onClose} footer={<button className="btn btn-primary" onClick={() => onStudy(words)}>이 Day 공부</button>}>
      <ul className="vb-words">
        {words.map((w, i) => (
          <li key={w.id} className={i > 0 && w.grp != null && w.grp === words[i - 1].grp ? 'is-mate' : undefined}>
            <button className="btn btn-icon btn-ghost" onClick={() => say(w.word)} aria-label="발음"><Volume2 /></button>
            {edit?.id === w.id ? (
              <form className="vb-edit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                <input value={edit.word} onChange={(e) => setEdit({ ...edit, word: e.target.value })} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="단어" />
                <input value={edit.meaning} onChange={(e) => setEdit({ ...edit, meaning: e.target.value })} aria-label="뜻" autoFocus />
                <div className="row"><button type="button" className="btn btn-sm" onClick={() => setEdit(null)}>취소</button><button className="btn btn-sm btn-primary">저장</button></div>
              </form>
            ) : (
              <button className="vb-words__t" onClick={() => setEdit({ id: w.id, word: w.word, meaning: w.meaning })} aria-label={`${w.word} 고치기`}>
                <span className="vb-words__head"><b>{w.word}</b><span className={`vb-dots b${Math.min(w.box, MASTERED)}`} aria-label={`${w.box}단계`}>{Array.from({ length: MASTERED }, (_, i) => <i key={i} className={i < w.box ? 'on' : ''} />)}</span></span>
                <Meaning text={w.meaning} />{w.example && <small>{w.example}</small>}
              </button>
            )}
            <button className="btn btn-icon btn-ghost" aria-label="지우기" onClick={async () => { if (await run(() => del(`/api/vocab/words/${w.id}`))) onChanged(); }}><Trash2 /></button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function BookSettings({ book, onClose, onDone, onDeleted }: { book: Book; onClose: () => void; onDone: () => void; onDeleted: () => void }) {
  const run = useAction();
  const [title, setTitle] = useState(book.title);
  const [pace, setPace] = useState(book.daily_days);
  return (
    <Dialog title="설정" onClose={onClose} footer={<><button className="btn btn-danger" onClick={async () => { if (window.confirm('단어장을 지울까요? 단어와 기록이 모두 사라져요.') && await run(() => del(`/api/vocab/books/${book.id}`), '지웠어요.')) onDeleted(); }}>단어장 지우기</button><button className="btn btn-primary" onClick={async () => { if (await run(() => patch(`/api/vocab/books/${book.id}`, { title, daily_days: pace }), '저장했어요.')) { onDone(); onClose(); } }}>저장</button></>}>
      <div className="stack">
        <Field label="이름"><input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="하루에 새 Day">
          <div className="segmented" role="group">
            {[1, 2, 3].map((n) => <button key={n} type="button" aria-pressed={pace === n} onClick={() => setPace(n)}>{n}개</button>)}
          </div>
        </Field>
      </div>
    </Dialog>
  );
}

const shuffle = <T,>(a: T[]) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const pickOne = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

/** The letters of `a` that differ from `b` (wonder / wander: the o), by the longest run they share. */
function diffMarks(a: string, b: string) {
  const n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: boolean[] = []; let i = 0, j = 0;
  while (i < n) {
    if (j < m && a[i] === b[j]) { out.push(false); i++; j++; }
    else if (j < m && L[i][j + 1] >= L[i + 1][j]) j++;
    else { out.push(true); i++; }
  }
  return out;
}
function Marked({ word, vs }: { word: string; vs?: string }) {
  if (!vs) return <>{word}</>;
  const d = diffMarks(word, vs);
  return <>{[...word].map((c, i) => (d[i] ? <mark key={i}>{c}</mark> : <span key={i}>{c}</span>))}</>;
}
/** The word's shape with only its first letter: u _ _ _ _ _ _ (a synonym set has several right words otherwise). */
const shapeOf = (w: string) => [...w].map((c, i) => (i === 0 || /[\s'’-]/.test(c) ? c : '_')).join(' ');

type Opt = { id: string; label: string };
type Q = { ask: 'word' | 'meaning'; prompt: string; tag?: string; opts: Opt[]; answer: string };

/**
 * One quiz question for a word, by the part of the book it is in:
 * 유의어 also asks which word means the same, 반의어 which is the opposite, 혼동어 and 파생어 which of the look-alikes
 * (or the family) has this meaning; wrong meanings come from the same look-alikes where that is the trap.
 */
/** A meaning's senses (다의어 ①②③…, otherwise the comma-separated meanings), plain. */
const sensesOf = (t: string) => {
  const body = t.replace(/(^|\s)(명|동|형|부|전)\s/g, '$1').trim();
  const parts = /[①-⑳]/.test(body) ? body.split(/\s*[①-⑳]\s*/) : body.split(/\s*[,;]\s*/);
  return [...new Set(parts.map((x) => x.replace(/[,;]\s*$/, '').trim()).filter((x) => x.length > 0))];
};
type DStep =
  | { type: 'pick'; q: Q }
  | { type: 'multi'; title: string; prompt: string; ask: 'word' | 'meaning'; opts: Opt[]; answers: string[] }
  | { type: 'type'; title: string; prompt: string; hint?: string; example?: string; answer: string };
/**
 * 꼼꼼히: each word tested by what kind of word it is in this book, in two steps, both right to count —
 * 다의어 every sense, 유의어 / 반의어 every word of its set, 혼동어 both ways (spelling from meaning, meaning from
 * spelling), 파생어 its spelling from the family, the rest the meaning and then the spelling (or the example's blank).
 */
function makeDeep(cur: Word, pool: Word[], groups: Map<number, Word[]>, parts: Part[]): DStep[] {
  const k = kindOf(parts, cur.day);
  const mates = matesOf(groups, cur);
  const others = pool.filter((w) => w.id !== cur.id && (cur.grp == null || w.grp !== cur.grp) && w.word.toLowerCase() !== cur.word.toLowerCase());
  const exRe = new RegExp(`\\b${cur.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\w*`, 'i');
  const blank = cur.example && exRe.test(cur.example) ? cur.example.replace(exRe, '_____') : '';
  const meaningQ = makeQ(cur, pool, groups, []);
  const spell: DStep = blank
    ? { type: 'type', title: '예문 빈칸', prompt: plainMeaning(cur.meaning), example: blank, answer: cur.word }
    : { type: 'type', title: '철자', prompt: plainMeaning(cur.meaning), hint: shapeOf(cur.word), answer: cur.word };
  const pickWords = (title: string, right: Word[]): DStep => {
    const seen = new Set([cur.word.toLowerCase(), ...right.map((w) => w.word.toLowerCase())]);
    const wrong: Opt[] = [];
    for (const w of shuffle(others)) { if (wrong.length >= Math.max(3, 6 - right.length)) break; const l = w.word.toLowerCase(); if (seen.has(l)) continue; seen.add(l); wrong.push({ id: w.id, label: w.word }); }
    return { type: 'multi', title, prompt: cur.word, ask: 'word', answers: right.map((w) => w.id), opts: shuffle([...right.map((w) => ({ id: w.id, label: w.word })), ...wrong]) };
  };
  if (k === 'multi') {
    const mine = sensesOf(cur.meaning).slice(0, 8);
    const seen = new Set(mine);
    const wrong: Opt[] = [];
    for (const w of shuffle(others.filter((x) => kindOf(parts, x.day) === 'multi').concat(shuffle(others)))) {
      if (wrong.length >= Math.max(3, 7 - mine.length)) break;
      const sense = pickOne(sensesOf(w.meaning));
      if (!sense || seen.has(sense)) continue; seen.add(sense); wrong.push({ id: `x${wrong.length}`, label: sense });
    }
    const right = mine.map((m, i) => ({ id: `r${i}`, label: m }));
    return [{ type: 'multi', title: `뜻 모두 고르기 · ${mine.length}개`, prompt: cur.word, ask: 'meaning', answers: right.map((o) => o.id), opts: shuffle([...right, ...wrong]) }, spell];
  }
  if ((k === 'syn' || k === 'ant') && mates.length) return [{ type: 'pick', q: meaningQ }, pickWords(`${KIND[k]} 모두 고르기 · ${mates.length}개`, mates)];
  if (k === 'conf' && mates.length) {
    const toWord: Q = { ask: 'meaning', prompt: cur.meaning, tag: '혼동어 · 철자', answer: cur.id, opts: shuffle([{ id: cur.id, label: cur.word }, ...mates.slice(0, 4).map((w) => ({ id: w.id, label: w.word }))]) };
    const toMean: Q = { ask: 'word', prompt: cur.word, tag: '혼동어 · 뜻', answer: cur.id, opts: shuffle([{ id: cur.id, label: shortMeaning(cur.meaning) }, ...mates.filter((w) => shortMeaning(w.meaning) !== shortMeaning(cur.meaning)).slice(0, 4).map((w) => ({ id: w.id, label: shortMeaning(w.meaning) }))]) };
    return [{ type: 'pick', q: toWord }, { type: 'pick', q: toMean }];
  }
  if (k === 'deriv' && mates.length) {
    const root = mates[0];
    // which of the family has this meaning, then its spelling written out from the meaning
    const fam: Q = { ask: 'meaning', prompt: cur.meaning, tag: '파생어 · 가족 중에서', answer: cur.id, opts: shuffle([{ id: cur.id, label: cur.word }, ...mates.slice(0, 4).map((w) => ({ id: w.id, label: w.word }))]) };
    return [{ type: 'pick', q: fam }, { type: 'type', title: '파생어 철자', prompt: plainMeaning(cur.meaning), hint: `${root.word} 가족 · ${shapeOf(cur.word)}`, answer: cur.word }];
  }
  return [{ type: 'pick', q: meaningQ }, spell];
}

function makeQ(cur: Word, pool: Word[], groups: Map<number, Word[]>, parts: Part[]): Q {
  const k = kindOf(parts, cur.day);
  const mates = matesOf(groups, cur);
  // never a wrong choice that is also right: the same word met in another set, or a word sharing the meaning
  const head = (w: Word) => plainMeaning(w.meaning).split(/[,(]/)[0].trim();
  const same = new Set([cur, ...mates].map((w) => w.word.toLowerCase()));
  for (const w of pool) if (same.has(w.word.toLowerCase())) for (const m of matesOf(groups, w)) same.add(m.word.toLowerCase());
  const heads = new Set([cur, ...mates].map(head).filter(Boolean));
  const outside = pool.filter((w) => w.id !== cur.id && (cur.grp == null || w.grp !== cur.grp) && !same.has(w.word.toLowerCase()) && !heads.has(head(w)));
  const near = outside.filter((w) => kindOf(parts, w.day) === k);
  const others = near.length >= 6 ? near : outside;
  const fill = (first: Opt[], from: Word[], label: (w: Word) => string, avoid: string[] = []) => {
    const seen = new Set([...first.map((o) => o.label), ...avoid]);
    const out = [...first];
    for (const w of shuffle(from)) { if (out.length >= 4) break; const l = label(w); if (!l || seen.has(l)) continue; seen.add(l); out.push({ id: w.id, label: l }); }
    return shuffle(out);
  };
  const r = Math.random();
  if ((k === 'syn' || k === 'ant') && mates.length && r < 0.5) {
    const m = pickOne(mates);
    return { ask: 'word', prompt: cur.word, tag: KIND[k], answer: m.id, opts: fill([{ id: m.id, label: m.word }], others, (w) => w.word, [cur.word]) };
  }
  if ((k === 'conf' || k === 'deriv') && mates.length && r < 0.65) {
    return { ask: 'meaning', prompt: cur.meaning, tag: KIND[k], answer: cur.id, opts: fill([{ id: cur.id, label: cur.word }, ...shuffle(mates).slice(0, 3).map((w) => ({ id: w.id, label: w.word }))], others, (w) => w.word) };
  }
  // the meaning of the word: for look-alikes, families and opposites the group's own meanings are the wrong choices
  const traps = k === 'conf' || k === 'deriv' || k === 'ant' ? mates : [];
  if (k === 'multi' || Math.random() < 0.55) {
    const lab = (w: Word) => (k === 'multi' ? shortMeaning(w.meaning) : w.meaning);
    const first = [{ id: cur.id, label: lab(cur) }, ...traps.filter((w) => w.meaning && lab(w) !== lab(cur)).slice(0, 2).map((w) => ({ id: w.id, label: lab(w) }))];
    return { ask: 'word', prompt: cur.word, answer: cur.id, opts: fill(first, others, lab) };
  }
  // the word for a meaning: a synonym of it would be right too, so those are left out
  const first = [{ id: cur.id, label: cur.word }, ...traps.slice(0, 2).map((w) => ({ id: w.id, label: w.word }))];
  return { ask: 'meaning', prompt: cur.meaning, answer: cur.id, opts: fill(first, others, (w) => w.word) };
}

/** A word's group in one line: = undergo, suffer (유의어) / ↔ exclude / ≠ wander / + justify, justice. */
function Rel({ w, groups, parts }: { w: Word; groups: Map<number, Word[]>; parts: Part[] }) {
  const k = kindOf(parts, w.day); const mates = matesOf(groups, w);
  if (!k || !mates.length || !REL[k]) return null;
  return <span className={`vb-rel vb-rel--${k}`}><i>{REL[k]}</i>{mates.map((m) => (k === 'conf' ? <b key={m.id}><Marked word={m.word} vs={w.word} /></b> : <b key={m.id}>{m.word}</b>))}</span>;
}

/** A whole group at once (a synonym set, an opposite pair, look-alikes, a family): how the book means them to be learnt. */
function GroupCard({ list, kind }: { list: Word[]; kind: Kind | null }) {
  if (kind === 'ant' && list.length === 2) {
    return (
      <div className="vb-group vb-group--ant">
        {list.map((w, i) => [
          i === 1 && <i key="vs" className="vb-group__vs" aria-hidden>↔</i>,
          <button key={w.id} className="vb-group__half" onClick={() => say(w.word)}>
            <b>{w.word}</b><Meaning text={w.meaning} />{w.example && <small>{w.example}</small>}
          </button>,
        ])}
      </div>
    );
  }
  const head = kind === 'syn' && list[0] ? plainMeaning(list[0].meaning).split(/[,，]/)[0].trim() : '';
  return (
    <div className={`vb-group vb-group--${kind ?? 'one'}`}>
      {head && <div className="vb-group__head">{head}</div>}
      {list.map((w, i) => (
        <button key={w.id} className="vb-group__row" onClick={() => say(w.word)}>
          <b>{kind === 'conf' && list.length > 1 ? <Marked word={w.word} vs={list[i === 0 ? 1 : 0].word} /> : w.word}</b>
          <Meaning text={w.meaning} className={kind === 'multi' ? 'is-multi' : undefined} />
          {w.example && kind !== 'syn' && <small>{w.example}</small>}
        </button>
      ))}
    </div>
  );
}

/**
 * One round. Each word's first answer is what counts (sent at the end); a missed word comes back later in the round
 * until it is right, so the round ends with every word known once. Today's round also hands in the 단어 homework.
 */
function Study({ bookId, title, today, homework, words, pool, parts, onClose, kiosk = false }: { bookId: string; title: string; today: boolean; homework: number; words: Word[]; pool: Word[]; parts: Part[]; onClose: () => void; kiosk?: boolean }) {
  const run = useAction();
  const qc = useQueryClient();
  const groups = useMemo(() => groupsOf(pool.length ? pool : words), [pool, words]);
  const fresh = words.filter((w) => w.box === 0);
  // the new words' groups, in book order, for 묶음
  const sets = useMemo(() => {
    const seen = new Set<string>(); const out: Word[][] = [];
    for (const w of [...fresh].sort((a, b) => a.day - b.day || a.no - b.no)) {
      const key = w.grp != null ? `g${w.grp}` : w.id;
      if (seen.has(key)) continue; seen.add(key);
      out.push(w.grp != null ? groups.get(w.grp) ?? [w] : [w]);
    }
    return out;
  }, [words]); // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState<Mode | null>(null);
  const [setAt, setSetAt] = useState(0);
  const [queue, setQueue] = useState<Word[]>(() => shuffle(words));
  const [first, setFirst] = useState<Map<string, boolean>>(new Map());
  const [tries, setTries] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [checked, setChecked] = useState<null | boolean>(null);
  const [autoSay, setAutoSay] = useState(true);
  const [saved, setSaved] = useState(false);
  const [handIn, setHandIn] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  // 틀린 것 다시 is practice: the boxes already moved with the first round
  const [practice, setPractice] = useState(false);
  const startedAt = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cur = mode === 'learn' ? undefined : queue[0];
  const done = mode && mode !== 'learn' && !cur;
  const total = words.length;
  const q = useMemo(() => (cur && mode === 'quiz' ? makeQ(cur, pool.length >= 4 ? pool : words, groups, parts) : null), [cur?.id, mode, tries]); // eslint-disable-line react-hooks/exhaustive-deps
  const kind = cur ? kindOf(parts, cur.day) : null;
  const mates = cur ? matesOf(groups, cur) : [];
  // 꼼꼼히: the word's steps, which one is on, whether all so far were right, and the current answer
  const steps = useMemo(() => (cur && mode === 'deep' ? makeDeep(cur, pool.length >= 4 ? pool : words, groups, parts) : []), [cur?.id, mode, tries]); // eslint-disable-line react-hooks/exhaustive-deps
  const [dAt, setDAt] = useState(0);
  const [dOk, setDOk] = useState(true);
  const [dSel, setDSel] = useState<string[]>([]);
  const [dDone, setDDone] = useState<null | boolean>(null);
  useEffect(() => { setDAt(0); setDOk(true); setDSel([]); setDDone(null); }, [cur?.id, tries]);
  const dStep = steps[dAt];
  const dNext = (ok: boolean) => {
    const all = dOk && ok;
    if (dAt + 1 < steps.length) { setDOk(all); setDAt((i) => i + 1); setDSel([]); setDDone(null); setPicked(null); setTyped(''); return; }
    answer(all);
  };

  useEffect(() => { if (cur && mode && autoSay && mode !== 'write' && (mode !== 'quiz' || q?.ask === 'word')) say(cur.word); }, [cur?.id, mode, tries]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (mode === 'write') inputRef.current?.focus(); }, [cur?.id, mode, tries]);
  const begin = (m: Mode) => { if (startedAt.current == null) startedAt.current = Date.now(); setMode(m); };

  function answer(correct: boolean) {
    if (!cur) return;
    setFirst((m) => (m.has(cur.id) ? m : new Map(m).set(cur.id, correct)));
    // a miss comes back a few words later
    setQueue((q) => { const rest = q.slice(1); if (correct) return rest; const at = Math.min(rest.length, 3); return [...rest.slice(0, at), cur, ...rest.slice(at)]; });
    setFlipped(false); setPicked(null); setTyped(''); setChecked(null); setTries((t) => t + 1);
  }

  async function submit() {
    setHandIn('busy');
    // handing homework in is like any other: it must be me
    if (homework > 0 && !kiosk) {
      const me = await confirmMe();
      if (!me.ok) { setHandIn('failed'); void run(async () => { throw new Error(me.reason); }); return; }
    }
    const r = await run(() => post<{ done: number; title: string }>(`/api/vocab/books/${bookId}/done`, { started_at: new Date(startedAt.current ?? Date.now()).toISOString(), ended_at: new Date().toISOString() }));
    if (!r) { setHandIn('failed'); return; }
    setHandIn('done');
    if (r.done) { publishAnimation(r.title, 'done'); if (kiosk) askFocus({ title: r.title, startedAt: new Date(startedAt.current ?? Date.now()).toISOString() }); }
    for (const k of ['tasks', 'planner', 'study', 'dashboard', 'vocab-books']) void qc.invalidateQueries({ queryKey: [k] });
  }

  // 한 만큼 저장: each first answer is saved a moment after it is given (not only at the end), so leaving, a break, the
  // screen going off or the app closing keeps every word answered so far; the time spent is kept too
  const sent = useRef(new Set<string>());
  const firstRef = useRef(first);
  firstRef.current = first;
  async function flush(): Promise<boolean> {
    if (practice) return true;
    const rows = [...firstRef.current.entries()].filter(([id]) => !sent.current.has(id));
    if (!rows.length) return true;
    rows.forEach(([id]) => sent.current.add(id));
    const ok = await post('/api/vocab/grades', { results: rows.map(([id, correct]) => ({ id, correct })) }).then(() => true, () => false);
    if (!ok) rows.forEach(([id]) => sent.current.delete(id));
    return ok;
  }
  useEffect(() => {
    if (practice || !first.size) return;
    const t = window.setTimeout(() => void flush(), 1500);
    return () => window.clearTimeout(t);
  }, [first]); // eslint-disable-line react-hooks/exhaustive-deps
  const timeSent = useRef(false);
  const doneRef = useRef(done);
  doneRef.current = done;
  const keepTime = () => {
    // a finished round hands its time in with the homework (/done); only a left one is kept here
    if (timeSent.current || !startedAt.current || doneRef.current) return;
    const ended = Date.now();
    if (ended - startedAt.current < 60_000) return;
    timeSent.current = true;
    void post(`/api/vocab/books/${bookId}/time`, { started_at: new Date(startedAt.current).toISOString(), ended_at: new Date(ended).toISOString() }).catch(() => { timeSent.current = false; });
  };
  useEffect(() => {
    const away = () => { if (document.visibilityState === 'hidden') { void flush(); keepTime(); } };
    document.addEventListener('visibilitychange', away);
    window.addEventListener('pagehide', away);
    return () => { document.removeEventListener('visibilitychange', away); window.removeEventListener('pagehide', away); void flush(); keepTime(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!done || saved || practice || !first.size) return;
    setSaved(true);
    void (async () => {
      const ok = await flush();
      if (!ok) { setSaved(false); if (today) setHandIn('failed'); return; }
      if (today) await submit();
    })();
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps
  // leaving in the middle keeps what was answered so far (and the time)
  const close = () => {
    if (!saved && !practice && first.size) { setSaved(true); keepTime(); void flush().finally(onClose); return; }
    keepTime();
    onClose();
  };
  const retry = async () => {
    if (!saved) {
      const ok = await flush();
      if (!ok) return;
      setSaved(true);
    }
    await submit();
  };

  const right = [...first.values()].filter(Boolean).length;
  const missed = words.filter((w) => first.get(w.id) === false);
  const set = sets[setAt];
  const learnedInSession = useRef(new Set<string>());
  useEffect(() => {
    if (mode !== 'learn' || !set?.length) return;
    const ids = set.map((w) => w.id).filter((id) => !learnedInSession.current.has(id));
    if (!ids.length) return;
    ids.forEach((id) => learnedInSession.current.add(id));
    void post('/api/vocab/seen', { ids }).catch(() => { ids.forEach((id) => learnedInSession.current.delete(id)); });
  }, [mode, setAt]); // eslint-disable-line react-hooks/exhaustive-deps


  return createPortal(
    <div className="vb-study" role="dialog" aria-label={title}>
      <div className="vb-study__top">
        <button className="btn btn-icon btn-ghost" onClick={close} aria-label="닫기"><X /></button>
        <b>{title}</b>
        <span className="vb-study__n">{mode === 'learn' ? `${setAt + 1} / ${sets.length}` : mode && !done ? `${total - new Set(queue.map((w) => w.id)).size + 1} / ${total}` : `${total}단어`}</span>
      </div>
      {mode && !done && <div className="vb-study__bar"><i style={{ width: `${mode === 'learn' ? ((setAt + 1) / Math.max(1, sets.length)) * 100 : (first.size / Math.max(1, total)) * 100}%` }} /></div>}

      {!mode && (
        <div className="vb-pick">
          {!!sets.length && <button className="vb-pick__b is-first" onClick={() => begin('learn')}><b>묶음</b><span>새 단어 {fresh.length}개 · {sets.length}묶음</span></button>}
          {([['deep', '퀴즈'], ['card', '카드'], ['write', '쓰기']] as const).map(([m, l]) => (
            <button key={m} className="vb-pick__b" onClick={() => begin(m)}><b>{l}</b></button>
          ))}
          <label className="vb-pick__say"><input type="checkbox" checked={autoSay} onChange={(e) => setAutoSay(e.target.checked)} /> 발음 자동으로</label>
        </div>
      )}

      {mode === 'learn' && set && (
        <div className="vb-stage">
          {(() => { const k = kindOf(parts, set[0].day); return k ? <span className="vb-tag">{KIND[k]} · Day {set[0].day}</span> : null; })()}
          <GroupCard key={setAt} list={set} kind={kindOf(parts, set[0].day)} />
          <div className="vb-actions">
            <button className="btn btn-lg" disabled={setAt === 0} onClick={() => setSetAt((i) => i - 1)}>이전</button>
            {setAt < sets.length - 1
              ? <button className="btn btn-lg btn-primary" onClick={() => setSetAt((i) => i + 1)}>다음</button>
              : <button className="btn btn-lg btn-primary" onClick={() => setMode('deep')}>퀴즈</button>}
          </div>
        </div>
      )}

      {mode === 'card' && cur && (
        <div className="vb-stage">
          <button className={`vb-card${flipped ? ' is-flipped' : ''}`} onClick={() => setFlipped((f) => !f)}>
            <span className="vb-card__face">{kind && <span className="vb-tag">{KIND[kind]}</span>}<b className="vb-word">{cur.word}</b></span>
            <span className="vb-card__face vb-card__back"><b className="vb-word sm">{cur.word}</b><Meaning text={cur.meaning} className={`vb-mean${kind === 'multi' ? ' is-multi' : ''}`} /><Rel w={cur} groups={groups} parts={parts} />{cur.example && <small>{cur.example}</small>}</span>
          </button>
          <div className="vb-actions">
            <button className="btn btn-icon btn-lg" onClick={() => say(cur.word)} aria-label="발음"><Volume2 /></button>
            <button className="btn btn-lg vb-no" onClick={() => answer(false)}>몰라요</button>
            <button className="btn btn-lg btn-primary" onClick={() => answer(true)}>알아요</button>
          </div>
        </div>
      )}

      {mode === 'quiz' && cur && q && (
        <div className="vb-stage">
          <div className="vb-q">
            {q.tag && <span className="vb-tag">{q.tag}</span>}
            {q.ask === 'word' ? <b className="vb-word">{q.prompt}</b> : <Meaning text={q.prompt} className="vb-mean big" />}
          </div>
          <div className="vb-opts">
            {q.opts.map((o) => {
              const state = picked ? (o.id === q.answer ? ' is-right' : o.id === picked ? ' is-wrong' : ' is-dim') : '';
              return (
                <button key={o.id} className={`vb-opt${state}`} disabled={Boolean(picked)} onClick={() => {
                  setPicked(o.id);
                  if (q.ask === 'meaning') say(cur.word);
                  if (o.id === q.answer) window.setTimeout(() => answer(true), 600);
                }}>{q.ask === 'word' && q.tag == null ? <Meaning text={o.label} className={kind === 'multi' ? 'is-multi' : undefined} /> : o.label}</button>
              );
            })}
          </div>
          {picked && picked !== q.answer && (
            <div className="vb-reveal">
              <GroupCard list={cur.grp != null ? groups.get(cur.grp) ?? [cur] : [cur]} kind={kind} />
            </div>
          )}
          {picked && picked !== q.answer && <div className="vb-actions"><button className="btn btn-lg btn-primary" onClick={() => answer(false)}>다음</button></div>}
        </div>
      )}

      {mode === 'write' && cur && (
        <form className="vb-stage" onSubmit={(e) => {
          e.preventDefault();
          if (checked != null) { answer(checked); return; }
          const ok = sameWord(typed, cur.word);
          setChecked(ok); say(cur.word);
          if (ok) window.setTimeout(() => answer(true), 650);
        }}>
          <div className="vb-q">
            {kind && <span className="vb-tag">{KIND[kind]}</span>}
            {kind === 'ant' && mates[0] && <b className="vb-pair">{mates[0].word} <i>↔</i></b>}
            <Meaning text={cur.meaning} className="vb-mean big" />
            {kind !== 'ant' && mates.length > 0 && <span className="vb-shape" aria-hidden>{shapeOf(cur.word)}</span>}
            {cur.example && <small className="vb-ex">{cur.example.replace(new RegExp(cur.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '____')}</small>}
          </div>
          <input ref={inputRef} className={`vb-type${checked === true ? ' is-right' : checked === false ? ' is-wrong' : ''}`} value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} lang="en" readOnly={checked != null} />
          {checked === false && <p className="vb-answer"><X /> {cur.word}</p>}
          {checked === false && <Rel w={cur} groups={groups} parts={parts} />}
          <div className="vb-actions">
            {checked == null && <button type="button" className="btn btn-lg" onClick={() => { setChecked(false); say(cur.word); }}>모르겠어요</button>}
            <button className="btn btn-lg btn-primary" type="submit">{checked == null ? '확인' : '다음'}</button>
          </div>
        </form>
      )}

      {mode === 'deep' && cur && dStep && (
        <div className="vb-stage">
          <div className="vb-steps" aria-hidden>{steps.map((_, i) => <i key={i} className={i < dAt ? 'is-done' : i === dAt ? 'is-on' : ''} />)}</div>
          {dStep.type === 'pick' && (() => { const q2 = dStep.q; return (
            <>
              <div className="vb-q">
                {(q2.tag ?? (kind ? KIND[kind] : null)) && <span className="vb-tag">{q2.tag ?? KIND[kind!]}</span>}
                {q2.ask === 'word' ? <b className="vb-word">{q2.prompt}</b> : <Meaning text={q2.prompt} className="vb-mean big" />}
              </div>
              <div className="vb-opts">
                {q2.opts.map((o) => {
                  const st = picked ? (o.id === q2.answer ? ' is-right' : o.id === picked ? ' is-wrong' : ' is-dim') : '';
                  return <button key={o.id} className={`vb-opt${st}`} disabled={Boolean(picked)} onClick={() => { setPicked(o.id); if (q2.ask === 'meaning') say(cur.word); if (o.id === q2.answer) window.setTimeout(() => dNext(true), 550); }}>{q2.ask === 'word' ? <Meaning text={o.label} /> : o.label}</button>;
                })}
              </div>
              {picked && picked !== q2.answer && <div className="vb-reveal"><GroupCard list={cur.grp != null ? groups.get(cur.grp) ?? [cur] : [cur]} kind={kind} /></div>}
              {picked && picked !== q2.answer && <div className="vb-actions"><button className="btn btn-lg btn-primary" onClick={() => dNext(false)}>다음</button></div>}
            </>
          ); })()}
          {dStep.type === 'multi' && (
            <>
              <div className="vb-q">
                <span className="vb-tag">{dStep.title}</span>
                <b className="vb-word">{dStep.prompt}</b>
              </div>
              <div className="vb-opts is-multi">
                {dStep.opts.map((o) => {
                  const on = dSel.includes(o.id);
                  const right = dStep.answers.includes(o.id);
                  const st = dDone == null ? (on ? ' is-on' : '') : right ? ' is-right' : on ? ' is-wrong' : ' is-dim';
                  return <button key={o.id} className={`vb-opt${st}`} aria-pressed={on} disabled={dDone != null} onClick={() => setDSel((l) => (on ? l.filter((x) => x !== o.id) : [...l, o.id]))}>{o.label}</button>;
                })}
              </div>
              {dDone === false && <div className="vb-reveal"><Meaning text={cur.meaning} className={`vb-mean${kind === 'multi' ? ' is-multi' : ''}`} /><Rel w={cur} groups={groups} parts={parts} /></div>}
              <div className="vb-actions">
                {dDone == null
                  ? <button className="btn btn-lg btn-primary" disabled={!dSel.length} onClick={() => { const ok = dSel.length === dStep.answers.length && dSel.every((x) => dStep.answers.includes(x)); setDDone(ok); say(cur.word); if (ok) window.setTimeout(() => dNext(true), 650); }}>확인</button>
                  : dDone === false && <button className="btn btn-lg btn-primary" onClick={() => dNext(false)}>다음</button>}
              </div>
            </>
          )}
          {dStep.type === 'type' && (
            <form onSubmit={(e) => { e.preventDefault(); if (dDone != null) { dNext(dDone); return; } const ok = sameWord(typed, dStep.answer); setDDone(ok); say(cur.word); if (ok) window.setTimeout(() => dNext(true), 650); }}>
              <div className="vb-q">
                <span className="vb-tag">{dStep.title}</span>
                <Meaning text={dStep.prompt} className="vb-mean big" />
                {dStep.example && <small className="vb-ex">{dStep.example}</small>}
                {dStep.hint && <span className="vb-shape" aria-hidden>{dStep.hint}</span>}
              </div>
              <input autoFocus className={`vb-type${dDone === true ? ' is-right' : dDone === false ? ' is-wrong' : ''}`} value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} lang="en" readOnly={dDone != null} />
              {dDone === false && <p className="vb-answer"><X /> {dStep.answer}</p>}
              <div className="vb-actions">
                {dDone == null && <button type="button" className="btn btn-lg" onClick={() => { setDDone(false); say(cur.word); }}>모르겠어요</button>}
                <button className="btn btn-lg btn-primary" type="submit">{dDone == null ? '확인' : '다음'}</button>
              </div>
            </form>
          )}
        </div>
      )}

      {done && (
        <div className="vb-end">
          <div className="vb-end__ring"><Check /></div>
          <b className="vb-end__big">{right} / {first.size}</b>
          <span className="muted">처음에 맞힌 단어</span>
          {!!missed.length && (
            <ul className="vb-preview">
              {missed.map((w) => <li key={w.id}><b>{w.word}</b><span>{plainMeaning(w.meaning)}</span></li>)}
            </ul>
          )}
          <div className="vb-actions">
            {!!missed.length && <button className="btn btn-lg" onClick={() => { setQueue(shuffle(missed)); setFirst(new Map()); setPractice(true); }}>틀린 것 다시</button>}
            {today && handIn === 'failed' && <button className="btn btn-lg" onClick={() => void retry()}>제출</button>}
            <button className="btn btn-lg btn-primary" disabled={handIn === 'busy'} onClick={close}>끝</button>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

/**
 * 키오스크 단어: a 단어 homework's round for today opens at once (the Days due and the review), on the iPad,
 * pronunciation and typing as on the site; finishing it hands the homework in.
 */
export function VocabRun({ bookId, onClose }: { bookId: string; onClose: () => void }) {
  const run = useAction();
  const qc = useQueryClient();
  const books = useQuery({ queryKey: ['vocab-books'], queryFn: () => get<Book[]>('/api/vocab/books') });
  const words = useQuery({ queryKey: ['vocab-words', bookId], queryFn: () => get<Word[]>(`/api/vocab/books/${bookId}/words`) });
  const book = books.data?.find((b) => b.id === bookId);
  const [study, setStudy] = useState<{ words: Word[]; title: string } | null>(null);
  const went = useRef(false);
  useEffect(() => {
    if (!book || went.current) return;
    went.current = true;
    void (async () => {
      const r = await run(() => get<{ words: Word[]; fresh: Word[]; newDays?: number[] }>(`/api/vocab/books/${bookId}/study`));
      if (!r) { onClose(); return; }
      const all = [...r.fresh, ...r.words];
      if (!all.length) {
        // today's words were done already: the homework is handed in as it is
        const d = book.homework ? await run(() => post<{ done: number; title: string }>(`/api/vocab/books/${bookId}/done`, {}), '오늘 단어를 다 했어요.') : null;
        if (!book.homework) await run(async () => { throw new Error('오늘 할 단어를 다 했어요.'); });
        if (d?.done) publishAnimation(d.title, 'done');
        for (const k of ['tasks', 'week', 'vocab-books']) void qc.invalidateQueries({ queryKey: [k] });
        onClose(); return;
      }
      setStudy({ words: all, title: r.newDays?.length ? `Day ${r.newDays.join(', ')}${r.words.length ? ` + 복습 ${r.words.length}` : ''}` : `복습 ${r.words.length}` });
    })();
  }, [book?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (books.isError) { onClose(); return null; }
  if (!study || !book) return null;
  return <Study kiosk bookId={bookId} title={study.title} today homework={book.homework ?? 0} words={study.words} pool={words.data ?? []} parts={book.parts ?? []}
    onClose={() => { for (const k of ['tasks', 'week', 'vocab-books', 'managed-day']) void qc.invalidateQueries({ queryKey: [k] }); onClose(); }} />;
}
