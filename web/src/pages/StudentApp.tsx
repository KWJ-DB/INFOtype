import { lazy, Suspense, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MessageCircle, ScanLine, Sun, X } from 'lucide-react';
import { get, patch, post, setKioskToken } from '../lib/api';
import { useAskPermissions } from '../lib/askPermissions';
import { nowMinutesKST, todayKST } from '../lib/format';
import { useSession } from '../lib/session';
import { useAppIdentity } from '../lib/appIdentity';
import { AppStatus } from '../components/AppStatus';
import { useAction } from '../components/ui';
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
  useAskPermissions(() => get<{ key: string }>('/api/push/key').then((r) => r.key), (sub) => post('/api/push/subscribe', sub), true);
  const [tab, setTab] = useState<Tab>('today');
  return (
    <div className="sa">
      <AppStatus />
      <main className="sa-main">
        {tab === 'today' && <TodayList />}
        <Suspense fallback={<div className="sa-wait"><span className="chat-spin" /></div>}>
          {tab === 'scan' && <ScanStudy />}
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
  const qc = useQueryClient();
  const run = useAction();
  const date = todayKST();
  const day = useQuery({ queryKey: ['week', date, 1, false], queryFn: () => get<{ days: Day[] }>(`/api/schedule/week?from=${date}&days=1&external=0`), refetchInterval: 60_000 });
  const now = nowMinutesKST();
  const blocks = (day.data?.days?.[0]?.blocks ?? [])
    .filter((b) => SHOWN.has(b.kind) && !b.cancelled && b.category !== '휴강' && b.start != null && b.end != null)
    .sort((a, b) => a.start! - b.start!);
  async function done(b: Block) {
    if (await run(() => patch(`/api/tasks/${b.id}`, { completed: !b.completed }), b.completed ? '되돌렸어요.' : '완료했어요.')) {
      void qc.invalidateQueries({ queryKey: ['week'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
    }
  }
  const d = new Date(`${date}T12:00:00Z`);
  return (
    <div className="sa-today">
      <header className="sa-head">
        <h1>{me?.name || '오늘'}</h1>
        <span>{d.getUTCMonth() + 1}월 {d.getUTCDate()}일 {'일월화수목금토'[d.getUTCDay()]}요일</span>
      </header>
      <TodayManaged today={date} />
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
                  <button className={`sa-check${b.completed ? ' is-on' : past ? ' is-miss' : ''}`} onClick={() => void done(b)} aria-label={b.completed ? '완료 취소' : past ? '못 함, 완료로 바꾸기' : '완료'}>{!b.completed && past ? <X size={18} strokeWidth={3} /> : <Check size={18} strokeWidth={3} />}</button>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
