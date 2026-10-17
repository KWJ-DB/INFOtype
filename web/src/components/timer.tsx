import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Coffee, Pause, Square, Timer as TimerIcon } from 'lucide-react';
import { post } from '../lib/api';
import { useToast } from './ui';

/**
 * Study timer shared across the app. State lives in localStorage so a running
 * session survives reloads and closing the tab; sessions are saved on stop.
 */
export type TimerMode = 'stopwatch' | 'pomodoro';
type Phase = 'focus' | 'break';
type Running = {
  subject: string;
  taskId: string | null;
  taskTitle: string | null;
  mode: TimerMode;
  phase: Phase;
  startedAt: number; // start of the current phase
  focusMinutes: number;
  breakMinutes: number;
  rounds: number;
};

type Ctx = {
  running: Running | null;
  elapsed: number; // seconds in the current phase
  start: (o: { subject: string; taskId?: string | null; taskTitle?: string | null; mode: TimerMode; focusMinutes?: number; breakMinutes?: number }) => void;
  stop: (save?: boolean) => Promise<void>;
};

const KEY = 'infotype.timer';
const TimerCtx = createContext<Ctx | null>(null);
export const useTimer = () => {
  const v = useContext(TimerCtx);
  if (!v) throw new Error('useTimer outside provider');
  return v;
};

function load(): Running | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Running) : null;
  } catch {
    return null;
  }
}
function persist(r: Running | null) {
  try {
    if (r) localStorage.setItem(KEY, JSON.stringify(r));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: timer still works for this tab */
  }
}

function chime() {
  try {
    const ctx = new AudioContext();
    [0, 0.25, 0.5].forEach((t, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = [660, 880, 990][i];
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.22);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.25);
    });
  } catch {
    /* audio blocked */
  }
}

export const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
};

export function TimerProvider({ children }: { children: ReactNode }) {
  const [running, setRunning] = useState<Running | null>(load);
  const [now, setNow] = useState(Date.now());
  const toast = useToast();
  const qc = useQueryClient();
  const saving = useRef(false);

  const save = useCallback(
    async (r: Running, endAt: number) => {
      const minutes = Math.round((endAt - r.startedAt) / 60000);
      if (minutes < 1) return false;
      await post('/api/study/sessions', {
        subject: r.subject,
        task_id: r.taskId,
        started_at: new Date(r.startedAt).toISOString(),
        ended_at: new Date(Math.min(endAt, r.startedAt + 720 * 60000)).toISOString(),
        mode: r.mode,
      });
      qc.invalidateQueries({ queryKey: ['study'] });
      return true;
    },
    [qc],
  );

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  // Pomodoro phase changes.
  useEffect(() => {
    if (!running || running.mode !== 'pomodoro' || saving.current) return;
    const limit = (running.phase === 'focus' ? running.focusMinutes : running.breakMinutes) * 60000;
    if (now - running.startedAt < limit) return;
    saving.current = true;
    const endAt = running.startedAt + limit;
    (async () => {
      try {
        if (running.phase === 'focus') {
          await save(running, endAt);
          chime();
          toast(`${running.focusMinutes}분 집중 완료! ${running.breakMinutes}분 쉬어요.`);
          const next = { ...running, phase: 'break' as Phase, startedAt: endAt, rounds: running.rounds + 1 };
          setRunning(next);
          persist(next);
        } else {
          chime();
          toast('쉬는 시간 끝. 다시 집중해요.');
          const next = { ...running, phase: 'focus' as Phase, startedAt: endAt };
          setRunning(next);
          persist(next);
        }
      } catch (e) {
        toast((e as Error).message, 'error');
      } finally {
        saving.current = false;
      }
    })();
  }, [now, running, save, toast]);

  const elapsed = running ? (now - running.startedAt) / 1000 : 0;

  useEffect(() => {
    if (!running) {
      document.title = 'INFOtype';
      return;
    }
    const remaining = running.mode === 'pomodoro' ? (running.phase === 'focus' ? running.focusMinutes : running.breakMinutes) * 60 - elapsed : elapsed;
    document.title = `${clock(remaining)} ${running.phase === 'break' ? '휴식' : running.subject || '공부'} · INFOtype`;
  }, [running, elapsed]);

  const start: Ctx['start'] = (o) => {
    const r: Running = {
      subject: o.subject,
      taskId: o.taskId ?? null,
      taskTitle: o.taskTitle ?? null,
      mode: o.mode,
      phase: 'focus',
      startedAt: Date.now(),
      focusMinutes: o.focusMinutes ?? 25,
      breakMinutes: o.breakMinutes ?? 5,
      rounds: 0,
    };
    setNow(Date.now());
    setRunning(r);
    persist(r);
  };

  const stop: Ctx['stop'] = async (keep = true) => {
    const r = running;
    setRunning(null);
    persist(null);
    if (!r || !keep || r.phase === 'break') return;
    try {
      const saved = await save(r, Date.now());
      toast(saved ? `${Math.round((Date.now() - r.startedAt) / 60000)}분 공부를 기록했어요.` : '1분 미만은 기록하지 않아요.');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return <TimerCtx.Provider value={{ running, elapsed, start, stop }}>{children}</TimerCtx.Provider>;
}

/** Floating chip shown on other pages while a timer is running. */
export function MiniTimer() {
  const { running, elapsed, stop } = useTimer();
  const location = useLocation();
  if (!running || location.pathname.startsWith('/study')) return null;
  const pomo = running.mode === 'pomodoro';
  const total = (running.phase === 'focus' ? running.focusMinutes : running.breakMinutes) * 60;
  return (
    <div className="mini-timer" role="status">
      {running.phase === 'break' ? <Coffee /> : <TimerIcon />}
      <Link to="/study" className="grow">
        <b className="num">{clock(pomo ? total - elapsed : elapsed)}</b>
        <span className="ellipsis">{running.phase === 'break' ? '쉬는 시간' : running.taskTitle || running.subject || '공부 중'}</span>
      </Link>
      <button className="icon-btn sm" onClick={() => stop(true)} aria-label="멈추고 기록">{pomo ? <Square /> : <Pause />}</button>
    </div>
  );
}
