import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import type { Task } from '../lib/types';
import { addDays, durationLabel, todayKST } from '../lib/format';
import { activeMs, clock, getStudyTimer, pauseStudyTimer, setStudyTimer, useStudyTimer } from '../lib/studyTimer';
import { useSession } from '../lib/session';
import { Dialog, useAction } from './ui';
import { FocusMode } from './FocusMode';
import { confirmMe } from '../lib/confirmMe';
import { publishAnimation } from '../lib/animations';
import { WatchPanel } from './WatchPanel';
import { useStudyWatch, watchOff } from '../lib/studyWatch';

/** The running stopwatch, pinned over every page until it is stopped. */
export function StudyTimerBar() {
  const t = useStudyTimer();
  const run = useAction();
  const qc = useQueryClient();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!t) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [t]);
  // Starting from 공부 기록 goes straight to the black focus screen (the camera keeps watch there too).
  const [full, setFull] = useState(false);
  useEffect(() => { if (t && Date.now() - t.start < 5000) setFull(true); if (!t) setFull(false); }, [t?.start]); // eslint-disable-line react-hooks/exhaustive-deps
  // the clock runs only while focused: the camera pauses it and starts it again
  // the stopwatch is watched by the camera on every device, the phone too (propped up, its front camera sees the face)
  const watch = useStudyWatch(Boolean(t) && !watchOff(), { onPause: pauseStudyTimer, isPaused: () => Boolean(getStudyTimer()?.pausedAt) });
  if (!t) return null;
  const ms = activeMs(t, now);
  useEffect(() => { void post('/api/study/live/pause', { paused: Boolean(t?.pausedAt) }).catch(() => undefined); }, [t?.pausedAt]);
  const stop = async () => {
    const end = Date.now();
    const spent = activeMs(getStudyTimer() ?? t, end);
    if (spent < 60_000) { setStudyTimer(null); void post('/api/study/live/end', {}).catch(() => undefined); run(async () => true, '1분이 안 돼서 기록하지 않았어요.'); return; }
    const me = await confirmMe();
    if (!me.ok) { void run(async () => { throw new Error(me.reason); }); return; }
    // only the time actually studied is recorded (pauses are left out)
    const ok = await run(() => post('/api/study/sessions', { subject: t.subject, task_id: t.taskId, started_at: new Date(end - spent).toISOString(), ended_at: new Date(end).toISOString(), mode: 'stopwatch', focus: watch.report() ?? undefined }), `${durationLabel(Math.round(spent / 60000))} 기록했어요.`);
    if (ok) {
      setStudyTimer(null);
      void post('/api/study/live/end', {}).catch(() => undefined);
      // handed in as a scan would: the to-do is done and every device shows it
      if (t.taskId) await patch(`/api/tasks/${t.taskId}`, { completed: true }).catch(() => undefined);
      publishAnimation(t.title || t.subject || '공부', t.taskId ? 'done' : 'submit');
      for (const k of ['study', 'dashboard', 'planner', 'tasks']) void qc.invalidateQueries({ queryKey: [k] });
    }
  };
  return (
    <div className={`sitting-bar${t.pausedAt ? ' is-paused' : ''}`} role="timer" aria-label="공부 타이머">
      <span className="sitting-dot" />
      <span className="sitting-title">{t.title || t.subject || '공부'}</span>
      <b className="sitting-clock">{clock(ms)}</b>
      <button className="btn btn-sm" onClick={() => setFull(true)}>집중</button>
      <button className="btn btn-sm btn-primary" onClick={stop}>끝내기</button>
      {full && (
        <FocusMode title={t.title || t.subject || '공부'} startedAt={new Date(t.start).toISOString()} onClose={() => setFull(false)}
          pausedAt={t.pausedAt ? new Date(t.pausedAt).toISOString() : null} pausedSeconds={Math.round((t.pausedMs ?? 0) / 1000)} onPause={() => pauseStudyTimer(!t.pausedAt)}
          onFinish={() => { setFull(false); void stop(); }}
          below={watch.state !== 'off' ? <WatchPanel state={watch.state} stats={watch.stats} live={watch.live} onRetry={watch.retry} /> : null} />
      )}
    </div>
  );
}

/** Start the stopwatch for a subject (or for one task). */
export function startStudy(subject: string, title = '', taskId: string | null = null, materialId: string | null = null, vocabBookId: string | null = null) {
  // a 단어장's homework is its round: open the book and start today's words
  if (vocabBookId) {
    window.history.pushState({}, '', `/vocab/${vocabBookId}?go=1`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    return;
  }
  // a to-do tied to a book or print starts just as a scan does: the sitting, its finish (pages, 단원, answer key) and the animations
  if (materialId) {
    void post<{ material?: { title?: string } }>(`/api/materials/${materialId}/start`, {}).then((r) => {
      publishAnimation(r?.material?.title || title || subject || '공부', 'start');
    }).catch(() => setStudyTimer({ start: Date.now(), subject, title: title || subject, taskId }));
    return;
  }
  setStudyTimer({ start: Date.now(), subject, title: title || subject, taskId });
  void post('/api/study/live/start', { subject, title: title || subject, task_id: taskId }).catch(() => undefined);
}

export function StartStudyDialog({ onClose }: { onClose: () => void }) {
  const { settings } = useSession();
  const [subject, setSubject] = useState('');
  const go = (s: string) => { startStudy(s.trim()); onClose(); };
  // Today's to-dos (and ones left over from the last few days) can be picked to study for.
  const today = todayKST();
  const tasks = useQuery({ queryKey: ['tasks', 'study-pick', today], queryFn: () => get<Task[]>(`/api/tasks?from=${addDays(today, -7)}&to=${today}&open=1`) });
  const open = (tasks.data ?? []).filter((t) => !t.completed && !/ 숙제 없음$/.test(t.title)).sort((a, b) => (a.due_date === b.due_date ? 0 : a.due_date > b.due_date ? -1 : 1)).slice(0, 30);
  const subjectOf = (t: Task) => settings.subjects.find((s) => s === t.category) ?? settings.subjects.find((s) => t.title.includes(s)) ?? t.category ?? '';
  const pick = (t: Task) => { startStudy(subjectOf(t), t.title, t.id, t.material_id ?? null, t.vocab_book_id ?? null); onClose(); };
  return (
    <Dialog title="공부 시작" onClose={onClose}>
      <div className="stack">
        {open.length > 0 && (
          <div className="study-pick">
            <div className="list">
              {open.map((t) => (
                <button key={t.id} type="button" className="list-row" onClick={() => pick(t)}>
                  <Play size={16} />
                  <div className="grow">
                    <div className="title">{t.title}</div>
                    <div className="meta">{[subjectOf(t), t.due_date !== today ? `${Number(t.due_date.slice(5, 7))}/${Number(t.due_date.slice(8, 10))}` : ''].filter(Boolean).join(' · ')}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
        {!open.length && !tasks.isLoading && <p className="muted small">오늘 할 일이 없어요.</p>}
        <form className="adjust-time" onSubmit={(e) => { e.preventDefault(); if (subject.trim()) go(subject); }}>
          <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="다른 공부" maxLength={40} aria-label="다른 공부" />
          <button className="btn btn-primary" disabled={!subject.trim()}><Play /> 시작</button>
        </form>
      </div>
    </Dialog>
  );
}
