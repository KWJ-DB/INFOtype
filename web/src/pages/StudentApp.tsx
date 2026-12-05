import { keep, kept } from '../lib/keep';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MessageCircle, ScanLine, Sun, X } from 'lucide-react';
import { WherePill, type Where } from '../components/Where';
import { RouteMap, useRoute } from '../components/RouteMap';
import { del, get, post, setKioskToken } from '../lib/api';
import { useAskPermissions } from '../lib/askPermissions';
import { nowMinutesKST, todayKST } from '../lib/format';
import { useSession } from '../lib/session';
import { useAppIdentity, useAppTheme } from '../lib/appIdentity';
import { AppStatus } from '../components/AppStatus';
import { ReasonPrompt } from '../components/ReasonPrompt';
import { TodayManaged } from './Today';
import { useTaskChecks } from '../components/tasks';
import type { Block, Day } from '../lib/types';
import type { Active } from './materials-common';

const ScanStudy = lazy(() => import('./ScanStudy'));
const ChatPage = lazy(() => import('./ChatPage'));

type Tab = 'today' | 'scan' | 'chat';
const SHOWN = new Set<Block['kind']>(['task', 'lesson', 'recurring', 'change', 'session']);
const hm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** 학생: a light app of its own — today (what, when, the 관리 교시), the book scanner, and the chat. */
export default function StudentApp({ token }: { token?: string }) {
  useAppIdentity('CheckIn 학생', '/icon-student-180.png?v=2', token ? `/api/auth/student-link/${token}/manifest.webmanifest` : '/manifest-student.webmanifest');
  useAppTheme('student');
  useEffect(() => { if (token) setKioskToken(token); return () => setKioskToken(null); }, [token]);
  // the scanner is fetched while the first screen is shown, so its tab opens at once
  useEffect(() => { const t = setTimeout(() => { void import('./ScanStudy'); void import('./ChatPage'); }, 200); return () => clearTimeout(t); }, []);
  useAskPermissions(() => get<{ key: string }>('/api/push/key').then((r) => r.key), (sub) => post('/api/push/subscribe', { ...sub, app: 'student', home: window.location.pathname }), true);
  // a label read by the phone camera (…/s/<token>?c=CODE) opens the scanner on it
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(window.location.search).get('c') ? 'scan' : 'today'));
  return (
    <div className="sa">
      <AppStatus />
      <main className="sa-main">
        {tab === 'today' && <TodayList />}
        <Suspense fallback={<div className="sa-wait"><span className="chat-spin" /></div>}>
          {tab === 'scan' && <ScanStudy token={token} bare />}
          {tab === 'chat' && <ChatPage />}
        </Suspense>
      </main>
      <nav className="sa-tabs" role="tablist">
        {([['today', '오늘', <Sun key="i" />], ['scan', '책 스캔', <ScanLine key="i" />], ['chat', '채팅', <MessageCircle key="i" />]] as const).map(([k, l, icon]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{icon}<span>{l}</span></button>
        ))}
      </nav>
    </div>
  );
}

function TodayList() {
  const { me } = useSession();
  const date = todayKST();
  const day = useQuery({ queryKey: ['week', date, 1, false], queryFn: () => get<{ days: Day[]; unassignedTasks?: { id: string; title: string; duration_minutes: number }[] }>(`/api/schedule/week?from=${date}&days=1&external=0`).then((v) => keep(`sa-day.${date}`, v)), placeholderData: () => kept<{ days: Day[]; unassignedTasks?: { id: string; title: string; duration_minutes: number }[] }>(`sa-day.${date}`), refetchInterval: 15_000, staleTime: 5_000 });
  const now = nowMinutesKST();
  const checks = useTaskChecks();
  const missedIds = new Set((checks.data ?? []).filter((x) => x.date === date && x.result === 'missed' && x.task_id).map((x) => x.task_id as string));
  const blocks = (day.data?.days?.[0]?.blocks ?? [])
    .filter((b) => SHOWN.has(b.kind) && !b.cancelled && b.category !== '휴강' && b.start != null && b.end != null)
    .sort((a, b) => a.start! - b.start!);
  const d = new Date(`${date}T12:00:00Z`);
  return (
    <div className="sa-today">
      <header className="sa-head">
        <h1>{me?.name || '오늘'}</h1>
        <span>{d.getUTCMonth() + 1}월 {d.getUTCDate()}일 {'일월화수목금토'[d.getUTCDay()]}요일</span>
      </header>
      <NowCard blocks={blocks} now={now} date={date} />
      <SeatNow />
      <MealAdd />
      <AcademyWay blocks={blocks} now={now} />
      <ReasonPrompt inline />
      <TodayManaged today={date} />
      {Boolean(day.data?.unassignedTasks?.length) && <section className="panel">
        <div className="panel-head"><h2>배정 대기</h2></div>
        <ul className="sa-list">{day.data!.unassignedTasks!.map(task=><li className="sa-item" key={task.id}>
          <span className="sa-title">{task.title}</span><span className="sa-check is-miss"><small>{task.duration_minutes}분</small></span>
        </li>)}</ul>
      </section>}
      <section className="panel">
        <div className="panel-head"><h2>오늘 시간표</h2></div>
        <ul className="sa-list">
          {day.isLoading && <li className="sa-none">불러오는 중</li>}
          {!day.isLoading && !blocks.length && <li className="sa-none">오늘 일정 없음</li>}
          {blocks.map((b) => {
            const live = b.start! <= now && now < b.end!;
            const past = b.end! <= now;
            const missed = b.kind === 'task' && !b.completed && (past || missedIds.has(b.id));
            return (
              <li key={`${b.kind}-${b.id}`} className={`sa-item is-${b.kind}${live ? ' is-now' : ''}${past ? ' is-past' : ''}${b.completed ? ' is-done' : ''}`}>
                <span className="sa-time num">{hm(b.start!)}<small>{hm(b.end!)}</small></span>
                <span className="sa-title">{b.kind === 'lesson' && b.period ? `${b.period}교시 ` : ''}{b.title.replace(/\s*\((?:남은\s*\d+분|\d+\/\d+)\)/g, '').replace(/\s*미완료\s*$/, '')}</span>
                {b.kind === 'task' && (
                  <span className={`sa-check${b.completed ? ' is-on' : missed ? ' is-miss' : ''}`} role="img" aria-label={b.completed ? '완료' : undefined}>{!b.completed && missed ? <X size={18} strokeWidth={3} /> : b.completed ? <Check size={18} strokeWidth={3} /> : null}</span>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

type SeatRow = { kind: 'seated' | 'away' | 'academy' | 'left' | 'outing'; at: string; reason: string; detail: string };
const SEAT_WORD: Record<SeatRow['kind'], string> = { seated: '착석 중', away: '자리 비움', left: '퇴실', outing: '외출', academy: '학원' };

/** 자리: the same log the parents see, now and through the day. */
function SeatNow() {
  // asked again as soon as it answers: the server holds the question until the kiosk records something (long poll)
  const seatVer = useRef(0);
  const log = useQuery({ queryKey: ['seat-log-live'], queryFn: () => get<{ ver: number; log: SeatRow[]; current?: SeatRow | null; where?: Where | null }>(`/api/kiosk/seat-log?v=1&since=${seatVer.current}`).then((r) => { seatVer.current = r.ver; keep('sa-seat', r.log); return r; }), placeholderData: () => { const cached = kept<SeatRow[]>('sa-seat'); return cached ? { ver: 0, log: cached, current: null } : undefined; }, refetchInterval: (q) => (q.state.status === 'error' ? 3000 : q.state.fetchStatus === 'fetching' ? false : 50), staleTime: 0 });
  const rows = log.data?.log ?? [];
  const state = log.data?.current ?? [...rows].reverse().find((x) => x.kind !== 'academy') ?? null;
  const [open, setOpen] = useState(false);
  return (
    <section className="panel sa-seat">
      <button type="button" className={`pv-seat is-${state?.kind ?? 'left'}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <b>{state ? SEAT_WORD[state.kind] : '자리'}</b>
        {state && <span className="num">{state.at}부터</span>}
        <span className="sa-seat__n num">{rows.length || (log.isLoading ? '…' : '—')}</span>
      </button>
      <WherePill where={log.data?.where ?? null} />
      {!rows.length && <p className="sa-seat-empty">{log.isLoading ? '자리 상태 확인 중' : state ? '오늘 기록 없음' : '아직 자리 기록이 없어요'}</p>}
      {open && rows.length > 0 && (
        <ul className="pv-seat-log">
          {[...rows].reverse().map((x, i) => (
            <li key={i} className={`is-${x.kind}`}>
              <span className="num">{x.at}</span>
              <b>{x.kind === 'seated' ? '자리 착석' : x.kind === 'away' ? '자리 비움' : x.kind === 'left' ? '퇴실' : x.kind === 'outing' ? `외출 · ${x.detail}` : x.detail}</b>
              {x.kind === 'away' && x.reason && <em>{x.reason}</em>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 밥 약속: the day, the time (any), how long, and where if known; tasks sitting there move to free time, and the
 * 나갈 시간 is told like a 학원's. The ones ahead are listed and can be taken back. */
type Plan = { id: string; date: string; title: string; start_time: string; end_time: string; location: string };
function MealAdd() {
  const qc = useQueryClient();
  const base = todayKST();
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(`${base}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); });
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(base);
  const [at, setAt] = useState('18:00');
  const [len, setLen] = useState(60);
  const [title, setTitle] = useState('친구랑 밥');
  const [place, setPlace] = useState('');
  const [busy, setBusy] = useState(false);
  const plans = useQuery({ queryKey: ['meal-plans', base], queryFn: () => get<Plan[]>(`/api/weekly-schedule?from=${base}&to=${days[6]}`).then((l) => l.filter((x) => /밥|식사|약속/.test(x.title) && x.start_time)) });
  const end = (t: string) => { const m = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) + len; return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  const label = (d: string) => { const x = new Date(`${d}T12:00:00Z`); return d === base ? '오늘' : d === days[1] ? '내일' : `${x.getUTCDate()}일 ${'일월화수목금토'[x.getUTCDay()]}`; };
  async function save() {
    if (!at) return;
    setBusy(true);
    try {
      await post('/api/weekly-schedule', { date: day, title: /밥|식사|약속/.test(title) ? title.trim() : `${title.trim() || '친구'} 밥`, category: '개인', start_time: at, end_time: end(at), location: place.trim() });
      setOpen(false); setPlace('');
      void qc.invalidateQueries();
    } finally { setBusy(false); }
  }
  async function drop(id: string) { await del(`/api/weekly-schedule/${id}`); void qc.invalidateQueries(); }
  return (
    <section className="panel sa-meal">
      <button type="button" className="sa-meal__head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <b>밥 약속</b><span className="num">{open ? '' : '추가'}</span>
      </button>
      {(plans.data ?? []).length > 0 && (
        <ul className="sa-meal__list">
          {plans.data!.map((x) => (
            <li key={x.id}>
              <b className="num">{label(x.date)} {x.start_time.slice(0, 5)}–{x.end_time.slice(0, 5)}</b>
              <span>{x.title}{x.location ? ` · ${x.location}` : ''}</span>
              <button type="button" aria-label="취소" onClick={() => void drop(x.id)}><X size={16} /></button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="sa-meal__body">
          <div className="sa-chips">{days.map((d) => <button key={d} type="button" className={`sa-chip num${day === d ? ' is-on' : ''}`} onClick={() => setDay(d)}>{label(d)}</button>)}</div>
          <div className="sa-meal__row">
            <input className="input num" type="time" value={at} onChange={(e) => setAt(e.target.value)} aria-label="시간" />
            <div className="sa-chips">{[30, 60, 90, 120].map((m) => <button key={m} type="button" className={`sa-chip num${len === m ? ' is-on' : ''}`} onClick={() => setLen(m)}>{m}분</button>)}</div>
          </div>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={40} aria-label="누구랑" placeholder="누구랑" />
          <input className="input" value={place} onChange={(e) => setPlace(e.target.value)} maxLength={120} aria-label="장소" placeholder="장소" />
          <button type="button" className="btn btn-primary" disabled={!at || busy} onClick={() => void save()}>{label(day)} {at}–{end(at)} 넣기</button>
        </div>
      )}
    </section>
  );
}

/** 다음 학원 가는 길: the walk from the 독서실 and when to leave. */
function AcademyWay({ blocks, now }: { blocks: Block[]; now: number }) {
  const next = blocks.find((b) => b.category === '학원' && b.kind !== 'task' && b.start! > now);
  const way = useRoute(next ? (next.location || next.title) : null);
  if (!next || !way.data?.found) return null;
  return (
    <section className="panel sa-way">
      <div className="panel-head"><h2>{next.title} 가는 길</h2></div>
      <RouteMap route={way.data} start={next.start!} title={next.title} />
    </section>
  );
}

type MP = { n: number; no?: number; s: number; e: number; status: string };
const WMO = (c: number) => (c === 0 ? '맑음' : c <= 3 ? '구름' : c <= 48 ? '안개' : c <= 67 ? '비' : c <= 77 ? '눈' : c <= 82 ? '소나기' : c <= 86 ? '눈' : '뇌우');
const durW = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);

/** 지금: the 교시 or break with its minutes left, the task now with how far in, what is next, and the day in numbers. */
function NowCard({ blocks, now, date }: { blocks: Block[]; now: number; date: string }) {
  const periods = useQuery({ queryKey: ['sa-periods', date], queryFn: () => get<MP[]>(`/api/managed/day?date=${date}`), refetchInterval: 60_000, staleTime: 30_000 });
  const stats = useQuery({ queryKey: ['sa-stats', date], queryFn: () => get<{ todayMinutes: number; weekMinutes: number; goalMinutes: number }>('/api/study/stats?days=7'), refetchInterval: 60_000, staleTime: 30_000 });
  const book = useQuery({ queryKey: ['sa-active'], queryFn: () => get<Active | null>('/api/materials/active'), refetchInterval: 30_000 });
  const weather = useQuery({ queryKey: ['sa-weather'], queryFn: () => get<{ temp: number; code: number; rain: number; sky?: string; min?: number | null; max?: number | null; pm10?: string | null } | null>('/api/kiosk/weather'), staleTime: 15 * 60_000 });
  const ps = (periods.data ?? []).filter((p) => p.status !== 'error').sort((a, b) => a.s - b.s);
  const inP = ps.find((p) => p.s <= now && now < p.e);
  const nextP = ps.find((p) => p.s > now);
  const prevE = Math.max(-1, ...ps.filter((p) => p.e <= now).map((p) => p.e));
  const brk = !inP && nextP && prevE >= 0 && nextP.s - prevE <= 30 ? { left: nextP.s - now, next: nextP } : null;
  const tasks = blocks.filter((b) => b.kind === 'task');
  const cur = tasks.find((b) => b.start! <= now && now < b.end! && !b.completed);
  const next = blocks.find((b) => b.start! > now && b.kind !== 'lesson');
  const done = tasks.filter((b) => b.completed).length;
  const today = stats.data?.todayMinutes ?? 0, goal = stats.data?.goalMinutes ?? 180, week = stats.data?.weekMinutes ?? 0;
  const head = inP ? { k: `${inP.no ?? inP.n}교시`, v: `${inP.e - now}분 남음`, p: (now - inP.s) / (inP.e - inP.s) }
    : brk ? { k: '쉬는 시간', v: `${brk.left}분 남음`, p: null } : null;
  const clean = (t: string) => t.replace(/\s*\((?:남은\s*\d+분|\d+\/\d+)\)/g, '');
  return (
    <section className="panel sa-now">
      {head && (
        <div className="sa-now__head">
          <b>{head.k}</b><span className="num">{head.v}</span>
          {head.p != null && <i className="sa-now__bar" style={{ ['--p' as string]: Math.max(0, Math.min(1, head.p)) }} />}
        </div>
      )}
      {cur && (
        <div className="sa-now__task">
          <span className="sa-now__label">지금</span>
          <b>{clean(cur.title)}</b>
          <span className="num">{hm(cur.start!)}–{hm(cur.end!)} · {cur.end! - now}분 남음</span>
          <i className="sa-now__bar" style={{ ['--p' as string]: (now - cur.start!) / Math.max(1, cur.end! - cur.start!) }} />
        </div>
      )}
      {next && (
        <div className="sa-now__next"><span className="sa-now__label">다음</span><span className="num">{hm(next.start!)}</span><b>{clean(next.title)}</b><span className="num">{next.start! - now}분 뒤</span></div>
      )}
      <div className="sa-now__tiles">
        <div style={{ ['--p' as string]: Math.min(1, today / goal) }}><span>오늘 공부</span><b className="num">{durW(today)}</b><small className="num">목표 {durW(goal)}</small><i /></div>
        <div style={{ ['--p' as string]: Math.min(1, week / (31 * 60)) }}><span>7일 공부</span><b className="num">{Math.floor(week / 60)}시간</b><small className="num">목표 31시간</small><i /></div>
        <div style={{ ['--p' as string]: tasks.length ? done / tasks.length : 0 }}><span>할 일</span><b className="num">{done}/{tasks.length}</b><small>완료</small><i /></div>
        {weather.data && <div className="is-weather"><span>날씨</span><b className="num">{weather.data.temp}°</b><small className="num">{weather.data.sky || WMO(weather.data.code)}{weather.data.min != null && weather.data.max != null ? ` · ${weather.data.min}°/${weather.data.max}°` : ''}{weather.data.rain >= 50 ? ` · 강수 ${weather.data.rain}%` : ''}{weather.data.pm10 && weather.data.pm10 !== '좋음' ? ` · 미세먼지 ${weather.data.pm10}` : ''}</small></div>}
      </div>
      {book.data?.pages_total ? (
        <div className="sa-now__book" style={{ ['--p' as string]: (book.data.pages_done ?? 0) / book.data.pages_total }}>
          <span>{book.data.title}</span><b className="num">{book.data.pages_done ?? 0}/{book.data.pages_total}{book.data.progress_unit === 'round' ? '회' : '쪽'}</b><i />
        </div>
      ) : null}
    </section>
  );
}
