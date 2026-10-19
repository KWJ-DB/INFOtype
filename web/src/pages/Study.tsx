import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Flame, Trash2 } from 'lucide-react';
import { del, get } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, diffDays, durationLabel, longDate, mondayOf, shortDate, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import type { StudySession, StudyStats } from '../lib/types';
import { Skeleton, useAction } from '../components/ui';
import { subjectColor } from '../lib/colors';


export default function Study() {
  const { settings } = useSession();
  const run = useAction();
  const qc = useQueryClient();
  const today = todayKST();
  const stats = useQuery({ queryKey: ['study', 'stats'], queryFn: () => get<StudyStats>('/api/study/stats?days=14') });
  const [month, setMonth] = useState(today.slice(0, 7));
  const [picked, setPicked] = useState(today);
  const first = `${month}-01`;
  const gridStart = mondayOf(first);
  const nextMonth = (() => { const d = new Date(`${first}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); })();
  const gridEnd = addDays(nextMonth, -1);
  const cells = Math.ceil((diffDays(gridStart, gridEnd) + 1) / 7) * 7;
  const sessions = useQuery({ queryKey: ['study', 'sessions', gridStart, cells], queryFn: () => get<StudySession[]>(`/api/study/sessions?from=${gridStart}&to=${addDays(gridStart, cells - 1)}`) });
  const byDay = new Map<string, StudySession[]>();
  for (const x of sessions.data ?? []) byDay.set(x.date, [...(byDay.get(x.date) ?? []), x]);
  const total = (d: string) => (byDay.get(d) ?? []).reduce((a, x) => a + x.minutes, 0);
  const monthTotal = Array.from({ length: cells }, (_, i) => addDays(gridStart, i)).filter((d) => d.startsWith(month)).reduce((a, d) => a + total(d), 0);
  const studiedDays = Array.from({ length: cells }, (_, i) => addDays(gridStart, i)).filter((d) => d.startsWith(month) && total(d) > 0).length;
  const shift = (n: number) => { const d = new Date(`${first}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); setMonth(d.toISOString().slice(0, 7)); };
  const dayList = (byDay.get(picked) ?? []).slice().sort((a, b) => a.started_at.localeCompare(b.started_at));

  const s = stats.data;
  const todayTotal = s?.todayMinutes ?? 0;
  const goal = s?.goalMinutes ?? settings.dailyStudyGoal;
  const pct = Math.min(1, todayTotal / Math.max(1, goal));
  const maxDay = Math.max(goal, ...(s?.days.map((d) => d.minutes) ?? [0]));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>공부 기록</h1>
          <p>공부는 그린램프에서 하고, 시간은 그린램프에서 가져와 여기 쌓여요.</p>
        </div>
        <div className="row">
          {s && s.streak > 0 && <span className="badge badge-warn"><Flame size={13} /> {s.streak}일 연속</span>}
        </div>
      </div>

      <div className="layout-2">
        <section className="panel panel-pad stack">
          <div className="between"><h2>오늘 공부</h2><span className="small muted">목표 {durationLabel(goal)} · {Math.round(pct * 100)}%</span></div>
          <b className="num" style={{ fontSize: 40, lineHeight: 1.1 }}>{durationLabel(todayTotal) || '0분'}</b>
          <div className="progress"><i style={{ width: `${pct * 100}%`, background: pct >= 1 ? 'var(--ok)' : undefined }} /></div>
          <p className="small muted">그린램프 공부 시간은 30분마다 자동으로 가져와요.</p>
        </section>

        <div className="stack-lg">
          <section className="panel">
            <div className="panel-head">
              <div className="row">
                <button className="icon-btn sm" onClick={() => shift(-1)} aria-label="이전 달"><ChevronLeft /></button>
                <h2 className="num">{month.slice(0, 4)}년 {Number(month.slice(5))}월</h2>
                <button className="icon-btn sm" onClick={() => shift(1)} aria-label="다음 달"><ChevronRight /></button>
              </div>
              <span className="small muted">{durationLabel(monthTotal) || '0분'} · {studiedDays}일 공부</span>
            </div>
            <div className="panel-body">
              <div className="study-cal">
                {[1, 2, 3, 4, 5, 6, 0].map((w) => <span key={w} className="study-cal-head">{WEEKDAYS[w]}</span>)}
                {Array.from({ length: cells }, (_, i) => addDays(gridStart, i)).map((d) => {
                  const m = total(d);
                  // Darkness follows the minutes studied against the daily goal, continuously.
                  const p = m === 0 ? 0 : Math.round(12 + 88 * Math.min(1, m / Math.max(1, goal)));
                  return (
                    <button key={d} style={{ '--p': `${p}%` } as React.CSSProperties} data-dark={p > 52 ? '1' : undefined} className={`study-day ${d.startsWith(month) ? '' : 'is-out'} ${d === today ? 'is-today' : ''} ${d === picked ? 'is-picked' : ''}`} onClick={() => setPicked(d)} aria-label={`${d} ${durationLabel(m) || '기록 없음'}`}>
                      <b className="num">{Number(d.slice(8))}</b>
                      <small className="num">{m > 0 ? durationLabel(m).replace(' ', '') : ''}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>최근 2주</h2><span className="small muted">이번 주 {durationLabel(s?.weekMinutes ?? 0)}</span></div>
            <div className="panel-body">
              {!s ? <Skeleton h={160} /> : (
                <div className="bars" role="img" aria-label="최근 2주 일별 공부 시간">
                  <div className="bar-goal" style={{ bottom: `calc(20px + (100% - 36px) * ${goal / maxDay})` }}><span>목표</span></div>
                  {s.days.map((d) => (
                    <div key={d.date} className={`bar ${d.date === today ? 'is-today' : ''}`} title={`${shortDate(d.date)} ${durationLabel(d.minutes)}`}>
                      <i style={{ height: `${(d.minutes / maxDay) * 100}%`, background: d.minutes >= goal ? 'var(--ok)' : undefined }} />
                      <span>{WEEKDAYS[weekdayOf(d.date)]}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>이번 주 과목별</h2></div>
            <div className="panel-body stack-sm">
              {!s?.weekSubjects.length ? <p className="muted small">아직 기록이 없어요.</p> : s.weekSubjects.map((x) => (
                <div key={x.subject} className="stack-sm" style={{ gap: 4 }}>
                  <div className="between small"><span className="row"><i className="dot" style={{ background: subjectColor(settings.subjects, x.subject) }} />{x.subject}</span><span className="num muted">{durationLabel(x.minutes)}</span></div>
                  <div className="progress"><i style={{ width: `${(x.minutes / s.weekSubjects[0].minutes) * 100}%`, background: subjectColor(settings.subjects, x.subject) }} /></div>
                </div>
              ))}
            </div>
          </section>
          <section className="panel panel-flush">
            <div className="panel-head"><h2>{picked === today ? '오늘' : longDate(picked)} 기록</h2><span className="small muted num">{durationLabel(total(picked)) || '0분'}</span></div>
            {!dayList.length ? <p className="muted small" style={{ padding: '0 16px 16px' }}>이 날은 기록이 없어요.</p> : (
              <div className="list">
                {dayList.map((x) => (
                  <div key={x.id} className="list-row">
                    <i className="dot" style={{ background: subjectColor(settings.subjects, x.subject) }} />
                    <div className="grow">
                      <div className="title">{x.subject || '기타'} · {durationLabel(x.minutes)}</div>
                      <div className="meta num">{new Date(x.started_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' })}–{new Date(x.ended_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' })} </div>
                    </div>
                    <button className="icon-btn sm" aria-label="기록 삭제" onClick={async () => { if (await run(() => del(`/api/study/sessions/${x.id}`), '삭제했어요.')) qc.invalidateQueries({ queryKey: ['study'] }); }}><Trash2 /></button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
