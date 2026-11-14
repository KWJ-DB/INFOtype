import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Play, Square, X } from 'lucide-react';
import { post } from '../lib/api';
import { durationLabel } from '../lib/format';
import { clock, setStudyTimer, useStudyTimer } from '../lib/studyTimer';
import { useSession } from '../lib/session';
import { Dialog, useAction } from './ui';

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
  if (!t) return null;
  const ms = now - t.start;
  const stop = async () => {
    const end = Date.now();
    if (end - t.start < 60_000) { setStudyTimer(null); run(async () => true, '1분이 안 돼서 기록하지 않았어요.'); return; }
    const ok = await run(() => post('/api/study/sessions', { subject: t.subject, task_id: t.taskId, started_at: new Date(t.start).toISOString(), ended_at: new Date(end).toISOString(), mode: 'stopwatch' }), `${durationLabel(Math.round((end - t.start) / 60000))} 기록했어요.`);
    if (ok) {
      setStudyTimer(null);
      for (const k of ['study', 'dashboard', 'planner']) void qc.invalidateQueries({ queryKey: [k] });
    }
  };
  return (
    <div className="study-bar" role="timer" aria-label="공부 타이머">
      <i className="study-bar__dot" aria-hidden />
      <span className="study-bar__name">{t.title || t.subject || '공부'}</span>
      <b className="study-bar__time">{clock(ms)}</b>
      <button className="study-bar__stop" onClick={stop} aria-label="그만하고 기록"><Square /></button>
      <button className="study-bar__drop" onClick={() => setStudyTimer(null)} aria-label="기록하지 않고 끄기"><X /></button>
    </div>
  );
}

/** Start the stopwatch for a subject (or for one task). */
export function startStudy(subject: string, title = '', taskId: string | null = null) {
  setStudyTimer({ start: Date.now(), subject, title: title || subject, taskId });
}

export function StartStudyDialog({ onClose }: { onClose: () => void }) {
  const { settings } = useSession();
  const [subject, setSubject] = useState('');
  const go = (s: string) => { startStudy(s.trim()); onClose(); };
  return (
    <Dialog title="공부 시작" onClose={onClose}>
      <div className="stack">
        <div className="study-subjects">
          {settings.subjects.map((s) => <button key={s} type="button" className="btn" onClick={() => go(s)}>{s}</button>)}
        </div>
        <form className="adjust-time" onSubmit={(e) => { e.preventDefault(); if (subject.trim()) go(subject); }}>
          <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="다른 과목" maxLength={40} aria-label="과목" />
          <button className="btn btn-primary" disabled={!subject.trim()}><Play /> 시작</button>
        </form>
      </div>
    </Dialog>
  );
}
