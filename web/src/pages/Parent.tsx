import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell, BellOff, Check, Clock, DoorOpen, X } from 'lucide-react';
import { disablePush, enablePush, pushOn } from '../lib/push';

type Row = { title: string; start: string | null; end: string | null; minutes: number; status: 'done' | 'missed' | 'late' | 'open'; note?: string };
type Day = { date: string; tasks: Row[]; done: number; missed: number; visits: { in: string; out: string; minutes: number; error: number }[]; studied: number; managed: [string, string][] };
type View = { name: string; today: string; days: Day[]; viewer: string; key: string };

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const dayLabel = (d: string, today: string) => {
  const [y, m, dd] = d.split('-').map(Number);
  const wd = WD[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()];
  return { top: d === today ? '오늘' : wd, num: `${m}/${dd}` };
};
const dur = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);
const STATUS: Record<Row['status'], string> = { done: '완료', missed: '안 함', late: '늦게 완료', open: '예정' };

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error ?? data?.message ?? '불러오지 못했어요.');
  return data as T;
}

/** 학부모 확인: read-only, opened by the link the student made. */
export default function Parent({ token }: { token: string }) {
  const q = useQuery({ queryKey: ['parent', token], queryFn: () => call<View>(`/api/parent-view/${token}`), refetchInterval: 60_000, refetchOnWindowFocus: true, retry: (n, e) => n < 1 && !/찾을 수 없/.test((e as Error).message) });
  const [pick, setPick] = useState<string | null>(null);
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

  const v = q.data;
  const day = useMemo(() => v?.days.find((d) => d.date === (pick ?? v.today)) ?? v?.days[0], [v, pick]);

  async function toggle() {
    if (!v) return;
    setMsg(null);
    if (push) { await disablePush((endpoint) => call(`/api/parent-view/${token}/unsubscribe`, { endpoint })); setPush(false); return; }
    const err = await enablePush(v.key, (sub) => call(`/api/parent-view/${token}/subscribe`, sub)).catch((e: Error) => e.message);
    if (err) setMsg(err); else setPush(true);
  }

  if (q.isLoading) return <div className="pv"><div className="pv-skel" /></div>;
  if (q.isError || !v || !day) return <div className="pv"><div className="pv-empty"><b>열 수 없는 링크예요</b><span>{(q.error as Error)?.message}</span></div></div>;

  const now = dayLabel(day.date, v.today);
  return (
    <div className="pv">
      <header className="pv-head">
        <div>
          <h1>{v.name}</h1>
          <span>{now.top === '오늘' ? '오늘' : `${now.num} (${now.top})`}</span>
        </div>
        <button className={`pv-bell${push ? ' is-on' : ''}`} onClick={() => void toggle()} aria-label={push ? '알림 끄기' : '알림 받기'}>
          {push ? <Bell /> : <BellOff />}<span>{push ? '알림 켜짐' : '알림 받기'}</span>
        </button>
      </header>
      {msg && <p className="pv-msg">{msg}</p>}

      <nav className="pv-days" aria-label="날짜">
        {[...v.days].reverse().map((d) => {
          const l = dayLabel(d.date, v.today);
          return (
            <button key={d.date} className={`pv-day${d.date === day.date ? ' is-on' : ''}`} onClick={() => setPick(d.date)} aria-pressed={d.date === day.date}>
              <small>{l.top}</small><b>{l.num.split('/')[1]}</b>
              <i className={d.missed ? 'is-x' : d.done ? 'is-ok' : ''} />
            </button>
          );
        })}
      </nav>

      <section className="pv-stats">
        <div><b>{day.done}</b><span>완료</span></div>
        <div className={day.missed ? 'is-x' : ''}><b>{day.missed}</b><span>안 함</span></div>
        <div><b>{dur(day.studied)}</b><span>공부</span></div>
      </section>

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

      <section className="pv-card">
        <h2><Clock /> 할 일</h2>
        {day.tasks.length ? (
          <ul className="pv-tasks">
            {day.tasks.map((t, i) => (
              <li key={i} className={`is-${t.status}`}>
                <span className="pv-time">{t.start ? <>{t.start}<small>{t.end}</small></> : <small>시간 없음</small>}</span>
                <span className="pv-title">{t.title}</span>
                <span className="pv-mark" aria-label={STATUS[t.status]}>{t.status === 'done' ? <Check /> : t.status === 'missed' ? <X /> : t.status === 'late' ? <><X /><small>늦게</small></> : <small>예정</small>}</span>
              </li>
            ))}
          </ul>
        ) : <p className="pv-none">할 일 없음</p>}
      </section>

      {day.managed.length > 0 && (
        <section className="pv-card">
          <h2>관리 시간</h2>
          <div className="pv-slots">{day.managed.map(([s, e], i) => <span key={i}>{s}–{e}</span>)}</div>
        </section>
      )}
    </div>
  );
}
