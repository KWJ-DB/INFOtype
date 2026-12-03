import { keep, kept } from '../lib/keep';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, MessageCircle, ScanLine, Sun, X } from 'lucide-react';
import { get, post, setKioskToken } from '../lib/api';
import { useAskPermissions } from '../lib/askPermissions';
import { nowMinutesKST, todayKST } from '../lib/format';
import { useSession } from '../lib/session';
import { useAppIdentity } from '../lib/appIdentity';
import { AppStatus } from '../components/AppStatus';
import { ReasonPrompt } from '../components/ReasonPrompt';
import { TodayManaged } from './Today';
import type { Block, Day } from '../lib/types';

const ScanStudy = lazy(() => import('./ScanStudy'));
const ChatPage = lazy(() => import('./ChatPage'));

type Tab = 'today' | 'scan' | 'chat';
const SHOWN = new Set<Block['kind']>(['task', 'lesson', 'recurring', 'change', 'session']);
const hm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** 학생: a light app of its own — today (what, when, the 관리 교시), the book scanner, and the chat. */
export default function StudentApp({ token }: { token?: string }) {
  useAppIdentity('CheckIn 학생', '/icon-student-180.png', token ? `/api/auth/student-link/${token}/manifest.webmanifest` : '/manifest-student.webmanifest');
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
  const sitting = useQuery({ queryKey: ['student-open-sitting'], queryFn: () => get<{ sitting: { subject: string; title: string; started_at: string; until: string | null; paused_at?: string | null; paused_seconds?: number } | null }>('/api/kiosk/sitting'), refetchInterval: 5_000, staleTime: 2_000 });
  const materialSitting = useQuery({ queryKey: ['student-active-material'], queryFn: () => get<{ started_at: string; title: string; subject: string; paused_at?: string | null; paused_seconds?: number } | null>('/api/materials/active'), refetchInterval: 5_000, staleTime: 2_000 });
  const date = todayKST();
  const day = useQuery({ queryKey: ['week', date, 1, false], queryFn: () => get<{ days: Day[]; unassignedTasks?: { id: string; title: string; duration_minutes: number }[] }>(`/api/schedule/week?from=${date}&days=1&external=0`).then((v) => keep(`sa-day.${date}`, v)), placeholderData: () => kept<{ days: Day[]; unassignedTasks?: { id: string; title: string; duration_minutes: number }[] }>(`sa-day.${date}`), refetchInterval: 15_000, staleTime: 5_000 });
  const now = nowMinutesKST();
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
      <SeatNow />
      <StudentActiveStudy sitting={materialSitting.data ?? sitting.data?.sitting ?? null} />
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
            return (
              <li key={`${b.kind}-${b.id}`} className={`sa-item is-${b.kind}${live ? ' is-now' : ''}${past ? ' is-past' : ''}${b.completed ? ' is-done' : ''}`}>
                <span className="sa-time num">{hm(b.start!)}<small>{hm(b.end!)}</small></span>
                <span className="sa-title">{b.kind === 'lesson' && b.period ? `${b.period}교시 ` : ''}{b.title}</span>
                {b.kind === 'task' && (
                  <span className={`sa-check${b.completed ? ' is-on' : past ? ' is-miss' : ''}`} role="img" aria-label={b.completed ? '완료' : past ? '못 함' : undefined}>{!b.completed && past ? <X size={18} strokeWidth={3} /> : b.completed ? <Check size={18} strokeWidth={3} /> : null}</span>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function StudentActiveStudy({ sitting }: { sitting: { subject: string; title: string; started_at: string; until?: string | null; paused_at?: string | null; paused_seconds?: number } | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(id); }, []);
  if (!sitting) return null;
  const pausedNow = sitting.paused_at ? Math.max(0, now - new Date(sitting.paused_at).getTime()) : 0;
  const minutes = Math.max(0, Math.floor((now - new Date(sitting.started_at).getTime() - Number(sitting.paused_seconds || 0) * 1000 - pausedNow) / 60_000));
  return <section className="panel sa-active"><b>지금 공부 중</b><strong>{sitting.title || sitting.subject || "학습"}</strong><span className="num">{Math.floor(minutes / 60)}시간 {minutes % 60}분</span><small>{sitting.paused_at ? '일시정지 중' : '진행 중'}</small></section>;
}

type SeatRow = { kind: 'seated' | 'away' | 'academy' | 'left' | 'outing'; at: string; reason: string; detail: string };
const SEAT_WORD: Record<SeatRow['kind'], string> = { seated: '착석 중', away: '자리 비움', left: '퇴실', outing: '외출', academy: '학원' };

/** 자리: the same log the parents see, now and through the day. */
function SeatNow() {
  // asked again as soon as it answers: the server holds the question until the kiosk records something (long poll)
  const seatVer = useRef(0);
  const log = useQuery({ queryKey: ['seat-log-live'], queryFn: () => get<{ ver: number; log: SeatRow[]; current?: SeatRow | null }>(`/api/kiosk/seat-log?v=1&since=${seatVer.current}`).then((r) => { seatVer.current = r.ver; keep('sa-seat', r.log); return r; }), placeholderData: () => { const cached = kept<SeatRow[]>('sa-seat'); return cached ? { ver: 0, log: cached, current: null } : undefined; }, refetchInterval: (q) => (q.state.status === 'error' ? 3000 : q.state.fetchStatus === 'fetching' ? false : 50), staleTime: 0 });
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
