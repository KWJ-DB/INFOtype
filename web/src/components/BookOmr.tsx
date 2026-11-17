import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ChevronLeft, FileUp, PencilLine, Printer, RotateCcw, Trash2 } from 'lucide-react';
import { readAnswerSheet, type SheetRead } from '../lib/bookSheet';
import { sheetHolder } from '../lib/sheetHolder';
import { SheetCamera } from './SheetCamera';

export type AnswerMark = { id: string; key_id: string; answers: number[]; correct: number; total: number; seconds: number; created_at: string; score?: number | null; max?: number | null; who?: string | null; sent_to?: string };
export type AnswerItem = { id: string; ord: number; chapter: string; label: string; answers: number[]; first: AnswerMark | null; last: AnswerMark | null; tries: number };
export type AnswerChapter = { chapter: string; count: number; done: number; correct: number; total: number; seconds: number };
export type AnswerData = { title: string; code?: string; subject?: string; who?: string | null; people?: string[]; preset: boolean; text: string; items: AnswerItem[]; chapters: AnswerChapter[] };
export type AnswerApi = {
  keys: (who?: string | null) => Promise<AnswerData>;
  mark: (keyId: string, answers: number[], seconds: number, who?: string | null) => Promise<AnswerMark & { key: number[] }>;
  save?: (text: string) => Promise<AnswerData>;
  clear?: (who?: string | null) => Promise<unknown>;
  unmark?: (markId: string) => Promise<unknown>;
  readPdf?: (base64: string) => Promise<{ text: string }>;
};

const CIRCLE = ['', '①', '②', '③', '④', '⑤'];
const pct = (c: number, t: number) => (t ? Math.round((c / t) * 100) : 0);
const perQ = (sec: number, n: number) => {
  if (!n || !sec) return '';
  const s = Math.round(sec / n);
  return s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`;
};
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const dur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}분${s % 60 ? ` ${s % 60}초` : ''}` : `${s}초`);
const tone = (m: AnswerMark | null) => (!m ? '' : pct(m.correct, m.total) >= 90 ? ' is-good' : pct(m.correct, m.total) >= 70 ? ' is-ok' : ' is-low');

/** A workbook's 회차 list, the OMR for one 회차, its result, and how each chapter is going. */
/** "첫날" is 1; otherwise the first number in the label ("12일째" → 12, "3회" → 3). */
export const labelNum = (label: string) => (/^첫/.test(label) ? 1 : Number((/\d+/.exec(label) ?? ['0'])[0]));

export function BookOmr({ api, onChange, autoNext, want, onFinish, readOnly, photo }: { api: AnswerApi; onChange?: () => void; autoNext?: boolean; want?: number[]; onFinish?: () => void; readOnly?: boolean; photo?: Blob | null }) {
  const [data, setData] = useState<AnswerData | null>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState<{ kind: 'list' } | { kind: 'sheet'; item: AnswerItem; only?: number[] } | { kind: 'result'; item: AnswerItem; mark: AnswerMark & { key: number[] } } | { kind: 'edit' }>({ kind: 'list' });
  // Whose records are shown: the name marked on the sheet (null: mine).
  const [who, setWho] = useState<string | null>(null);
  const load = (w: string | null = who) => api.keys(w).then(setData).catch((e: Error) => setError(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, []);
  // Opened when a sitting is handed in: go straight to the next 회차 not done yet.
  const opened = useRef(false);
  useEffect(() => {
    if (!autoNext || opened.current || !data) return;
    opened.current = true;
    // The 회차 this sitting covered, when the book counts by 회차; otherwise the first one not done yet.
    const first = queueOf(data)[0] ?? data.items.find((i) => !i.first) ?? (data.items.length === 1 ? data.items[0] : undefined);
    if (first) setView({ kind: 'sheet', item: first });
  }, [autoNext, data]);
  /** A photo of an answer sheet; this book's printed sheet must carry this book's QR. */
  const readSheet = async (f: Blob, n: number): Promise<SheetRead> => {
    const r = await readAnswerSheet(f, n, await sheetHolder(data?.title ?? '', data?.code || undefined));
    if (!('error' in r) && r.code && data?.code && r.code !== data.code) return { error: '다른 책 답안지예요' };
    return r;
  };
  const [reading, setReading] = useState(false);
  const [note, setNote] = useState('');
  const [cam, setCam] = useState(false);
  const [askClear, setAskClear] = useState(false);
  /** The whole sheet from the list: the 회차 marked on it picks the 회차, then it is graded at once. */
  async function gradePhoto(f: Blob) {
    if (!data) return;
    setReading(true); setNote('');
    try {
      const most = Math.max(...data.items.map((i) => i.answers.length), 1);
      const r = await readSheet(f, most);
      if ('error' in r) { setNote(r.error); return; }
      if (r.round == null) { setNote('회차를 칠해 주세요'); return; }
      const item = data.items.find((i) => labelNum(i.label) === r.round);
      if (!item) { setNote(`${r.round}회 정답이 없어요`); return; }
      const answers = item.answers.map((_, i) => (r.answers[i] > 0 ? r.answers[i] : 0));
      const odd = answers.map((a, i) => (a ? 0 : i + 1)).filter(Boolean);
      if (odd.length) { setNote(`${item.label} · ${odd.join(', ')}번 확인`); setView({ kind: 'sheet', item }); return; }
      const mark = await api.mark(item.id, answers, 0, r.name || null);
      setView({ kind: 'result', item, mark });
      onChange?.();
      const w = mark.sent_to ? who : mark.who ?? null;
      setWho(w);
      void load(w);
    } catch { setNote('사진을 읽지 못했어요'); } finally { setReading(false); }
  }
  const gotPhoto = useRef(false);
  useEffect(() => {
    if (!photo || gotPhoto.current || !data) return;
    gotPhoto.current = true;
    void gradePhoto(photo);
  }, [photo, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const printSheet = () => {
    if (!data) return;
    const q = new URLSearchParams({ t: data.title, c: data.code || '', s: data.subject || '국어' });
    window.open(`/omr-print?${q}`, '_blank', 'noopener');
  };
  const queueOf = (d: AnswerData) => (want?.length ? d.items.filter((i) => want.includes(labelNum(i.label))) : []);

  if (error) return <p className="omr-empty">{error}</p>;
  if (!data) return <p className="omr-empty">불러오는 중</p>;
  if (view.kind === 'edit' && api.save) return <KeyEditor text={data.text} readPdf={api.readPdf} onBack={() => setView({ kind: 'list' })} onSave={async (t) => { const d = await api.save!(t); setData(d); setView({ kind: 'list' }); }} />;
  if (view.kind === 'sheet') {
    return (
      <Sheet item={view.item} only={view.only} bigPhoto={autoNext} read={readSheet} onBack={() => setView({ kind: 'list' })} onSubmit={async (answers, seconds) => {
        const mark = await api.mark(view.item.id, answers, seconds, who);
        setView({ kind: 'result', item: view.item, mark });
        onChange?.();
        void load();
      }} />
    );
  }
  if (view.kind === 'result') {
    const { item, mark } = view;
    const wrong = mark.key.map((a, i) => (mark.answers[i] !== a ? i : -1)).filter((i) => i >= 0);
    return (
      <div className="omr">
        <div className="omr-head"><button className="icon-btn sm" onClick={() => setView({ kind: 'list' })} aria-label="목록"><ChevronLeft /></button><b>{mark.who ? `${mark.who} · ${item.label}` : item.label}</b><span /></div>
        <div className="omr-score">
          {mark.max != null ? <b className="num">{mark.score}<small>점 / {mark.max}</small></b> : <b className="num">{mark.correct}<small>/{mark.total}</small></b>}
          <span>{mark.max != null ? `${mark.correct}/${mark.total}문항 · ` : ''}{mark.seconds ? `${dur(mark.seconds)} · 문항당 ${perQ(mark.seconds, mark.total) || '-'}` : '사진 채점'}{mark.sent_to ? ` · ${mark.sent_to} 계정에 저장` : ''}</span>
        </div>
        <ol className="omr-review">
          {mark.key.map((a, i) => (
            <li key={i} className={mark.answers[i] === a ? 'ok' : 'no'}>
              <span className="num">{i + 1}</span>
              <b>{mark.answers[i] ? CIRCLE[mark.answers[i]] ?? mark.answers[i] : '-'}</b>
              {mark.answers[i] !== a && <em>{CIRCLE[a] ?? a}</em>}
            </li>
          ))}
        </ol>
        <div className="omr-actions">
          {wrong.length > 0 && !readOnly && <button className="btn" onClick={() => setView({ kind: 'sheet', item, only: wrong })}><RotateCcw size={16} /> 틀린 {wrong.length}문제 다시</button>}
          {(() => {
            const q = data ? queueOf(data) : [];
            const after = q[q.findIndex((i) => i.id === item.id) + 1];
            return after && !readOnly ? <button className="btn" onClick={() => setView({ kind: 'sheet', item: after })}>다음 {after.label}</button> : null;
          })()}
          {api.unmark && !readOnly && <button className="btn" onClick={async () => { await api.unmark!(mark.id); onChange?.(); void load(); setView({ kind: 'list' }); }}><Trash2 size={16} /> 이 기록 지우기</button>}
          <button className="btn btn-primary" onClick={() => (onFinish ? onFinish() : setView({ kind: 'list' }))}>{onFinish ? '공부 끝내기' : '목록'}</button>
        </div>
      </div>
    );
  }

  const done = data.items.filter((i) => i.first);
  const allC = done.reduce((n, i) => n + (i.first?.correct ?? 0), 0);
  const allT = done.reduce((n, i) => n + (i.first?.total ?? 0), 0);
  const allS = done.reduce((n, i) => n + (i.first?.seconds ?? 0), 0);
  const next = data.items.find((i) => !i.first);
  const graded = data.chapters.filter((c) => c.total);
  const weak = graded.length > 1 ? graded.reduce((w, c) => (pct(c.correct, c.total) < pct(w.correct, w.total) ? c : w)) : null;

  if (!data.items.length) {
    return (
      <div className="omr">
        <p className="omr-empty">{readOnly ? '채점 기록이 없어요' : '정답이 아직 없어요'}</p>
        {api.save && !readOnly && <button className="btn btn-primary" onClick={() => setView({ kind: 'edit' })}><PencilLine size={16} /> 정답 넣기</button>}
      </div>
    );
  }
  return (
    <div className="omr">
      {!!data.people?.length && (
        <div className="omr-people" role="tablist" aria-label="누구 기록">
          {[null, ...data.people].map((p) => <button key={p ?? ''} role="tab" aria-selected={who === p} className={`chip${who === p ? ' is-on' : ''}`} onClick={() => { setWho(p); void load(p); }}>{p ?? '나'}</button>)}
        </div>
      )}
      <div className="omr-summary">
        <div><span>정답률</span><b className="num">{allT ? `${pct(allC, allT)}%` : '-'}</b></div>
        <div><span>푼 회차</span><b className="num">{done.length}<small>/{data.items.length}</small></b></div>
        <div><span>문항당</span><b className="num">{perQ(allS, allT) || '-'}</b></div>
      </div>
      {!readOnly && (
        <div className="omr-sheet-row">
          <button className={`btn btn-primary${reading ? ' is-busy' : ''}`} onClick={() => setCam(true)}><Camera size={16} /> {reading ? '읽는 중' : 'OMR 스캔'}</button>
          {data.code && <button className="btn" onClick={printSheet}><Printer size={16} /> OMR 인쇄</button>}
        </div>
      )}
      {note && <p className="omr-photo-note">{note}</p>}
      {cam && <SheetCamera title={data.title} book={{ title: data.title, code: data.code }} onClose={() => setCam(false)} onCapture={(b) => { setCam(false); void gradePhoto(b); }} />}
      {next && !readOnly && <button className="omr-next" onClick={() => setView({ kind: 'sheet', item: next })}><span>다음</span><b>{next.chapter ? `${next.chapter.split(' ')[0]} · ` : ''}{next.label}</b><small>{next.answers.length}문항</small></button>}
      <Insights items={data.items} readOnly={readOnly} onOpen={(item, only) => setView({ kind: 'sheet', item, only })} />
      {data.chapters.map((c) => (
        <section key={c.chapter} className={`omr-chapter${weak && weak.chapter === c.chapter ? ' is-weak' : ''}`}>
          <div className="omr-chapter__head">
            <b>{c.chapter || '전체'}</b>
            <span className="num">{c.total ? `${pct(c.correct, c.total)}%` : ''}{c.total ? ` · ${perQ(c.seconds, c.total)}` : ''}</span>
          </div>
          {c.total > 0 && <i className="omr-bar" style={{ '--p': `${pct(c.correct, c.total)}%` } as React.CSSProperties} />}
          <div className="omr-days">
            {data.items.filter((i) => i.chapter === c.chapter).map((i) => (
              <button key={i.id} className={`omr-day${tone(i.last)}${next?.id === i.id && !readOnly ? ' is-next' : ''}`} disabled={readOnly && !i.last} onClick={() => (readOnly ? i.last && setView({ kind: 'result', item: i, mark: { ...i.last, key: i.answers } }) : setView({ kind: 'sheet', item: i }))}>
                <b>{i.label.replace(/째$/, '')}</b>
                <small className="num">{i.last ? (i.last.max != null ? `${i.last.score}점` : `${i.last.correct}/${i.last.total}`) : `${i.answers.length}문항`}</small>
              </button>
            ))}
          </div>
        </section>
      ))}
      <div className="omr-foot-actions">
        {api.save && !readOnly && <button className="link-btn omr-edit" onClick={() => setView({ kind: 'edit' })}><PencilLine size={14} /> 정답 고치기</button>}
        {api.clear && !readOnly && done.length > 0 && (askClear
          ? <span className="omr-clear-ask">{who ?? '내'} 기록을 모두 지울까요? <button className="link-btn danger" onClick={async () => { setAskClear(false); await api.clear!(who); onChange?.(); void load(); }}>지우기</button> <button className="link-btn" onClick={() => setAskClear(false)}>취소</button></span>
          : <button className="link-btn omr-edit danger" onClick={() => setAskClear(true)}><Trash2 size={14} /> 기록 지우기</button>)}
      </div>
    </div>
  );
}

function Sheet({ item, only, bigPhoto, read, onBack, onSubmit }: { item: AnswerItem; only?: number[]; bigPhoto?: boolean; read: (f: Blob, n: number) => Promise<SheetRead>; onBack: () => void; onSubmit: (answers: number[], seconds: number) => Promise<void> }) {
  const n = item.answers.length;
  const [marks, setMarks] = useState<number[]>(() => (only ? item.answers.map((a, i) => (only.includes(i) ? 0 : a)) : Array(n).fill(0)));
  const started = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const shown = useMemo(() => (only ? only : item.answers.map((_, i) => i)), [only, item.answers]);
  const filled = shown.filter((i) => marks[i]).length;
  const sec = Math.round((now - started.current) / 1000);
  const rows = useRef<HTMLOListElement>(null);
  const [note, setNote] = useState('');
  const [reading, setReading] = useState(false);
  const [cam, setCam] = useState(false);
  // A photo of a marked 수능형 answer sheet fills the bubbles; a clean read is graded at once.
  async function fromPhoto(f: Blob) {
    setReading(true); setNote('');
    try {
      const r = await read(f, n);
      if ('error' in r) { setNote(r.error); return; }
      const got = item.answers.map((_, i) => (r.answers[i] > 0 ? r.answers[i] : 0));
      const next = only ? marks.map((x, i) => (only.includes(i) ? got[i] : x)) : got;
      setMarks(next);
      const odd = shown.filter((i) => !(r.answers[i] > 0)).map((i) => i + 1);
      if (!odd.length) { setBusy(true); try { await onSubmit(next, 0); } finally { setBusy(false); } return; }
      setNote(`${odd.join(', ')}번 확인`);
    } catch { setNote('사진을 읽지 못했어요'); } finally { setReading(false); }
  }
  const pick = (i: number, v: number) => {
    navigator.vibrate?.(8);
    const was = marks[i];
    setMarks((m) => m.map((x, j) => (j === i ? (x === v ? 0 : v) : x)));
    // Marking a blank question moves on to the next blank one.
    if (!was) {
      const k = shown.findIndex((q) => q === i);
      const nextBlank = shown.slice(k + 1).find((q) => !marks[q]);
      if (nextBlank != null) requestAnimationFrame(() => rows.current?.querySelector<HTMLElement>(`[data-q="${nextBlank}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    }
  };
  return (
    <div className="omr">
      <div className="omr-head"><button className="icon-btn sm" onClick={onBack} aria-label="목록"><ChevronLeft /></button><b>{item.label}{only ? ' 다시' : ''} <small className="num">{filled}/{shown.length}</small></b><span className="num">{mmss(sec)}</span><button className={`icon-btn sm omr-photo-btn${reading ? ' is-busy' : ''}`} aria-label="답안지 스캔" onClick={() => setCam(true)}><Camera /></button></div>
      {bigPhoto && <button className={`btn btn-primary btn-lg btn-block omr-photo-big${reading || busy ? ' is-busy' : ''}`} onClick={() => setCam(true)}><Camera /> {reading ? '읽는 중' : busy ? '채점 중' : 'OMR 스캔'}</button>}
      {cam && <SheetCamera title={item.label} onClose={() => setCam(false)} check={async (b) => { const r = await read(b, n); return !('error' in r) && r.answers.filter((a) => a > 0).length >= Math.ceil(shown.length * 0.6); }} onCapture={(b) => { setCam(false); void fromPhoto(b); }} />}
      {(reading || note) && !(bigPhoto && reading) && <p className="omr-photo-note">{reading ? '읽는 중' : note}</p>}
      <ol className="omr-sheet-rows" ref={rows}>
        {shown.map((i) => (
          <li key={i} data-q={i} className={marks[i] ? 'is-done' : ''}>
            <span className="num">{i + 1}</span>
            {[1, 2, 3, 4, 5].map((v) => (
              <button key={v} type="button" aria-pressed={marks[i] === v} aria-label={`${i + 1}번 ${v}`} onClick={() => pick(i, v)}>{v}</button>
            ))}
          </li>
        ))}
      </ol>
      <button className="btn btn-primary omr-submit" disabled={!filled || busy} onClick={async () => { setBusy(true); try { await onSubmit(marks, sec); } finally { setBusy(false); } }}>
        채점{filled < shown.length ? ` · ${shown.length - filled}문항 비움` : ''}
      </button>
    </div>
  );
}

function KeyEditor({ text, readPdf, onBack, onSave }: { text: string; readPdf?: AnswerApi['readPdf']; onBack: () => void; onSave: (t: string) => Promise<void> }) {
  const [t, setT] = useState(text);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  async function upload(f: File) {
    setErr('');
    if (f.size > 8 * 1024 * 1024) { setErr('PDF는 8MB까지 올릴 수 있어요.'); return; }
    setBusy(true);
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      const r = await readPdf!(btoa(bin));
      setT(r.text);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); if (file.current) file.current.value = ''; }
  }
  return (
    <div className="omr">
      <div className="omr-head"><button className="icon-btn sm" onClick={onBack} aria-label="목록"><ChevronLeft /></button><b>정답</b><span /></div>
      {readPdf && (
        <>
          <input ref={file} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
          <button type="button" className="btn omr-upload" disabled={busy} onClick={() => file.current?.click()}><FileUp size={16} /> 답지 PDF 올리기</button>
        </>
      )}
      <textarea className="input omr-key" value={t} onChange={(e) => setT(e.target.value)} spellCheck={false} placeholder={'## 1단원\n1회: 53123\n배점: 2, 3점 2 5\n2회: 41255'} rows={14} />
      {err && <p className="omr-err">{err}</p>}
      <button className="btn btn-primary" disabled={busy} onClick={async () => { setBusy(true); setErr(''); try { await onSave(t); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } }}>저장</button>
    </div>
  );
}

/** What the sheets say beyond the totals: the run of 회차, where it is slow, what is left to redo, what changed on a redo. */
function Insights({ items, onOpen, readOnly }: { items: AnswerItem[]; onOpen: (item: AnswerItem, only?: number[]) => void; readOnly?: boolean }) {
  const done = items.filter((i) => i.first);
  if (!done.length) return null;
  const wrongOf = (i: AnswerItem) => (i.last ? i.answers.map((a, j) => (i.last!.answers[j] !== a ? j : -1)).filter((j) => j >= 0) : []);
  const redo = done.filter((i) => wrongOf(i).length);
  const slow = [...done].filter((i) => i.first!.seconds).sort((a, b) => b.first!.seconds / b.first!.total - a.first!.seconds / a.first!.total)[0];
  const retried = done.filter((i) => i.tries > 1);
  const firstAcc = pct(retried.reduce((n, i) => n + i.first!.correct, 0), retried.reduce((n, i) => n + i.first!.total, 0));
  const lastAcc = pct(retried.reduce((n, i) => n + i.last!.correct, 0), retried.reduce((n, i) => n + i.last!.total, 0));
  // By where a question sits in the 회차: the later questions are usually the harder passages.
  const bands = [[0, 4], [5, 9], [10, 99]].map(([a, b]) => {
    let c = 0, t = 0;
    for (const i of done) for (let j = a; j <= Math.min(b, i.answers.length - 1); j++) { t += 1; if (i.first!.answers[j] === i.answers[j]) c += 1; }
    return { name: b === 99 ? `${a + 1}번~` : `${a + 1}~${b + 1}번`, c, t };
  }).filter((x) => x.t);
  const recent = [...done].sort((a, b) => Date.parse(b.last!.created_at) - Date.parse(a.last!.created_at)).slice(0, 4);
  return (
    <div className="omr-insights">
      <section>
        <h4>회차별 정답률</h4>
        <div className="omr-trend" role="img" aria-label="회차별 첫 풀이 정답률">
          {items.map((i) => <i key={i.id} title={`${i.label} ${i.first ? pct(i.first.correct, i.first.total) + '%' : ''}`} className={tone(i.first)} style={{ height: i.first ? `${Math.max(6, pct(i.first.correct, i.first.total))}%` : '3px' }} />)}
        </div>
      </section>
      {bands.length > 1 && (
        <section>
          <h4>번호대별 정답률</h4>
          <div className="omr-bands">{bands.map((b) => <div key={b.name}><span>{b.name}</span><b className="num">{pct(b.c, b.t)}%</b></div>)}</div>
        </section>
      )}
      <div className="omr-facts">
        {slow && <div><span>가장 오래 걸린 회차</span><b>{slow.label} · 문항당 {perQ(slow.first!.seconds, slow.first!.total)}</b></div>}
        {retried.length > 0 && <div><span>다시 풀어서</span><b className="num">{firstAcc}% → {lastAcc}%</b></div>}
      </div>
      {redo.length > 0 && !readOnly && (
        <section>
          <h4>오답 남은 회차 {redo.length}</h4>
          <div className="omr-redo">{redo.map((i) => <button key={i.id} className="btn btn-sm" onClick={() => onOpen(i, wrongOf(i))}>{i.label} · {wrongOf(i).length}</button>)}</div>
        </section>
      )}
      <section>
        <h4>최근 기록</h4>
        <ul className="omr-recent">
          {recent.map((i) => <li key={i.id}><span>{i.label}</span><b className="num">{i.last!.correct}/{i.last!.total}</b><small className="num">{dur(i.last!.seconds)} · {new Date(i.last!.created_at).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Seoul' })}</small></li>)}
        </ul>
      </section>
    </div>
  );
}
