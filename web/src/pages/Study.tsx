import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Flame, Trash2 } from 'lucide-react';
import { del, get } from '../lib/api';
import { useSession } from '../lib/session';
import { durationLabel, shortDate, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import type { StudySession, StudyStats } from '../lib/types';
import { Skeleton, useAction } from '../components/ui';
import { subjectColor } from '../lib/colors';


export default function Study() {
  const { settings } = useSession();
  const run = useAction();
  const qc = useQueryClient();
  const today = todayKST();
  const stats = useQuery({ queryKey: ['study', 'stats'], queryFn: () => get<StudyStats>('/api/study/stats?days=14') });
  const sessions = useQuery({ queryKey: ['study', 'sessions', today], queryFn: () => get<StudySession[]>(`/api/study/sessions?from=${today}&to=${today}`) });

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
          <p className="small muted">그린램프 공부 시간은 저녁 8시와 새벽 1시 반에 자동으로 가져와요.</p>
        </section>

        <div className="stack-lg">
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
            <div className="panel-head"><h2>오늘 기록</h2></div>
            {!sessions.data?.length ? <p className="muted small" style={{ padding: '0 16px 16px' }}>오늘은 아직 기록이 없어요.</p> : (
              <div className="list">
                {sessions.data.map((x) => (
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
