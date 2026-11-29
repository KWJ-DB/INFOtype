import { BookOmr, type AnswerData } from '../components/BookOmr';
import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { scanBurst } from '../components/ScanBurst';
import { get, post } from '../lib/api';
import { confirmMe } from '../lib/confirmMe';
import { openCamera, releaseCameraIfIdle, sittingFocus } from '../lib/studyWatch';
import { Dialog, Field, useAction } from '../components/ui';

/*
 * What every screen needs from 자료함 (the running-sitting bar and its finish dialog, and the shared types),
 * kept apart so the 자료함 page itself loads only when opened.
 */

export type Kind = 'print' | 'book' | 'other';
export type Status = 'new' | 'doing' | 'done' | 'filed';
export type Material = {
  id: string; kind: Kind; code: string; title: string; subject: string; isbn: string; author: string; publisher: string;
  cover_url: string; received_on: string | null; status: Status; location: string; pages_total: number | null; pages_done: number | null; time_limit_minutes?: number | null;
  lent_to: string; note: string; created_at: string; updated_at?: string; alt_codes?: string[]; page_text?: string; progress_unit?: Unit;
  target_date?: string | null; pass_no?: number;
  exam_id?: string | null; range_end?: number | null; exam_title?: string | null; exam_date?: string | null; folder_names?: string[]; cover_sig?: string;
};
/** Books are followed by page (p.120) or by 회차 (3회): 모의고사, 회차별 문제집. */
export type Unit = 'page' | 'round';

/** Where an item stands against its target date (from the server). */
export type Plan = { unit: string; total: number | null; done: number; doneToday: number; remaining: number | null; daysLeft: number | null; perDay: number | null; leftToday: number | null; finishBy: string | null; late?: boolean };
export type Insight = { minutes: number; sittings: number; perHour: number | null; plan: Plan; nextUnit: { id: string; title: string } | null };
export type MatUnit = { id: string; title: string; done: boolean; sort: number };

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const hm = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60 ? `${m % 60}분` : ''}`.trim() : `${m}분`);

/** "오늘 12쪽 남음 · D-5" — today's share against the target date, or the estimated finish at the current pace. */
export function planText(p: Plan | undefined | null) {
  if (!p || p.total == null) return '';
  if (p.remaining === 0) return '다 했어요';
  if (p.perDay != null) {
    const dday = p.late ? '목표일 지남' : p.daysLeft === 1 ? '오늘까지' : `D-${(p.daysLeft ?? 1) - 1}`;
    return p.leftToday ? `오늘 ${p.leftToday}${p.unit} 남음 · ${dday}` : `오늘 몫 끝 · ${dday}`;
  }
  return p.finishBy ? `이 속도면 ${md(p.finishBy)} 끝` : '';
}

/** Plan, totals and the next 단원, shown before starting. */
export function InsightView({ data }: { data: Insight | undefined }) {
  if (!data) return null;
  const p = data.plan;
  const parts = [
    data.minutes ? `누적 ${hm(data.minutes)} · ${data.sittings}번` : '',
    data.perHour ? `시간당 ${data.perHour}${p.unit === '단원' ? '쪽' : p.unit}` : '',
    p.perDay == null && p.finishBy && p.remaining ? `이 속도면 ${md(p.finishBy)} 끝` : '',
  ].filter(Boolean);
  return (
    <div className="mat-insight">
      {p.perDay != null && (
        <div className={`mat-plan${p.leftToday ? '' : ' ok'}${p.late ? ' late' : ''}`}>
          <b>{p.leftToday ? `오늘 ${p.leftToday}${p.unit} 더` : '오늘 몫은 끝냈어요'}</b>
          <span>하루 {p.perDay}{p.unit} · {planText(p).split(' · ')[1]}{p.finishBy && p.remaining ? ` · 이 속도면 ${md(p.finishBy)}` : ''}</span>
        </div>
      )}
      {data.nextUnit && <div className="mat-next-unit">다음 단원 <b>{data.nextUnit.title}</b></div>}
      {parts.length > 0 && <div className="small muted">{parts.join(' · ')}</div>}
    </div>
  );
}

/** When finishing: tick the 단원 done in this sitting and leave a one-line note. */
export function FinishExtras({ units, picked, onPick, note, onNote }: { units: MatUnit[] | undefined; picked: string[]; onPick: (ids: string[]) => void; note: string; onNote: (v: string) => void }) {
  const open = (units ?? []).filter((u) => !u.done).slice(0, 8);
  return (
    <div className="stack">
      {open.length > 0 && (
        <div className="field"><span>끝낸 단원</span>
          <div className="mat-unit-picks">
            {open.map((u) => (
              <label key={u.id} className={`check small${picked.includes(u.id) ? ' on' : ''}`}>
                <input type="checkbox" checked={picked.includes(u.id)} onChange={() => onPick(picked.includes(u.id) ? picked.filter((x) => x !== u.id) : [...picked, u.id])} /> {u.title}
              </label>
            ))}
          </div>
        </div>
      )}
      <input className="input" value={note} onChange={(e) => onNote(e.target.value)} maxLength={500} placeholder="한 줄 메모" aria-label="한 줄 메모" />
    </div>
  );
}
export const byRound = (m: { progress_unit?: Unit }) => m.progress_unit === 'round';
/** "p.120" or "3회". */
export const at = (m: { progress_unit?: Unit }, n: number | null | undefined) => (byRound(m) ? `${n ?? 0}회` : `p.${n ?? 0}`);
export const unitWord = (m: { progress_unit?: Unit }) => (byRound(m) ? '회' : '쪽');
/** Where the next sitting begins: the page reached, or the next 회차. */
export const startLabel = (m: { progress_unit?: Unit; pages_done: number | null }) => (byRound(m) ? `${(m.pages_done ?? 0) + 1}회 시작` : m.pages_done ? `p.${m.pages_done}부터 시작` : '처음부터 시작');
/** "p.10→24" or "3회→5회". */
export const span = (m: { progress_unit?: Unit }, from: number | null, to: number | null) => (from != null && to != null ? (byRound(m) ? `${from}회→${to}회` : `p.${from}→${to}`) : '');

export type Sitting = { id: string; started_at: string; ended_at: string | null; page_from: number | null; page_to: number | null; minutes: number | null; pass_no?: number; note?: string };

export type Active = Sitting & { paused_at?: string | null; paused_seconds?: number; material_id: string; title: string; code: string; kind: Kind; subject: string; pages_total: number | null; pages_done: number | null; progress_unit?: Unit; cover_url?: string; time_limit_minutes?: number | null; mock_exam?: { id: string; subject: string; title: string; answer_key: number[]; started_at: string; duration_minutes: number } | null };

/** The sitting in progress, on every screen: a running clock and the button to finish it. */
export function ActiveSittingBar() {
  const onScanPage = useLocation().pathname === '/scan';
  const { data: active } = useQuery({ queryKey: ['material-active'], queryFn: () => pollActive(qc, () => get<Active | null>('/api/materials/active')), refetchInterval: (q) => (q.state.data === null ? 15000 : 1500), refetchIntervalInBackground: false });
  const [now, setNow] = useState(Date.now());
  const [finishing, setFinishing] = useState(false);
  const qc = useQueryClient();
  useEffect(() => { if (!active) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [active]);
  if (!active || onScanPage) return null;
  const clockStart = active.mock_exam?.started_at ?? active.started_at;
  const sec = active.mock_exam ? Math.max(0, Math.floor((now - Date.parse(clockStart)) / 1000)) : elapsedSec(active, now);
  const clock = `${Math.floor(sec / 3600) ? `${Math.floor(sec / 3600)}:` : ''}${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  const timeLimit = active.mock_exam?.duration_minutes ?? active.time_limit_minutes ?? null;
  const remaining = timeLimit == null ? null : Math.max(0, timeLimit * 60 - sec);
  const limitClock = remaining == null ? null : `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  return (
    <>
      <div className={`sitting-bar${active.paused_at ? ' is-paused' : ''}`} role="status">
        <span className="sitting-dot" />
        <span className="sitting-title">{active.title}{(active.kind === 'book' || (active.kind === 'print' && (active.pages_total ?? 0) > 1)) && active.page_from != null ? (byRound(active) ? ` · ${active.page_from + 1}회` : ` · p.${active.page_from}~`) : ''}</span>
        <b className="sitting-clock">{remaining == null ? clock : remaining > 0 ? limitClock : '시간 종료'}</b>
        {!active.mock_exam && <button className="btn btn-sm" onClick={() => togglePauseNow(qc, active, (paused) => post('/api/materials/active/pause', { paused }))}>{active.paused_at ? '다시 시작' : '일시정지'}</button>}
        <Link className="btn btn-sm" to="/scan">집중</Link>
        <button className="btn btn-sm btn-primary" onClick={() => setFinishing(true)}>끝내기</button>
      </div>
      {finishing && <FinishDialog active={active} minutes={Math.round(sec / 60)} onClose={() => setFinishing(false)} />}
    </>
  );
}

export function FinishDialog({ active, minutes, onClose }: { active: Active; minutes: number; onClose: () => void }) {
  const run = useAction();
  const qc = useQueryClient();
  const isBook = active.kind === 'book';
  const tracksPages = isBook || (active.kind === 'print' && (active.pages_total ?? 0) > 1);
  const [page, setPage] = useState<number>((active.page_from ?? active.pages_done ?? 0) + (byRound(active) ? 1 : 0));
  const { data: units } = useQuery({ queryKey: ['material-units', active.material_id], queryFn: () => get<MatUnit[]>(`/api/materials/${active.material_id}/units`) });
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  // the camera opens now, so the face check on handing in starts at once
  useEffect(() => { void openCamera().then(() => releaseCameraIfIdle()).catch(() => undefined); }, []);
  // A book with an answer key asks for its OMR on this device before the sitting is saved; closing it saves without one.
  const { data: answerData } = useQuery({ queryKey: ['material-answers', active.material_id], queryFn: () => get<AnswerData>(`/api/materials/${active.material_id}/answers`), enabled: !active.mock_exam, staleTime: 30_000, retry: 2 });
  const [handing, setHanding] = useState<{ page_to?: number; done?: boolean } | null>(null);
  function handIn(body: { page_to?: number; done?: boolean }) {
    if (answerData?.items.length) { setHanding(body); return; }
    void finish(body);
  }
  async function finish(body: { page_to?: number; done?: boolean }) {
    // handing in: it must be me (face, or the keychain)
    const me = await confirmMe();
    if (!me.ok) { void run(async () => { throw new Error(me.reason); }); return; }
    const focus = sittingFocus.get(active.id);
    const r = await run(() => post<{ minutes: number; done: boolean; homework?: { title: string; count: number } | null }>(`/api/materials/sessions/${active.id}/finish`, { ...body, note: note.trim() || undefined, units: picked.length ? picked : undefined, focus }), `${minutes}분 기록했어요.`);
    if (r) sittingFocus.delete(active.id);
    if (r) {
      for (const k of ['material-active', 'materials', 'materials-today', 'material-units', 'material-insight', 'material-days', 'material-tasks', 'tasks', 'study', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
      const homeworkCompleted = Boolean(r.homework);
      // Publish one account-wide result so both phone and pad show the same blue/purple animation.
      scanBurst(active.title, homeworkCompleted ? 'homework' : 'submit', (event) => post('/api/animations', event));
      onClose();
    }
  }
  if (handing) {
    const go = () => { const b = handing; setHanding(null); void finish(b); };
    return (
      <Dialog title={`${active.title} 채점`} onClose={go}>
        <BookOmr autoNext want={active.progress_unit === 'round' && handing.page_to != null && handing.page_to > (active.page_from ?? 0) ? Array.from({ length: Math.min(40, handing.page_to - (active.page_from ?? 0)) }, (_, i) => (active.page_from ?? 0) + 1 + i) : undefined} onFinish={go} api={{ keys: () => get<AnswerData>(`/api/materials/${active.material_id}/answers`), mark: (key, answers, seconds) => post(`/api/materials/${active.material_id}/answers/${key}/mark`, { answers, seconds }) }} />
      </Dialog>
    );
  }
  return (
    <Dialog title={`${active.title} 끝내기`} onClose={onClose}>
      <div className="stack">
        <p className="muted small">{minutes}분 했어요. 공부 기록에도 들어가요.</p>
        <FinishExtras units={units} picked={picked} onPick={setPicked} note={note} onNote={setNote} />
        {tracksPages ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); handIn({ page_to: page }); }}>
            <Field label={byRound(active) ? `몇 회까지 했어요? (${active.page_from ?? 0}회까지 했었어요)` : `어디까지 했어요? (p.${active.page_from ?? 0}에서 시작)`}>
              <input className="input" type="number" inputMode="numeric" min={0} max={5000} value={page} onChange={(e) => setPage(Number(e.target.value))} />
            </Field>
            <div className="row-wrap">{(byRound(active) ? [1, 2, 3] : [2, 5, 10, 20]).map((n) => <button type="button" key={n} className="btn btn-sm" onClick={() => setPage((active.page_from ?? 0) + n)}>+{n}{unitWord(active)}</button>)}</div>
            <button className="btn btn-primary btn-block">{at(active, page)}까지 저장</button>
          </form>
        ) : (
          <div className="row-wrap">
            <button className="btn btn-primary" onClick={() => handIn({ done: true })}>다 풀었어요</button>
            <button className="btn" onClick={() => handIn({})}>아직 남았어요</button>
          </div>
        )}
      </div>
    </Dialog>
  );
}


export type TodayPlan = { today: string; items: (Pick<Material, 'id' | 'code' | 'title' | 'kind' | 'subject' | 'cover_url' | 'progress_unit' | 'pages_done' | 'target_date' | 'pass_no'> & { plan: Plan })[] };

/** 오늘 할 분량: every item with a target date, with today's share and how far along it is. */
export function TodayPlanList({ data, onOpen }: { data: TodayPlan | undefined; onOpen?: (id: string) => void }) {
  if (!data?.items.length) return null;
  return (
    <div className="today-plan">
      {data.items.map((x) => {
        const p = x.plan;
        const pct = p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
        const body = (
          <>
            <span className="tp-main">
              <b>{x.title}</b>
              <small>{[x.subject, (x.pass_no ?? 1) > 1 ? `${x.pass_no}회독` : '', `${p.done}/${p.total}${p.unit}`].filter(Boolean).join(' · ')}</small>
              <span className="mat-progress"><i style={{ width: `${pct}%` }} /></span>
            </span>
            <span className={`tp-left${p.leftToday ? '' : ' ok'}${p.late ? ' late' : ''}`}><span className="tp-num">{p.leftToday ? <><b>{p.leftToday}</b>{p.unit}</> : <Check size={16} strokeWidth={3} />}</span><small>{p.late ? '지남' : p.daysLeft === 1 ? '오늘까지' : `D-${(p.daysLeft ?? 1) - 1}`}</small></span>
          </>
        );
        return onOpen ? <button key={x.id} type="button" className="tp-row" onClick={() => onOpen(x.id)}>{body}</button> : <div key={x.id} className="tp-row">{body}</div>;
      })}
    </div>
  );
}


/** 밤에 위치를 묻는 창은 쓰지 않아요: 밤 10시가 지나면 가방에 있던 건 알아서 '독서실 사물함'으로 바뀌어요 (서버). */
export function isMoveNight(_d = new Date()) {
  return false;
}

export type WhereInfo = { kind: 'material' | 'folder'; id: string; name: string; location: string };

/** Night location picker: the item, where it is now, and where it goes. */
export function NightMove({ info, places, onMove, onSkip, busy }: { info: WhereInfo; places: string[]; onMove: (place: string) => void; onSkip: () => void; busy?: boolean }) {
  const [custom, setCustom] = useState('');
  const [pick, setPick] = useState('');
  const choice = custom.trim() || pick;
  return (
    <div className="scan-card night-move">
      <span className="night-move__tag">밤 정리 · 위치 옮기기</span>
      <b className="night-move__title">{info.name}</b>
      <small className="night-move__now">{info.kind === 'folder' ? 'L자파일' : '자료'} · 지금 {info.location || '자리 미정'}</small>
      <div className="night-move__places" role="radiogroup" aria-label="옮길 위치">
        {places.filter((p) => p !== info.location).map((p) => (
          <button key={p} type="button" role="radio" aria-checked={pick === p && !custom.trim()} onClick={() => { setPick(p); setCustom(''); }}>{p}</button>
        ))}
      </div>
      <input className="input" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="다른 곳 직접 적기" maxLength={80} />
      <button className="btn btn-primary btn-lg btn-block" disabled={!choice || busy} onClick={() => onMove(choice)}>{choice ? `‘${choice}’(으)로 옮기기` : '옮길 위치를 골라 주세요'}</button>
      <button className="btn btn-ghost btn-block night-move__skip" onClick={onSkip}>옮기지 않고 평소대로</button>
    </div>
  );
}

export function elapsedSec(a: { started_at: string; paused_at?: string | null; paused_seconds?: number }, now = Date.now()) {
  const end = a.paused_at ? Date.parse(a.paused_at) : now;
  return Math.max(0, Math.floor((end - Date.parse(a.started_at)) / 1000) - (a.paused_seconds ?? 0));
}

/** Pause / resume shown at once on this device, then saved (other devices follow within a moment). */
let pauseSeq = 0;
/** Live pushes of the sitting are ignored this long after a tap, so an echo of an earlier tap cannot flip it back. */
export let pauseQuietUntil = 0;
/**
 * Pause or resume at once: the screen flips on the tap, a poll already on its way cannot flip it back,
 * and with quick taps only the answer to the last one is applied.
 */
/**
 * Checking the running sitting, made steady: a failed or malformed answer keeps what is on screen, and "nothing running"
 * is believed only when two checks in a row say so (one stray empty answer used to flash the scanner).
 * A poll that lands right after a tap keeps what the tap showed; the tap's own answer settles it.
 */
let emptyStreak = 0;
export async function pollActive<T>(qc: QueryClient, fetcher: () => Promise<T>): Promise<T> {
  const cached = qc.getQueryData(['material-active']) as T | undefined;
  const ask = async (): Promise<T | undefined> => {
    try {
      const r = await fetcher();
      if (r !== null && (typeof r !== 'object' || !(r as { id?: unknown }).id)) return undefined;
      return r;
    } catch { return undefined; }
  };
  let r = await ask();
  if (r === undefined) { if (cached !== undefined) return cached; throw new Error('확인하지 못했어요.'); }
  if (r === null && cached) {
    // Ask again right away; still empty in this check and the one before it means it really ended.
    await new Promise((ok) => setTimeout(ok, 400));
    const again = await ask();
    if (again === undefined) return cached;
    r = again;
    if (r === null) { emptyStreak += 1; if (emptyStreak < 2) return cached; }
  }
  if (r) emptyStreak = 0;
  return Date.now() < pauseQuietUntil ? (cached ?? r) : r;
}

export function togglePauseNow(qc: QueryClient, fallback: Active, send: (paused: boolean) => Promise<unknown>) {
  const cur = qc.getQueryData<Active | null>(['material-active']) ?? fallback;
  setPauseNow(qc, fallback, send, !cur.paused_at);
}

/** Puts the sitting in the given state at once (no-op when it already is). */
export function setPauseNow(qc: QueryClient, fallback: Active, send: (paused: boolean) => Promise<unknown>, next: boolean) {
  const cur = qc.getQueryData<Active | null>(['material-active']) ?? fallback;
  if (Boolean(cur.paused_at) === next) return;
  const mine = ++pauseSeq;
  pauseQuietUntil = Date.now() + 2000;
  void qc.cancelQueries({ queryKey: ['material-active'] });
  qc.setQueryData(['material-active'], pausedLocally(cur, next));
  navigator.vibrate?.(10);
  send(next)
    .then((r) => { const a = (r as { active?: Active | null } | undefined)?.active; if (mine === pauseSeq && a) qc.setQueryData(['material-active'], a); })
    .catch(() => { if (mine === pauseSeq) void qc.invalidateQueries({ queryKey: ['material-active'] }); });
}

export function pausedLocally<T extends { paused_at?: string | null; paused_seconds?: number }>(a: T, pause: boolean, now = Date.now()): T {
  if (pause) return a.paused_at ? a : { ...a, paused_at: new Date(now).toISOString() };
  if (!a.paused_at) return a;
  return { ...a, paused_at: null, paused_seconds: (a.paused_seconds ?? 0) + Math.max(0, Math.round((now - Date.parse(a.paused_at)) / 1000)) };
}
