import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Languages, Plus, Trash2, Volume2, X } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { parseWords, sameWord } from '../lib/vocabParse';
import { Dialog, Empty, Field, Skeleton, useAction } from '../components/ui';

type Book = { id: string; title: string; daily_days: number; total: number; learning: number; mastered: number; due: number; days: number };
type Word = { id: string; day: number; no: number; word: string; meaning: string; example: string; box: number; wrong: number; due?: string | null };
type Mode = 'card' | 'quiz' | 'write';
const MASTERED = 6;

/** Pronounced in English (on an iPad the voice comes out at once). */
function say(text: string) {
  try {
    if (!('speechSynthesis' in window)) return;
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

function Books() {
  const run = useAction();
  const nav = useNavigate();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['vocab-books'], queryFn: () => get<Book[]>('/api/vocab/books') });
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('블랙라벨 커넥티드 VOCA');

  async function create(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => post<{ id: string }>('/api/vocab/books', { title }), '단어장을 만들었어요.');
    if (r) { setAdding(false); await refetch(); nav(`/vocab/${r.id}`); }
  }

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div><h1>단어</h1></div>
        <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus /> 단어장 추가</button>
      </div>
      {isLoading ? <Skeleton h={120} /> : !data?.length ? (
        <Empty icon={<Languages />} title="단어장이 없어요" action={<button className="btn btn-primary" onClick={() => setAdding(true)}><Plus /> 단어장 추가</button>} />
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
      {adding && (
        <Dialog title="단어장 추가" onClose={() => setAdding(false)} footer={<button className="btn btn-primary" form="vb-new" type="submit">만들기</button>}>
          <form id="vb-new" onSubmit={create} className="stack">
            <Field label="이름"><input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></Field>
          </form>
        </Dialog>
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
  const books = useQuery({ queryKey: ['vocab-books'], queryFn: () => get<Book[]>('/api/vocab/books') });
  const book = books.data?.find((b) => b.id === id);
  const words = useQuery({ queryKey: ['vocab-words', id], queryFn: () => get<Word[]>(`/api/vocab/books/${id}/words`) });
  const [adding, setAdding] = useState(false);
  const [openDay, setOpenDay] = useState<number | null>(null);
  const [study, setStudy] = useState<{ words: Word[]; title: string } | null>(null);
  const [settings, setSettings] = useState(false);

  const byDay = useMemo(() => {
    const m = new Map<number, Word[]>();
    for (const w of words.data ?? []) m.set(w.day, [...(m.get(w.day) ?? []), w]);
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [words.data]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['vocab-books'] }); void qc.invalidateQueries({ queryKey: ['vocab-words', id] }); };

  async function startToday() {
    const r = await run(() => get<{ words: Word[]; fresh: Word[]; newDays?: number[] }>(`/api/vocab/books/${id}/study`));
    if (!r) return;
    const all = [...r.fresh, ...r.words];
    if (!all.length) { await run(async () => { throw new Error('오늘 할 단어를 다 했어요.'); }); return; }
    setStudy({ words: all, title: r.newDays?.length ? `Day ${r.newDays.join(', ')}${r.words.length ? ` + 복습 ${r.words.length}` : ''}` : `복습 ${r.words.length}` });
  }
  async function startWrong() {
    const r = await run(() => get<{ words: Word[] }>(`/api/vocab/books/${id}/study?wrong=1`));
    if (r?.words.length) setStudy({ words: r.words, title: '틀린 단어' });
    else if (r) await run(async () => { throw new Error('틀린 단어가 없어요.'); });
  }

  if (books.isLoading || words.isLoading) return <div className="page page-narrow"><Skeleton h={200} /></div>;
  if (!book) return <div className="page page-narrow"><Empty title="단어장을 찾을 수 없어요" action={<button className="btn" onClick={() => nav('/vocab')}>단어장 목록</button>} /></div>;
  const todayCount = book.due;
  const nextDay = (byDay.at(-1)?.[0] ?? 0) + 1;

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div className="vb-head">
          <button className="btn btn-icon btn-ghost" onClick={() => nav('/vocab')} aria-label="단어장 목록"><ArrowLeft /></button>
          <h1>{book.title}</h1>
        </div>
        <div className="row">
          <button className="btn" onClick={() => setSettings(true)}>설정</button>
          <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus /> 단어 추가</button>
        </div>
      </div>

      <section className="vb-hero">
        <div className="vb-stats">
          <div><b>{book.total}</b><span>전체</span></div>
          <div><b>{book.learning - book.mastered}</b><span>외우는 중</span></div>
          <div><b>{book.mastered}</b><span>외움</span></div>
          <div><b>{todayCount}</b><span>오늘 복습</span></div>
        </div>
        <Progress total={book.total} learning={book.learning} mastered={book.mastered} />
        <div className="vb-hero__go">
          <button className="btn btn-primary btn-lg" onClick={() => void startToday()} disabled={!book.total}>오늘 단어</button>
          <button className="btn btn-lg" onClick={() => void startWrong()} disabled={!book.total}>틀린 단어</button>
        </div>
      </section>

      {!byDay.length ? (
        <Empty icon={<Languages />} title="단어가 없어요" action={<button className="btn btn-primary" onClick={() => setAdding(true)}><Plus /> 단어 추가</button>} />
      ) : (
        <div className="vb-days">
          {byDay.map(([day, list]) => {
            const m = list.filter((w) => w.box >= MASTERED).length, l = list.filter((w) => w.box > 0).length;
            return (
              <button key={day} className={`vb-day${l === 0 ? ' is-new' : m === list.length ? ' is-done' : ''}`} onClick={() => setOpenDay(day)}>
                <b>Day {day}</b>
                <Progress total={list.length} learning={l} mastered={m} />
                <small>{list.length}단어</small>
              </button>
            );
          })}
        </div>
      )}

      {openDay != null && (
        <DaySheet
          words={byDay.find(([d]) => d === openDay)?.[1] ?? []}
          day={openDay}
          onClose={() => setOpenDay(null)}
          onStudy={(ws) => { setOpenDay(null); setStudy({ words: ws, title: `Day ${openDay}` }); }}
          onChanged={refresh}
        />
      )}
      {adding && <AddWords bookId={id} nextDay={nextDay} onClose={() => setAdding(false)} onDone={refresh} />}
      {settings && <BookSettings book={book} onClose={() => setSettings(false)} onDone={refresh} onDeleted={() => { refresh(); nav('/vocab'); }} />}
      {study && <Study title={study.title} words={study.words} pool={words.data ?? []} onClose={() => { setStudy(null); refresh(); }} />}
    </div>
  );
}

function DaySheet({ words, day, onClose, onStudy, onChanged }: { words: Word[]; day: number; onClose: () => void; onStudy: (w: Word[]) => void; onChanged: () => void }) {
  const run = useAction();
  return (
    <Dialog title={`Day ${day}`} onClose={onClose} footer={<button className="btn btn-primary" onClick={() => onStudy(words)}>이 Day 공부</button>}>
      <ul className="vb-words">
        {words.map((w) => (
          <li key={w.id}>
            <button className="btn btn-icon btn-ghost" onClick={() => say(w.word)} aria-label="발음"><Volume2 /></button>
            <div className="vb-words__t"><b>{w.word}</b><span>{w.meaning}</span>{w.example && <small>{w.example}</small>}</div>
            <span className={`vb-dots b${Math.min(w.box, MASTERED)}`} aria-label={`${w.box}단계`}>{Array.from({ length: MASTERED }, (_, i) => <i key={i} className={i < w.box ? 'on' : ''} />)}</span>
            <button className="btn btn-icon btn-ghost" aria-label="지우기" onClick={async () => { if (await run(() => del(`/api/vocab/words/${w.id}`))) onChanged(); }}><Trash2 /></button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function AddWords({ bookId, nextDay, onClose, onDone }: { bookId: string; nextDay: number; onClose: () => void; onDone: () => void }) {
  const run = useAction();
  const [day, setDay] = useState(Math.max(1, nextDay));
  const [text, setText] = useState('');
  const parsed = useMemo(() => parseWords(text), [text]);
  async function save() {
    if (!parsed.length) return;
    const r = await run(() => post<{ added: number; skipped: number }>(`/api/vocab/books/${bookId}/words`, { day, words: parsed }), undefined);
    if (r) { onDone(); setText(''); setDay((d) => d + 1); await run(async () => r, `Day ${day}에 ${r.added}단어를 넣었어요.`); }
  }
  return (
    <Dialog title="단어 추가" onClose={onClose} footer={<><button className="btn" onClick={onClose}>닫기</button><button className="btn btn-primary" disabled={!parsed.length} onClick={() => void save()}>{parsed.length ? `${parsed.length}단어 넣기` : '넣기'}</button></>}>
      <div className="stack">
        <Field label="Day"><input type="number" min={1} max={999} value={day} onChange={(e) => setDay(Math.max(1, Number(e.target.value) || 1))} /></Field>
        <Field label="단어">
          <textarea className="vb-paste" rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder={'abandon 버리다\naccurate 정확한'} />
        </Field>
        {!!parsed.length && (
          <ul className="vb-preview">
            {parsed.slice(0, 50).map((w, i) => <li key={i}><b>{w.word}</b><span>{w.meaning}</span></li>)}
            {parsed.length > 50 && <li className="muted">그 외 {parsed.length - 50}개</li>}
          </ul>
        )}
      </div>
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

/**
 * One round. Each word's first answer is what counts (sent at the end); a missed word comes back later in the round
 * until it is right, so the round ends with every word known once.
 */
function Study({ title, words, pool, onClose }: { title: string; words: Word[]; pool: Word[]; onClose: () => void }) {
  const run = useAction();
  const [mode, setMode] = useState<Mode | null>(null);
  const [queue, setQueue] = useState<Word[]>(() => shuffle(words));
  const [first, setFirst] = useState<Map<string, boolean>>(new Map());
  const [flipped, setFlipped] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [checked, setChecked] = useState<null | boolean>(null);
  const [autoSay, setAutoSay] = useState(true);
  const [saved, setSaved] = useState(false);
  // 틀린 것 다시 is practice: the boxes already moved with the first round
  const [practice, setPractice] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cur = queue[0];
  const done = mode && !cur;
  const total = words.length;
  const reverse = mode === 'quiz' && cur ? (cur.no + cur.day) % 2 === 1 : false;

  useEffect(() => { if (cur && mode && autoSay && !reverse && mode !== 'write') say(cur.word); }, [cur?.id, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (mode === 'write') inputRef.current?.focus(); }, [cur?.id, mode]);

  const options = useMemo(() => {
    if (!cur || mode !== 'quiz') return [];
    const others = shuffle((pool.length >= 4 ? pool : words).filter((w) => w.id !== cur.id && w.meaning !== cur.meaning)).slice(0, 3);
    return shuffle([cur, ...others]);
  }, [cur?.id, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  function answer(correct: boolean) {
    if (!cur) return;
    setFirst((m) => (m.has(cur.id) ? m : new Map(m).set(cur.id, correct)));
    // a miss comes back a few words later
    setQueue((q) => { const rest = q.slice(1); if (correct) return rest; const at = Math.min(rest.length, 3); return [...rest.slice(0, at), cur, ...rest.slice(at)]; });
    setFlipped(false); setPicked(null); setTyped(''); setChecked(null);
  }

  useEffect(() => {
    if (!done || saved || practice || !first.size) return;
    setSaved(true);
    void run(() => post('/api/vocab/grades', { results: [...first.entries()].map(([id, correct]) => ({ id, correct })) }));
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps

  const right = [...first.values()].filter(Boolean).length;
  const missed = words.filter((w) => first.get(w.id) === false);

  return createPortal(
    <div className="vb-study" role="dialog" aria-label={title}>
      <div className="vb-study__top">
        <button className="btn btn-icon btn-ghost" onClick={onClose} aria-label="닫기"><X /></button>
        <b>{title}</b>
        <span className="vb-study__n">{mode && !done ? `${total - new Set(queue.map((w) => w.id)).size + 1} / ${total}` : `${total}단어`}</span>
      </div>
      {mode && !done && <div className="vb-study__bar"><i style={{ width: `${(first.size / Math.max(1, total)) * 100}%` }} /></div>}

      {!mode && (
        <div className="vb-pick">
          {([['card', '카드', '단어를 보고 뜻 떠올리기'], ['quiz', '퀴즈', '네 개 중에 고르기'], ['write', '쓰기', '뜻을 보고 영어로 쓰기']] as const).map(([m, l, s]) => (
            <button key={m} className="vb-pick__b" onClick={() => setMode(m)}><b>{l}</b><span>{s}</span></button>
          ))}
          <label className="vb-pick__say"><input type="checkbox" checked={autoSay} onChange={(e) => setAutoSay(e.target.checked)} /> 발음 자동으로</label>
        </div>
      )}

      {mode === 'card' && cur && (
        <div className="vb-stage">
          <button className={`vb-card${flipped ? ' is-flipped' : ''}`} onClick={() => setFlipped((f) => !f)}>
            <span className="vb-card__face"><b className="vb-word">{cur.word}</b></span>
            <span className="vb-card__face vb-card__back"><b className="vb-word sm">{cur.word}</b><span className="vb-mean">{cur.meaning}</span>{cur.example && <small>{cur.example}</small>}</span>
          </button>
          <div className="vb-actions">
            <button className="btn btn-icon btn-lg" onClick={() => say(cur.word)} aria-label="발음"><Volume2 /></button>
            <button className="btn btn-lg vb-no" onClick={() => answer(false)}>몰라요</button>
            <button className="btn btn-lg btn-primary" onClick={() => answer(true)}>알아요</button>
          </div>
        </div>
      )}

      {mode === 'quiz' && cur && (
        <div className="vb-stage">
          <div className="vb-q">{reverse ? <span className="vb-mean big">{cur.meaning}</span> : <b className="vb-word">{cur.word}</b>}</div>
          <div className="vb-opts">
            {options.map((o) => {
              const state = picked ? (o.id === cur.id ? ' is-right' : o.id === picked ? ' is-wrong' : ' is-dim') : '';
              return (
                <button key={o.id} className={`vb-opt${state}`} disabled={Boolean(picked)} onClick={() => {
                  setPicked(o.id);
                  if (reverse) say(cur.word);
                  window.setTimeout(() => answer(o.id === cur.id), o.id === cur.id ? 550 : 1300);
                }}>{reverse ? o.word : o.meaning}</button>
              );
            })}
          </div>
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
          <div className="vb-q"><span className="vb-mean big">{cur.meaning}</span>{cur.example && <small className="vb-ex">{cur.example.replace(new RegExp(cur.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '____')}</small>}</div>
          <input ref={inputRef} className={`vb-type${checked === true ? ' is-right' : checked === false ? ' is-wrong' : ''}`} value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} lang="en" readOnly={checked != null} />
          {checked === false && <p className="vb-answer"><X /> {cur.word}</p>}
          <div className="vb-actions">
            {checked == null && <button type="button" className="btn btn-lg" onClick={() => { setChecked(false); say(cur.word); }}>모르겠어요</button>}
            <button className="btn btn-lg btn-primary" type="submit">{checked == null ? '확인' : '다음'}</button>
          </div>
        </form>
      )}

      {done && (
        <div className="vb-end">
          <div className="vb-end__ring"><Check /></div>
          <b className="vb-end__big">{right} / {first.size}</b>
          <span className="muted">처음에 맞힌 단어</span>
          {!!missed.length && (
            <ul className="vb-preview">
              {missed.map((w) => <li key={w.id}><b>{w.word}</b><span>{w.meaning}</span></li>)}
            </ul>
          )}
          <div className="vb-actions">
            {!!missed.length && <button className="btn btn-lg" onClick={() => { setQueue(shuffle(missed)); setFirst(new Map()); setPractice(true); }}>틀린 것 다시</button>}
            <button className="btn btn-lg btn-primary" onClick={onClose}>끝</button>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
