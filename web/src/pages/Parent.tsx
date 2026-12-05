import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { keep, kept } from '../lib/keep';
import { useQuery } from '@tanstack/react-query';
import { Bell, BellOff, BookOpen, CalendarDays, Check, Clock, DoorOpen, Flag, ListPlus, Repeat, ShieldCheck, X, Armchair, Video, ListChecks, CalendarClock, School, NotebookPen, MessageCircle, ArrowUp } from 'lucide-react';
import { WherePill, type Where } from '../components/Where';
import { disablePush, enablePush, pushOn } from '../lib/push';
import { NoticePopups, type Notice } from '../components/NoticePopups';
import { AppStatus } from '../components/AppStatus';
import { PeriodList } from '../components/PeriodList';
import { useAppIdentity, useAppTheme } from '../lib/appIdentity';
import { useAskPermissions } from '../lib/askPermissions';
import { Chat, type ChatMessage } from '../components/Chat';

type Row = { title: string; start: string | null; end: string | null; minutes: number; status: 'done' | 'missed' | 'late' | 'open'; note?: string; studied?: number };
type Group = 'school' | 'academy' | 'home';
type Block = { start: string; end: string; title: string; period: number | null; group: Group; changed: boolean; meal?: boolean };
type Day = { date: string; tasks: Row[]; done: number; missed: number; visits: { in: string; out: string; minutes: number; error: number }[]; studied: number; managed: Period[]; cafe: number; schedule: Block[]; allDay: { title: string; group: Group }[] };
type Period = { n: number; no?: number; start: string; end: string; status: 'done' | 'missed' | 'pending' | 'school' | 'away' | 'upcoming' | 'now' | 'free'; studied: number; cafe: number; present?: number; moves?: { kind: 'in' | 'out' | 'outing' | 'back'; at: string; minutes?: number }[]; left?: string; came?: string; reason: string; note: string; error?: string };
type Upcoming = { date: string; title: string; kind: 'exam' | 'performance' | 'national' | 'other'; done: boolean };
type Req = { id: string; summary: string; status: 'pending' | 'applied' | 'approved' | 'rejected' | 'cancelled' | 'failed' | 'reverted'; result: string; created_at: string };
type View = {
  name: string; today: string; days: Day[]; viewer: string; key: string; approver: boolean; claimed: boolean; requests: Req[];
  activeStudy?: { subject: string; title: string; startedAt: string; until: string | null; pausedAt: string | null; pausedSeconds: number } | null;
  unassignedTasks?: { id: string; title: string; minutes: number; kind: string; deadline: string | null }[];
  upcoming: Upcoming[]; routines: { title: string; weekdays: number[]; academyLinked?: boolean; minutes: number }[];
  recurring: { title: string; category: string; weekday: number; start: string; end: string }[];
  vocab: { title: string; total: number; mastered: number; learning: number }[];
  managed: { times: [string, string][]; days: Record<string, number[]> } | null;
  goalMinutes?: number;
  seat?: { kind: 'seated' | 'away' | 'academy' | 'left' | 'outing'; at: string; reason: string; detail: string }[];
};
type Tab = 'day' | 'seat' | 'time' | 'week' | 'plan' | 'chat';
const GROUP: Record<Group, string> = { school: '학교', academy: '학원', home: '집' };
const KIND: Record<Upcoming['kind'], string> = { exam: '지필고사', performance: '수행평가', national: '국가시험', other: '일정' };
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const between = (a: string, b: string) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5);

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const dayLabel = (d: string, today: string) => {
  const [y, m, dd] = d.split('-').map(Number);
  const wd = WD[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()];
  return { top: d === today ? '오늘' : wd, num: `${m}/${dd}` };
};
const dur = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);

const SECRET_KEY = 'infotype.pa';
const secret = () => { try { return localStorage.getItem(SECRET_KEY) ?? ''; } catch { return ''; } };
async function call<T>(path: string, body?: unknown): Promise<T> {
  const s = secret();
  const headers: Record<string, string> = s ? { 'x-parent-approver': s } : {};
  const r = await fetch(path, body === undefined ? { headers } : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error ?? data?.message ?? '불러오지 못했어요.');
  return data as T;
}

/** 학부모 확인: read-only, opened by the link the student made. */
export default function Parent({ token }: { token: string }) {
  useAppIdentity('CheckIn 학부모', '/icon-parent-180.png?v=2', `/api/parent-view/${token}/manifest.webmanifest`);
  useAppTheme('parent');
  useAskPermissions(() => fetch(`/api/parent-view/${token}`).then((r) => r.json()).then((d) => String(d.key)), (sub) => fetch(`/api/parent-view/${token}/subscribe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub) }));
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['parent', token], queryFn: () => call<View>(`/api/parent-view/${token}?fresh=1`).then((v) => keep(`pv.${token}`, v)), placeholderData: () => kept<View>(`pv.${token}`), refetchOnWindowFocus: true, refetchInterval: 30_000, refetchIntervalInBackground: false, retry: (n, e) => n < 1 && !/찾을 수 없/.test((e as Error).message) });
  const [pick, setPick] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('day');
  // 자리 is asked for every few seconds while its tab is open (the rest of the page every 20 seconds)
  // asked again as soon as it answers: the server holds the question until the kiosk records something (long poll)
  const seatVer = useRef(0);
  const seatLive = useQuery({
    queryKey: ['parent-seat', token],
    queryFn: () => call<{ ver: number; log: NonNullable<View['seat']>; current: NonNullable<View['seat']>[number] | null; where?: Where | null }>(`/api/parent-view/${token}/seat?v=1&since=${seatVer.current}`).then((r) => { seatVer.current = r.ver; return r; }),
    refetchInterval: (q) => (q.state.status === 'error' ? 3000 : q.state.fetchStatus === 'fetching' ? false : 50), refetchIntervalInBackground: false, enabled: true, gcTime: 0,
  });
  const strip = useRef<HTMLElement>(null);
  const [push, setPush] = useState<boolean | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // its own home-screen app (the start page is this link)
  useEffect(() => {
    document.title = '공부 확인';
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) { link = document.createElement('link'); link.rel = 'manifest'; document.head.appendChild(link); }
    link.href = `/api/parent-view/${token}/manifest.webmanifest`;
    void pushOn().then(setPush);
  }, [token]);

  const [busy, setBusy] = useState<string | null>(null);
  const [give, setGive] = useState({ title: '', date: '', start_time: '', minutes: 50 });
  const chatLoad = useCallback((after?: string) => call<ChatMessage[]>(`/api/parent-view/${token}/chat${after ? `?after=${encodeURIComponent(after)}` : ''}`), [token]);
  const chatSend = useCallback(async (fd: FormData) => {
    const r = await fetch(`/api/parent-view/${token}/chat`, { method: 'POST', body: fd });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data?.error ?? '보내지 못했어요.');
    return data as ChatMessage;
  }, [token]);
  async function giveTask() {
    if (!give.title.trim() || !v) return;
    setMsg(null);
    try { await call(`/api/parent-view/${token}/tasks`, { title: give.title.trim(), date: give.date || v.today, start_time: give.start_time || null, minutes: give.minutes }); setGive({ title: '', date: '', start_time: '', minutes: 50 }); setMsg('할 일을 보냈어요.'); await q.refetch(); } catch (e) { setMsg((e as Error).message); }
  }
  const loadNotices = useMemo(() => (after: string) => call<Notice[]>(`/api/parent-view/${token}/notices?after=${encodeURIComponent(after)}`).then((l) => { if (l.length) void q.refetch(); return l; }), [token]); // eslint-disable-line react-hooks/exhaustive-deps
  // a new request (or one decided elsewhere) shows within seconds: a short line is asked for often, the page when it changes
  const reqState = useQuery({ queryKey: ['parent-req', token], queryFn: () => call<{ state: string; pending: number }>(`/api/parent-view/${token}/requests-state`), refetchInterval: false, refetchIntervalInBackground: false });
  // The token-scoped event stream replaces 2-second full-page polling.
  useEffect(() => {
    const events = new EventSource(`/api/parent-view/${token}/events`);
    events.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as { type?: string };
        if (data.type === 'changed') {
          void qc.invalidateQueries({ queryKey: ['parent', token] });
          void qc.invalidateQueries({ queryKey: ['parent-req', token] });
        }
      } catch { /* ignore malformed events */ }
    };
    return () => events.close();
  }, [token, qc]);
  const lastState = useRef<string | null>(null);
  useEffect(() => {
    const st = reqState.data?.state;
    if (st == null) return;
    if (lastState.current != null && lastState.current !== st) void call<View>(`/api/parent-view/${token}?fresh=1`).then((v) => qc.setQueryData(['parent', token], keep(`pv.${token}`, v))).catch(() => void q.refetch());
    lastState.current = st;
  }, [reqState.data?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  async function verdict(id: string, approve: boolean) {
    setBusy(id);
    // gone from the list at once; the answer and the page follow
    qc.setQueryData<View>(['parent', token], (old) => (old ? { ...old, requests: (old.requests ?? []).map((r) => (r.id === id ? { ...r, status: approve ? 'approved' : 'rejected' } : r)) } : old));
    try { const r = await call<{ status: string; error?: string }>(`/api/parent-view/${token}/requests/${id}/${approve ? 'approve' : 'reject'}`, {}); if (r.error) setMsg(r.error); void q.refetch(); void reqState.refetch(); } catch (e) { setMsg((e as Error).message); void q.refetch(); } finally { setBusy(null); }
  }
  const v = q.data;
  const day = useMemo(() => v?.days.find((d) => d.date === (pick ?? v.today)) ?? v?.days[0], [v, pick]);
  useEffect(() => { strip.current?.querySelector<HTMLElement>('.is-today')?.scrollIntoView({ inline: 'center', block: 'nearest' }); }, [tab, Boolean(v)]);

  async function toggle() {
    if (!v) return;
    setMsg(null);
    if (push) { await disablePush((endpoint) => call(`/api/parent-view/${token}/unsubscribe`, { endpoint })); setPush(false); return; }
    const err = await enablePush(v.key, (sub) => call(`/api/parent-view/${token}/subscribe`, sub)).catch((e: Error) => e.message);
    if (err) setMsg(err); else setPush(true);
  }

  if (q.isLoading) return <div className="pv"><div className="pv-skel" /></div>;
  if (q.isError || !v || !day) {
    const gone = /찾을 수 없/.test((q.error as Error)?.message ?? '');
    return (
      <div className="pv">
        <AppStatus update={false} />
        <div className="pv-empty">
          <b>{gone ? '열 수 없는 링크예요' : '불러오지 못했어요'}</b>
          <span>{gone ? '학생에게 새 링크를 받아 주세요.' : (q.error as Error)?.message}</span>
          {!gone && <button className="pv-btn" onClick={() => void q.refetch()} disabled={q.isFetching}>다시 시도</button>}
        </div>
      </div>
    );
  }

  const liveMinutes = day.date === v.today && v.activeStudy ? Math.max(0, Math.floor((Date.now() - new Date(v.activeStudy.startedAt).getTime() - Number(v.activeStudy.pausedSeconds || 0) * 1000 - (v.activeStudy.pausedAt ? Math.max(0, Date.now() - new Date(v.activeStudy.pausedAt).getTime()) : 0)) / 60_000)) : 0;
  const now = dayLabel(day.date, v.today);
  return (
    <div className="pv">
      <AppStatus />
      <header className="pv-head">
        <div>
          <h1>{v.name || '공부 확인'}</h1>
          <span>{(() => { const d = new Date(`${day.date}T12:00:00Z`); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${'일월화수목금토'[d.getUTCDay()]}요일${now.top === '오늘' ? '' : ` · ${now.top}`}`; })()}</span>
        </div>
        <div className="pv-head__tools">
          <button className={`pv-round${push ? ' is-on' : ''}`} onClick={() => void toggle()} aria-label={push ? '알림 끄기' : '알림 받기'}>{push ? <Bell /> : <BellOff />}</button>
        </div>
      </header>
      {msg && <p className="pv-msg">{msg}</p>}
      {/* the phone's own notifications already say it: popups only where they are off */}
      {!(typeof Notification !== 'undefined' && Notification.permission === 'granted') && <NoticePopups load={loadNotices} storeKey={`infotype.pnotice.${token}`} />}

      {v.requests.some((r) => r.status === 'pending' || r.status === 'applied') && (
        <section className="pv-card pv-approve">
          <h2><ShieldCheck /> 계획 변경</h2>
          <ul className="pv-reqs">
            {v.requests.filter((r) => r.status === 'pending' || r.status === 'applied').map((r) => (
              <li key={r.id} className={`is-${r.status}`}>
                <span className="pv-req__t">{r.summary}<small>{r.status === 'applied' ? '바뀜' : '승인 대기'}</small></span>
                {v.approver ? (
                  <span className="pv-req__go">
                    <button className="btn btn-sm" disabled={busy === r.id} onClick={() => void verdict(r.id, false)}>{r.status === 'applied' ? '되돌리기' : '거절'}</button>
                    <button className="btn btn-sm btn-primary" disabled={busy === r.id} onClick={() => void verdict(r.id, true)}>{r.status === 'applied' ? '확인' : '승인'}</button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* the phone way: the tabs sit at the bottom, under the thumb */}
      <nav className="pv-tabbar" role="tablist">
        {([['day', '할 일', <ListChecks key="i" />], ['seat', '자리', <Armchair key="i" />], ['time', '시간표', <CalendarClock key="i" />], ['week', '학원', <School key="i" />], ['plan', '계획', <NotebookPen key="i" />], ['chat', '채팅', <MessageCircle key="i" />]] as const).map(([k, l, icon]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => { setTab(k); window.scrollTo({ top: 0 }); }}>{icon}<span>{l}</span></button>
        ))}
      </nav>

      {(tab === 'day' || tab === 'time') && <nav className="pv-days" aria-label="날짜" ref={strip}>
          {v.days.map((d) => {
            const l = dayLabel(d.date, v.today);
            const ahead = d.date > v.today;
            return (
              <button key={d.date} className={`pv-day${d.date === day.date ? ' is-on' : ''}${d.date === v.today ? ' is-today' : ''}${ahead ? ' is-ahead' : ''}`} onClick={() => setPick(d.date)} aria-pressed={d.date === day.date}>
                <small>{l.top}</small><b>{l.num.split('/')[1]}</b>
                <i className={d.missed ? 'is-x' : d.done && !ahead ? 'is-ok' : ''} />
              </button>
            );
          })}
        </nav>}

      {tab === 'day' && <>
        {day.date === v.today && <ParentHero day={day} current={seatLive.data?.current ?? null} where={seatLive.data?.where ?? null} goal={v.goalMinutes || 180} live={liveMinutes} onSeat={() => { setTab('seat'); window.scrollTo({ top: 0 }); }} />}
        {day.date === v.today && v.activeStudy && <ActiveStudy study={v.activeStudy} />}
        {day.date === v.today && Boolean(v.unassignedTasks?.length) && (
          <section className="pv-card pv-unassigned">
            <h2><ListChecks /> 미배정 과제</h2>
            <ul>{v.unassignedTasks!.map((task) => <li key={task.id}><strong>{task.title}</strong><small>{task.minutes}분 · 미배정</small></li>)}</ul>
          </section>
        )}
      {day.date <= v.today && (
          <section className="pv-stats">
            <div style={{ ['--p' as string]: day.tasks.length ? day.done / day.tasks.length : 0 }}><b>{day.done}<small>/{day.tasks.length}</small></b><span>완료</span></div>
            <div className={day.missed ? 'is-x' : ''} style={{ ['--p' as string]: day.tasks.length ? day.missed / day.tasks.length : 0 }}><b>{day.missed}</b><span>안 함</span></div>
            <div style={{ ['--p' as string]: Math.min(1, (day.studied + liveMinutes) / (v.goalMinutes || 180)) }}><b><Dur m={day.studied + liveMinutes} /></b><span>공부 · 목표 <Dur m={v.goalMinutes || 180} /></span></div>
          </section>
        )}
        {day.date === v.today && <WeekCard days={v.days.filter((d) => d.date <= v.today)} today={v.today} />}
        <TaskList day={day} today={v.today} />
        {day.managed.length > 0 && (
          <section className="pv-card">
            <h2><DoorOpen /> 독서실</h2>
            {day.managed[0]?.error ? <p className="pv-none small">불러오지 못했어요 · {day.managed[0].error}</p> : null}
            <PeriodList list={day.managed} showReason />
          </section>
        )}
      </>}

      {tab === 'time' && <>
        <section className="pv-card">
          <h2><CalendarDays /> 하루 일정</h2>
          <Agenda day={day} today={v.today} />
        </section>

        {day.date <= v.today && (
          <section className="pv-card">
            <h2><DoorOpen /> 독서실</h2>
            {day.visits.length ? (
              <ul className="pv-visits">
                {day.visits.map((x, i) => (
                  <li key={i}><b>{x.in}</b><span className="pv-arrow" aria-hidden /><b>{x.out}</b><small>{dur(x.minutes)}</small></li>
                ))}
              </ul>
            ) : <p className="pv-none">기록 없음</p>}
          </section>
        )}

      </>}

      {tab === 'seat' && <SeatCard log={seatLive.data?.log ?? v.seat ?? []} current={seatLive.data?.current ?? null} where={seatLive.data?.where ?? null} token={token} />}
      {tab === 'week' && <AcademyWeek days={v.days} today={v.today} recurring={v.recurring} />}

      {tab === 'plan' && <>
        {v.approver && (
          <section className="pv-card">
            <h2><ListPlus /> 할 일 주기</h2>
            <form className="pv-give" onSubmit={(e) => { e.preventDefault(); void giveTask(); }}>
              <div className="pv-give__top">
                <input className="input" value={give.title} onChange={(e) => setGive({ ...give, title: e.target.value })} maxLength={80} placeholder="할 일" aria-label="할 일" />
                <button className="pv-send" disabled={!give.title.trim()} aria-label="보내기"><ArrowUp size={20} strokeWidth={2.6} /></button>
              </div>
              <div className="pv-chips">
                {Array.from({ length: 7 }, (_, i) => { const d = new Date(`${v.today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i); const iso = d.toISOString().slice(0, 10); return (
                  <button key={iso} type="button" className={`pv-chip num${(give.date || v.today) === iso ? ' is-on' : ''}`} onClick={() => setGive({ ...give, date: iso })}>{i === 0 ? '오늘' : i === 1 ? '내일' : `${d.getUTCDate()}일 ${'일월화수목금토'[d.getUTCDay()]}`}</button>
                ); })}
              </div>
              <div className="pv-give__row">
                <div className="pv-chips">
                  <button type="button" className={`pv-chip${!give.start_time ? ' is-on' : ''}`} onClick={() => setGive({ ...give, start_time: '' })}>빈 시간에</button>
                  <input className={`input num pv-time${give.start_time ? ' is-on' : ''}`} type="time" value={give.start_time} onChange={(e) => setGive({ ...give, start_time: e.target.value })} aria-label="시간" />
                </div>
                <div className="pv-chips">
                  {[30, 50, 60, 90, 120].map((m) => <button key={m} type="button" className={`pv-chip num${give.minutes === m ? ' is-on' : ''}`} onClick={() => setGive({ ...give, minutes: m })}>{m}분</button>)}
                </div>
              </div>
            </form>
          </section>
        )}
        <PlanAhead days={v.days} today={v.today} />
        <section className="pv-card">
          <h2><Flag /> 다가오는 시험·평가</h2>
          {v.upcoming.length ? (
            <ul className="pv-up">
              {v.upcoming.map((u, i) => {
                const n = between(v.today, u.date);
                const [, m, dd] = u.date.split('-').map(Number);
                return (
                  <li key={i} className={`k-${u.kind}${u.done ? ' is-done' : ''}`}>
                    <span className="pv-dday num">{n === 0 ? 'D-day' : `D-${n}`}</span>
                    <span className="pv-title">{u.title}<small>{m}/{dd} · {KIND[u.kind]}{u.done ? ' · 제출함' : ''}</small></span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="pv-none">두 달 안에 없음</p>}
        </section>
        {v.routines.length > 0 && <section className="pv-card">
          <h2><Repeat /> 반복 숙제</h2>
          {v.routines.length ? (
            <ul className="pv-tasks">
              {v.routines.map((r, i) => (
                <li key={i} className="pv-routine">
                  <span className="pv-time num">{r.minutes}분</span>
                  <span className="pv-title">{r.title}</span>
                  <span className="pv-mark">{r.academyLinked ? '학원 수업 기준' : r.weekdays.length >= 7 ? '매일' : WEEK.filter((d) => r.weekdays.includes(d)).map((d) => WD[d]).join('')}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>}
        {v.vocab.length > 0 && (
          <section className="pv-card">
            <h2><BookOpen /> 단어</h2>
            <ul className="pv-vocab">
              {v.vocab.map((b, i) => (
                <li key={i}>
                  <div><span className="pv-title">{b.title}</span><small className="num">{b.mastered} / {b.total}</small></div>
                  <div className="pv-bar" role="img" aria-label={`외움 ${b.mastered}, 공부 중 ${b.learning - b.mastered}, 전체 ${b.total}`}>
                    <i style={{ width: `${(b.mastered / b.total) * 100}%` }} />
                    <i className="is-soft" style={{ width: `${(Math.max(0, b.learning - b.mastered) / b.total) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </>}

      {tab === 'chat' && (
        <Chat
          me="parent"
          load={chatLoad}
          send={chatSend}
          photoUrl={(id) => `/api/parent-view/${token}/chat/photo/${id}`}
          onError={(m) => setMsg(m)}
        />
      )}
    </div>
  );
}



function ActiveStudy({ study }: { study: NonNullable<View["activeStudy"]> }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(id); }, []);
  const pausedNow = study.pausedAt ? Math.max(0, now - new Date(study.pausedAt).getTime()) : 0;
  const elapsed = Math.max(0, Math.floor((now - new Date(study.startedAt).getTime() - Number(study.pausedSeconds || 0) * 1000 - pausedNow) / 60_000));
  const started = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Seoul" }).format(new Date(study.startedAt));
  return <section className="pv-card pv-active-study"><h2><BookOpen /> 지금 공부 중</h2><b>{study.title || study.subject || "학습"}</b><strong className="num">{Math.floor(elapsed / 60)}시간 {elapsed % 60}분</strong><small>{study.pausedAt ? '일시정지 중' : '진행 중'} · 시작 {started}</small></section>;
}

function Dur({ m }: { m: number }) {
  if (m < 60) return <>{m}<small>분</small></>;
  return <>{Math.floor(m / 60)}<small>시간</small>{m % 60 ? <>{m % 60}<small>분</small></> : null}</>;
}

type Item = { start: string | null; end: string | null; title: string; tag: string; tone: string; mark?: React.ReactNode; sub?: string };
/** One day as "몇 시 · 무엇": classes, 학원, meals, tasks (with whether they were done then). */
function itemsOf(day: Day, today: string): Item[] {
  const out: Item[] = [];
  for (const b of day.schedule) {
    out.push({ start: b.start, end: b.end, title: `${b.period ? `${b.period}교시 ` : ''}${b.title}`, tag: b.meal ? '밥' : GROUP[b.group], tone: b.meal ? 'meal' : b.group, sub: b.changed ? '시간표 변경' : undefined });
  }
  for (const t of day.tasks) {
    const past = day.date <= today && t.status !== 'open';
    out.push({
      start: t.start, end: t.end, title: t.title, tag: '할 일', tone: `task is-${t.status}`,
      mark: t.status === 'done' ? <Check /> : t.status === 'missed' ? <X /> : t.status === 'late' ? <><X /><small>늦게</small></> : null,
      sub: (t.status === 'missed' || t.status === 'late') && t.note ? `사유 · ${t.note}` : past && t.start ? `그 시간 공부 ${t.studied ?? 0}분` : !t.start ? '시간 없음' : undefined,
    });
  }
  return out.sort((a, b) => String(a.start ?? '99').localeCompare(String(b.start ?? '99')));
}
function Agenda({ day, today }: { day: Day; today: string }) {
  const items = itemsOf(day, today);
  if (!items.length && !day.allDay.length) return <p className="pv-none">일정 없음</p>;
  return (
    <>
      {day.allDay.length > 0 && <div className="pv-chips">{day.allDay.map((a, i) => <span key={i} className={`g-${a.group}`}>{a.title}</span>)}</div>}
      <ul className="pv-agenda">
        {items.map((it, i) => (
          <li key={i} className={`t-${it.tone}`}>
            <span className="pv-agenda__time num">{it.start ?? ''}<small>{it.end ?? ''}</small></span>
            <span className="pv-agenda__what"><b>{it.title}</b>{it.sub && <small>{it.sub}</small>}</span>
            <span className="pv-agenda__tag">{it.mark ?? it.tag}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The day's tasks, one per line, with whether each was done at its time. */
function TaskList({ day, today }: { day: Day; today: string }) {
  const nowM = (() => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); })();
  const m = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : -1);
  const list = [...day.tasks].sort((a, b) => String(a.start ?? '99').localeCompare(String(b.start ?? '99')));
  return (
    <section className="pv-card">
      <h2><Clock /> 할 일</h2>
      {!list.length ? <p className="pv-none">할 일 없음</p> : (
        <ul className="pv-tl">
          {list.map((t, i) => {
            const now = day.date === today && t.status === 'open' && t.start && m(t.start) <= nowM && nowM < m(t.end);
            const label = now ? '지금' : '';
            const sub = t.status === 'missed' ? (t.note ? `미완료 · 사유 ${t.note}` : '미완료') : t.status === 'late' ? (t.note ? `늦게 완료 · 사유 ${t.note}` : '늦게 완료') : t.status === 'done' && t.start ? `그 시간 공부 ${t.studied ?? 0}분` : '';
            return (
              <li key={i} className={`is-${now ? 'now' : t.status}`}>
                <span className="pv-tl__time num">{t.start ?? '—'}{t.end ? <small>{t.end}</small> : null}</span>
                <span className="pv-tl__what"><b>{t.title}</b>{sub && <small>{sub}</small>}</span>
                <span className="pv-tl__s" title={label || undefined} aria-label={label || undefined}><i className="pv-dot">{t.status === 'done' ? <Check size={16} strokeWidth={3} /> : t.status === 'missed' || t.status === 'late' ? <X size={16} strokeWidth={3} /> : null}</i></span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** 주간 학원 일정: the coming seven days, each day's 학원 classes with their times (휴강 left out, changes marked). */
function AcademyWeek({ days, today, recurring }: { days: Day[]; today: string; recurring: View['recurring'] }) {
  // the coming seven days, from today
  const week = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${today}T00:00:00Z`) + i * 864e5).toISOString().slice(0, 10));
  return (
    <section className="pv-card">
      <h2><CalendarDays /> 일주일 학원</h2>
      <ul className="pv-acad">
        {week.map((date) => {
          const d = days.find((x) => x.date === date);
          const w = new Date(`${date}T00:00:00Z`).getUTCDay();
          // a day outside what the page holds falls back to the weekly plan
          const list = d
            ? d.schedule.filter((b) => b.group === 'academy' && !b.meal).map((b) => ({ start: b.start, end: b.end, title: b.title, changed: b.changed }))
            : recurring.filter((r) => r.weekday === w && r.category === '학원').map((r) => ({ start: r.start.slice(0, 5), end: r.end.slice(0, 5), title: r.title, changed: false }));
          return (
            <li key={date} className={date === today ? 'is-today' : undefined}>
              <div className="pv-acad__d"><b>{WD[w]}</b><span className="num">{Number(date.slice(5, 7))}/{Number(date.slice(8, 10))}</span></div>
              <div className="pv-acad__l">
                {list.length ? list.map((c, i) => (
                  <div key={i} className={`pv-acad__c${c.changed ? ' is-changed' : ''}`}>
                    <span className="num">{c.start}–{c.end}</span>
                    <b>{c.title}</b>
                  </div>
                )) : <span className="pv-acad__none">없음</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 자리: what the kiosk saw today — sitting at the desk or away (and why), and 학원 ending early. */
function SeatCard({ log, current, where, token }: { log: NonNullable<View['seat']>; current: NonNullable<View['seat']>[number] | null; where: Where | null; token: string }) {
  const state = current ?? [...log].reverse().find((x) => x.kind !== 'academy');
  const [cam, setCam] = useState(false);
  return (
    <section className="pv-card">
      <h2><Armchair /> 자리</h2>
      {state && (
        <div className={`pv-seat is-${state.kind}`}>
          <b>{state.kind === 'seated' ? '착석 중' : state.kind === 'left' ? '퇴실' : state.kind === 'outing' ? '외출' : '자리 비움'}</b>
          <span className="num">{state.at}부터</span>
          {state.kind === 'seated' && <button className="pv-cam-btn" onClick={() => setCam(true)}><Video size={16} /> 카메라 보기</button>}
        </div>
      )}
      <WherePill where={where} />
      {cam && <WatchCam token={token} onClose={() => setCam(false)} />}
      {!log.length && <p className="pv-none">{state ? '오늘 기록 없음' : '아직 자리 기록이 없어요'}</p>}
      <ul className="pv-seat-log">
        {[...log].reverse().map((x, i) => (
          <li key={i} className={`is-${x.kind}`}>
            <span className="num">{x.at}</span>
            <b>{x.kind === 'seated' ? '자리 착석' : x.kind === 'away' ? '자리 비움' : x.kind === 'left' ? '퇴실' : x.kind === 'outing' ? `외출 · ${x.detail}` : x.detail}</b>
            {x.kind === 'away' && x.reason && <em>{x.reason}</em>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The kiosk camera, a picture a second, while the student sits there (they are told it is on). */
function WatchCam({ token, onClose }: { token: string; onClose: () => void }) {
  const [src, setSrc] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let stop = false;
    let url = '';
    let keepTimer = 0;
    let pullTimer = 0;
    const began = Date.now();
    const ask = async () => {
      try {
        const r = await fetch(`/api/parent-view/${token}/watch`, { method: 'POST', cache: 'no-store' });
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          if (!stop) setErr(d?.error ?? '카메라를 연결할 수 없어요.');
          return false;
        }
        if (!stop) setErr('');
        return true;
      } catch {
        if (!stop) setErr('카메라 연결을 확인하고 있어요.');
        return false;
      }
    };
    const renew = async () => { await ask(); if (!stop) keepTimer = window.setTimeout(renew, 20_000); };
    const pull = async () => {
      if (stop) return;
      try {
        const r = await fetch(`/api/parent-view/${token}/watch/frame`, { cache: 'no-store' });
        if (r.status === 200) {
          const at = Number(r.headers.get('X-Frame-At') || 0);
          if (at && Date.now() - at > 5_000) {
            if (!stop) setErr('키오스크 카메라 신호가 끊겼어요. 키오스크 화면을 확인해 주세요.');
          } else {
            const b = await r.blob();
            if (!stop) {
              const next = URL.createObjectURL(b);
              setSrc(next);
              setErr('');
              if (url) URL.revokeObjectURL(url);
              url = next;
            }
          }
        } else if (r.status === 204 && Date.now() - began > 5_000 && !stop) {
          setErr('키오스크에서 카메라 화면을 보내지 않고 있어요. 키오스크가 켜져 있는지 확인해 주세요.');
        } else if (!r.ok && !stop) {
          setErr('카메라 화면을 불러오지 못했어요.');
        }
      } catch {
        if (!stop && Date.now() - began > 5_000) setErr('카메라 연결이 불안정해요. 다시 연결 중이에요.');
      }
      if (!stop) pullTimer = window.setTimeout(pull, 1000);
    };
    void ask().then(() => { if (!stop) void pull(); });
    keepTimer = window.setTimeout(renew, 20_000);
    return () => {
      stop = true; window.clearTimeout(keepTimer); window.clearTimeout(pullTimer);
      if (url) URL.revokeObjectURL(url);
      void fetch(`/api/parent-view/${token}/watch`, { method: 'DELETE' }).catch(() => undefined);
    };
  }, [token]);
  return (
    <div className="pv-cam" role="dialog" aria-modal="true" aria-label="카메라">
      <div className="pv-cam__box">
        {src ? <img src={src} alt="키오스크 카메라 화면" /> : <span className="chat-spin" aria-label="불러오는 중" />}
        {err && <p className="pv-cam__status" role="status">{err}</p>}
      </div>
      <button className="pv-cam__close" onClick={onClose} aria-label="닫기"><X size={22} /></button>
    </div>
  );
}


/** 최근 7일, the way 그린램프's weekly report reads: 출석 일수, 공부 시간 against 31~40시간, 빠진 관리 교시 (on days
 * the student came) and the days not come at all. */
function WeekCard({ days, today }: { days: { date: string; visits: unknown[]; studied: number; managed: { status: string; reason?: string }[] }[]; today: string }) {
  const came = (d: (typeof days)[number]) => d.visits.length > 0 || d.studied > 0 || d.managed.some((p) => p.status === 'done');
  const past = days.filter((d) => d.date < today || came(d));
  const attend = past.filter(came).length;
  const absent = past.filter((d) => d.date < today && !came(d) && d.managed.some((p) => p.status === 'missed')).length;
  const minutes = days.reduce((a, d) => a + d.studied, 0);
  const missed = past.filter(came).flatMap((d) => d.managed.filter((p) => p.status === 'missed'));
  const noReason = missed.filter((p) => !p.reason).length;
  const h = minutes / 60;
  return (
    <section className="pv-card pv-week">
      <h2><CalendarDays /> 최근 7일</h2>
      <div className="pv-week__nums">
        <div><b className="num">{attend}<small>일</small></b><span>출석</span>{absent > 0 && <small className="num">안 온 날 {absent}</small>}</div>
        <div><b className="num">{Math.floor(h)}<small>시간</small>{minutes % 60 ? <>{minutes % 60}<small>분</small></> : null}</b><span>공부</span></div>
        <div className={noReason ? 'is-x' : ''}><b className="num">{missed.length}</b><span>빠진 교시</span>{noReason > 0 && <small className="num">사유 없음 {noReason}</small>}</div>
      </div>
      <div className="pv-week__bar" style={{ ['--p' as string]: Math.min(1, h / 40), ['--a' as string]: 31 / 40 }} role="img" aria-label={`목표 31시간 중 ${Math.floor(h)}시간`}>
        <i />
      </div>
      <div className="pv-week__scale num"><span>0</span><span style={{ left: `${(31 / 40) * 100}%` }}>목표 31</span><span>40시간</span></div>
    </section>
  );
}

/** 다음 7일 계획: what is set for each day ahead (time, title, minutes) and how much in all. */
function PlanAhead({ days, today }: { days: { date: string; tasks: { title: string; start?: string | null; end?: string | null; minutes: number; status: string }[] }[]; today: string }) {
  const ahead = days.filter((d) => d.date > today).slice(0, 7);
  if (!ahead.length) return null;
  return (
    <section className="pv-card pv-ahead">
      <h2><ListChecks /> 다음 7일 계획</h2>
      <ul>
        {ahead.map((d) => {
          const [, m, dd] = d.date.split('-').map(Number);
          const wd = '일월화수목금토'[new Date(`${d.date}T12:00:00Z`).getUTCDay()];
          const total = d.tasks.reduce((a, t) => a + (t.minutes || 0), 0);
          return (
            <li key={d.date}>
              <div className="pv-ahead__day"><b className="num">{m}/{dd}</b><span>{wd}</span><em className="num">{d.tasks.length ? `${d.tasks.length}개 · ${Math.floor(total / 60) ? `${Math.floor(total / 60)}시간 ` : ''}${total % 60 ? `${total % 60}분` : ''}` : '없음'}</em></div>
              {d.tasks.length > 0 && <ol>{d.tasks.slice().sort((a, b) => String(a.start ?? '99').localeCompare(String(b.start ?? '99'))).map((t, i) => <li key={i}><span className="num">{t.start ? String(t.start).slice(0, 5) : '미정'}</span>{t.title}</li>)}</ol>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const HERO_WORD = { seated: '자리에서 공부 중', away: '잠깐 자리 비움', outing: '외출', academy: '학원', left: '독서실 밖' } as const;

/** 지금: where the student is (seat log and 그린램프), since when, the 교시 and the task now, and the day's study against
 * its goal as a ring. */
function ParentHero({ day, current, where, goal, live, onSeat }: { day: Day; current: NonNullable<View['seat']>[number] | null; where: Where | null; goal: number; live: number; onSeat: () => void }) {
  const k = new Date(Date.now() + 9 * 3600e3);
  const nowMin = k.getUTCHours() * 60 + k.getUTCMinutes();
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const period = day.managed.find((p) => !p.error && p.start && m(p.start) <= nowMin && nowMin < m(p.end));
  const task = day.tasks.find((t) => t.start && t.end && m(String(t.start)) <= nowMin && nowMin < m(String(t.end)));
  const nextTask = day.tasks.filter((t) => t.start && m(String(t.start)) > nowMin).sort((a, b) => String(a.start).localeCompare(String(b.start)))[0];
  const state = current?.kind ?? (where?.place === 'out' ? 'left' : null);
  const studied = day.studied + live;
  const p = Math.min(1, studied / goal);
  const R = 34, C = 2 * Math.PI * R;
  const seat = where && where.place !== 'unknown' ? [where.room, where.seat].filter(Boolean).join(' ') : '';
  return (
    <section className={`pv-hero is-${state ?? 'none'}`}>
      <button type="button" className="pv-hero__main" onClick={onSeat}>
        <span className="pv-hero__state"><i />{state ? HERO_WORD[state] : '기록 없음'}</span>
        <span className="pv-hero__sub num">{[current?.at ? `${current.at}부터` : '', seat, current?.kind === 'away' && current.reason ? current.reason : ''].filter(Boolean).join(' · ')}</span>
        {(period || task) && (
          <span className="pv-hero__now">
            {period && <b className="num">{period.no ?? period.n}교시 · {m(period.end) - nowMin}분 남음</b>}
            {task && <em>{task.title}</em>}
          </span>
        )}
        {!task && nextTask && <span className="pv-hero__next num">다음 {String(nextTask.start).slice(0, 5)} {nextTask.title}</span>}
      </button>
      <div className="pv-hero__ring" role="img" aria-label={`오늘 공부 ${studied}분, 목표 ${goal}분`}>
        <svg viewBox="0 0 80 80"><circle cx="40" cy="40" r={R} className="pv-hero__track" /><circle cx="40" cy="40" r={R} className="pv-hero__fill" style={{ strokeDasharray: C, strokeDashoffset: C * (1 - p) }} /></svg>
        <span><b className="num">{Math.floor(studied / 60)}<small>h</small>{studied % 60}<small>m</small></b><small className="num">/ {Math.round(goal / 60)}시간</small></span>
      </div>
    </section>
  );
}
