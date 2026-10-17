import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Flame, Play, Plus, Square, Trash2, X } from 'lucide-react';
import { del, get, post } from '../lib/api';
import { useSession } from '../lib/session';
import { durationLabel, shortDate, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import type { StudySession, StudyStats, Task } from '../lib/types';
import { Dialog, Field, Segmented, Skeleton, useAction, useConfirm } from '../components/ui';
import { clock, useTimer, type TimerMode } from '../components/timer';

const SUBJECT_COLORS = ['#2f6feb', '#12a37a', '#d9465f', '#e0912b', '#8a5cf6', '#159eae', '#6a707a', '#c2410c'];
export const subjectColor = (subjects: string[], s: string) => SUBJECT_COLORS[(subjects.indexOf(s) + SUBJECT_COLORS.length) % SUBJECT_COLORS.length] ?? '#6a707a';

export default function Study() {
  const { settings } = useSession();
  const { running, elapsed, start, stop } = useTimer();
  const [subject, setSubject] = useState(settings.subjects[0] ?? '');
  const [mode, setMode] = useState<TimerMode>('stopwatch');
  const [focusMin, setFocusMin] = useState(25);
  const [taskId, setTaskId] = useState('');
  const [manual, setManual] = useState(false);
  const run = useAction();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const today = todayKST();
  const stats = useQuery({ queryKey: ['study', 'stats'], queryFn: () => get<StudyStats>('/api/study/stats?days=14'), refetchInterval: running ? 60_000 : false });
  const sessions = useQuery({ queryKey: ['study', 'sessions', today], queryFn: () => get<StudySession[]>(`/api/study/sessions?from=${today}&to=${today}`) });
  const tasks = useQuery({ queryKey: ['tasks', today, today], queryFn: () => get<Task[]>(`/api/tasks?from=${today}&to=${today}&open=1`) });

  const s = stats.data;
  const liveExtra = running && running.phase === 'focus' ? Math.floor(elapsed / 60) : 0;
  const todayTotal = (s?.todayMinutes ?? 0) + liveExtra;
  const goal = s?.goalMinutes ?? settings.dailyStudyGoal;
  const pct = Math.min(1, todayTotal / Math.max(1, goal));
  const pomo = running?.mode === 'pomodoro';
  const phaseTotal = running ? (running.phase === 'focus' ? running.focusMinutes : running.breakMinutes) * 60 : 0;
  const shown = running ? (pomo ? phaseTotal - elapsed : elapsed) : 0;
  const ring = 2 * Math.PI * 92;
  const ringPct = running && pomo ? Math.min(1, elapsed / phaseTotal) : pct;
  const maxDay = Math.max(goal, ...(s?.days.map((d) => d.minutes) ?? [0]));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>공부 타이머</h1>
          <p>과목을 고르고 시작하면 기록이 쌓여요. 다른 화면으로 가도 계속 재요.</p>
        </div>
        <div className="row">
          {s && s.streak > 0 && <span className="badge badge-warn"><Flame size={13} /> {s.streak}일 연속</span>}
          <button className="btn" onClick={() => setManual(true)}><Plus /> 직접 기록</button>
        </div>
      </div>

      <div className="layout-2">
        <section className="panel panel-pad timer-panel">
          <div className="timer-face">
            <svg viewBox="0 0 200 200" className="timer-ring" aria-hidden="true">
              <circle cx="100" cy="100" r="92" className="ring-track" />
              <circle cx="100" cy="100" r="92" className="ring-fill" style={{ strokeDasharray: ring, strokeDashoffset: ring * (1 - ringPct), stroke: running?.phase === 'break' ? 'var(--g2)' : running ? subjectColor(settings.subjects, running.subject) : 'var(--ink)' }} />
            </svg>
            <div className="timer-center">
              <span className="small muted">{running ? (running.phase === 'break' ? '쉬는 시간' : running.taskTitle || running.subject || '공부 중') : '오늘 공부'}</span>
              <b className="num timer-digits">{running ? clock(shown) : durationLabel(todayTotal).replace(' ', '')}</b>
              <span className="tiny muted">{running ? (pomo ? `${running.rounds + (running.phase === 'focus' ? 1 : 0)}번째 ${running.phase === 'focus' ? '집중' : '휴식'}` : `오늘 ${durationLabel(todayTotal)}`) : `목표 ${durationLabel(goal)} · ${Math.round(pct * 100)}%`}</span>
            </div>
          </div>

          {running ? (
            <div className="stack" style={{ justifyItems: 'center' }}>
              <button className="btn btn-lg btn-primary" onClick={() => stop(true)}><Square /> 멈추고 기록</button>
              <button className="btn btn-ghost btn-sm" onClick={async () => { if (await confirm({ title: '기록하지 않고 멈출까요?', confirm: '기록 안 함', danger: true })) stop(false); }}><X /> 기록하지 않고 취소</button>
            </div>
          ) : (
            <div className="stack">
              <div className="subject-chips" role="group" aria-label="과목">
                {settings.subjects.map((x) => (
                  <button key={x} aria-pressed={subject === x} onClick={() => setSubject(x)} style={{ '--sc': subjectColor(settings.subjects, x) } as React.CSSProperties}>
                    <i className="dot" style={{ background: subjectColor(settings.subjects, x) }} />{x}
                  </button>
                ))}
              </div>
              <div className="between" style={{ flexWrap: 'wrap' }}>
                <Segmented<TimerMode> label="방식" value={mode} onChange={setMode} options={[{ value: 'stopwatch', label: '스톱워치' }, { value: 'pomodoro', label: '뽀모도로' }]} />
                {mode === 'pomodoro' && (
                  <select className="select input-sm" style={{ width: 150 }} value={focusMin} onChange={(e) => setFocusMin(Number(e.target.value))} aria-label="집중 시간">
                    {[25, 30, 45, 50].map((m) => <option key={m} value={m}>집중 {m}분 · 휴식 {m >= 45 ? 10 : 5}분</option>)}
                  </select>
                )}
              </div>
              <select className="select" value={taskId} onChange={(e) => setTaskId(e.target.value)} aria-label="연결할 할 일">
                <option value="">할 일 연결 안 함</option>
                {tasks.data?.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
              <button className="btn btn-lg btn-primary btn-block" onClick={() => {
                const task = tasks.data?.find((t) => t.id === taskId);
                start({ subject, mode, taskId: taskId || null, taskTitle: task?.title ?? null, focusMinutes: focusMin, breakMinutes: focusMin >= 45 ? 10 : 5 });
              }}><Play /> {subject || '공부'} 시작</button>
            </div>
          )}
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
                      <div className="meta num">{new Date(x.started_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' })}–{new Date(x.ended_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' })} {x.mode === 'pomodoro' ? '· 뽀모도로' : x.mode === 'manual' ? '· 직접 기록' : ''}</div>
                    </div>
                    <button className="icon-btn sm" aria-label="기록 삭제" onClick={async () => { if (await run(() => del(`/api/study/sessions/${x.id}`), '삭제했어요.')) qc.invalidateQueries({ queryKey: ['study'] }); }}><Trash2 /></button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
      {manual && <ManualSession onClose={() => setManual(false)} />}
    </div>
  );
}

function ManualSession({ onClose }: { onClose: () => void }) {
  const { settings } = useSession();
  const run = useAction();
  const qc = useQueryClient();
  const [f, setF] = useState({ subject: settings.subjects[0] ?? '', date: todayKST(), start: '19:00', end: '20:00' });
  async function save(e: FormEvent) {
    e.preventDefault();
    const started_at = new Date(`${f.date}T${f.start}:00+09:00`).toISOString();
    const ended_at = new Date(`${f.date}T${f.end}:00+09:00`).toISOString();
    if (await run(() => post('/api/study/sessions', { subject: f.subject, started_at, ended_at, mode: 'manual' }), '기록했어요.')) {
      qc.invalidateQueries({ queryKey: ['study'] });
      onClose();
    }
  }
  return (
    <Dialog title="공부 시간 직접 기록" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="manual-form">기록</button></>}>
      <form id="manual-form" className="stack" onSubmit={save}>
        <Field label="과목">
          <select className="select" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })}>{settings.subjects.map((x) => <option key={x}>{x}</option>)}</select>
        </Field>
        <div className="grid-3">
          <Field label="날짜"><input className="input" type="date" value={f.date} max={todayKST()} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="시작"><input className="input" type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="끝"><input className="input" type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
        </div>
      </form>
    </Dialog>
  );
}
