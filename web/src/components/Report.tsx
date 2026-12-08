import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { get } from '../lib/api';
import { PeriodList, type PeriodRow } from './PeriodList';

type Task = { title: string; start: string | null; end: string | null; minutes: number; status: 'done' | 'missed' | 'open'; note: string; studied?: number };
type Day = { date: string; tasks: Task[]; done: number; missed: number; visits: { in: string; out: string; minutes: number }[]; studied: number; cafe: number; managed: PeriodRow[] };
type Report = { today: string; goal: number; days: Day[]; summary: { days: number; attend: number; minutes: number; cafe: number; goalDays: number; tasks: number; done: number; duty: number; sat: number; missed: number; noReason: number } };

const word = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const label = (d: string) => { const x = new Date(`${d}T12:00:00Z`); return `${x.getUTCMonth() + 1}/${x.getUTCDate()} ${WD[x.getUTCDay()]}`; };

/** 통합 리포트: the last days at once (출석, 공부, 할 일, 의무 교시), and any day opened in full. */
export function Report() {
  const [days, setDays] = useState<7 | 14 | 30>(7);
  const [pick, setPick] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['report', days], queryFn: () => get<Report>(`/api/report?days=${days}`), staleTime: 60_000 });
  const r = q.data;
  const s = r?.summary;
  const list = r ? [...r.days].reverse() : [];
  const day = list.find((d) => d.date === (pick ?? r?.today)) ?? list[0];
  const top = Math.max(r?.goal ?? 0, ...list.map((d) => d.studied), 1);
  return (
    <section className="rp" aria-label="통합 리포트">
      <div className="rp-range" role="tablist">
        {([7, 14, 30] as const).map((n) => (
          <button key={n} role="tab" aria-selected={days === n} className={days === n ? 'is-on' : ''} onClick={() => { setDays(n); setPick(null); }}>{n === 7 ? '1주' : n === 14 ? '2주' : '30일'}</button>
        ))}
      </div>
      {q.isLoading && <p className="rp-wait">불러오는 중</p>}
      {q.isError && <p className="rp-wait">리포트를 불러오지 못했어요. 잠시 뒤에 다시 열어 주세요.</p>}
      {s && r && (
        <>
          <div className="rp-sum">
            <div><b className="num">{word(s.minutes)}</b><span>공부 · 하루 {word(Math.round(s.minutes / Math.max(1, s.days)))}</span></div>
            <div><b className="num">{s.attend}/{s.days}일</b><span>출석</span></div>
            <div><b className="num">{s.goalDays}일</b><span>목표 {word(r.goal)} 달성</span></div>
            <div><b className="num">{s.done}/{s.tasks}</b><span>할 일</span></div>
            {s.duty > 0 && <div><b className="num">{s.sat}/{s.duty}</b><span>의무 교시 착석</span></div>}
            {s.duty > 0 && <div className={s.missed ? 'is-bad' : ''}><b className="num">{s.missed}</b><span>부재{s.noReason ? ` · 사유 없음 ${s.noReason}` : ''}</span></div>}
          </div>
          <ol className="rp-bars" aria-label="날마다 공부">
            {list.slice().reverse().map((d) => (
              <li key={d.date}>
                <button className={`${d.date === day?.date ? 'is-on' : ''}${d.studied >= r.goal ? ' is-goal' : ''}`} onClick={() => setPick(d.date)} aria-label={`${label(d.date)} ${word(d.studied)}`}>
                  <i style={{ height: `${Math.max(3, Math.round((d.studied / top) * 100))}%` }} />
                  <span>{label(d.date).split(' ')[1]}</span>
                </button>
              </li>
            ))}
          </ol>
          {day && (
            <div className="rp-day">
              <h2>{label(day.date)}{day.date === r.today ? ' · 오늘' : ''}</h2>
              <div className="rp-day__nums">
                <span>공부 <b className="num">{word(day.studied)}</b></span>
                <span>독서실 <b className="num">{word(day.cafe)}</b></span>
                <span>할 일 <b className="num">{day.done}/{day.tasks.length}</b></span>
              </div>
              {day.visits.length > 0 && (
                <ul className="rp-visits" aria-label="독서실 입실·퇴실">
                  {day.visits.map((v, i) => <li key={i}><b className="num">{v.in}–{v.out}</b><span>{word(v.minutes)}</span></li>)}
                </ul>
              )}
              {day.managed?.some((p) => !p.error) && <PeriodList list={day.managed} showReason />}
              {day.tasks.length > 0 && (
                <ul className="rp-tasks" aria-label="할 일">
                  {day.tasks.map((t, i) => (
                    <li key={i} className={`is-${t.status}`}>
                      {t.status === 'done' ? <Check size={16} strokeWidth={3} /> : t.status === 'missed' ? <X size={16} strokeWidth={3} /> : <i />}
                      <span>{t.start ? <b className="num">{String(t.start).slice(0, 5)}</b> : null}{t.title}{t.note ? <em> · {t.note}</em> : null}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export default function ReportPage() {
  return (
    <div className="page report-page">
      <div className="page-head"><div><h1>리포트</h1></div></div>
      <Report />
    </div>
  );
}
