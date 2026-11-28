import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Maximize, Minimize, X } from 'lucide-react';
import { get, patch } from '../lib/api';
import { nowMinutesKST, todayKST } from '../lib/format';
import { useTaskChecks } from '../components/tasks';
import { NoticePopups, type Notice } from '../components/NoticePopups';
import { useAction } from '../components/ui';
import { ReasonPrompt } from '../components/ReasonPrompt';
import { useSession } from '../lib/session';
import type { Block, Day } from '../lib/types';

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const SHOWN = new Set<Block['kind']>(['task', 'lesson', 'recurring', 'change', 'session']);
const hm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const left = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`);
const loadNotices = (after: string) => get<Notice[]>(`/api/notices?after=${encodeURIComponent(after)}`);

/** A soft two-note chime (after the first tap, browsers allow sound). */
function chime(ctx: AudioContext | null) {
  if (!ctx) return;
  const t = ctx.currentTime;
  for (const [i, f] of [880, 1318.5].entries()) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = f;
    g.gain.setValueAtTime(0, t + i * 0.18);
    g.gain.linearRampToValueAtTime(0.18, t + i * 0.18 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 1.1);
    o.connect(g).connect(ctx.destination);
    o.start(t + i * 0.18);
    o.stop(t + i * 0.18 + 1.2);
  }
}

/**
 * 키오스크: the iPad left on the study café desk. A big clock all the time; what is on now and what comes next;
 * when something's time comes it opens over everything at once (with a chime). No navigation.
 */
export default function Kiosk() {
  const qc = useQueryClient();
  const run = useAction();
  const { settings } = useSession();
  const cut = Number(settings.dayResetHour ?? 0) * 60;
  const [now, setNow] = useState(() => new Date());
  const [date, setDate] = useState(todayKST);
  const audio = useRef<AudioContext | null>(null);
  const [armed, setArmed] = useState(false);
  const [full, setFull] = useState(false);
  const [pop, setPop] = useState<Block | null>(null);
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    const t = setInterval(() => { setNow(new Date()); setDate(todayKST()); }, 1000);
    return () => clearInterval(t);
  }, []);

  const day = useQuery({
    queryKey: ['week', date, 1, false],
    queryFn: () => get<{ days: Day[] }>(`/api/schedule/week?from=${date}&days=1&external=0`),
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    staleTime: 30_000,
  });
  const checks = useTaskChecks();
  const missed = useMemo(() => new Set((checks.data ?? []).filter((c) => c.date === date && c.result === 'missed').map((c) => c.task_id)), [checks.data, date]);

  // the screen stays on
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    const take = () => { if (document.visibilityState === 'visible') void nav.wakeLock?.request('screen').then((l) => { lock = l; }).catch(() => undefined); };
    take();
    document.addEventListener('visibilitychange', take);
    return () => { document.removeEventListener('visibilitychange', take); void lock?.release().catch(() => undefined); };
  }, []);
  useEffect(() => {
    const f = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);

  const nowMin = nowMinutesKST();
  const blocks = useMemo(() => (day.data?.days[0]?.blocks ?? [])
    .filter((b) => SHOWN.has(b.kind) && !b.cancelled && b.category !== '휴강' && b.start != null && b.end != null)
    // after midnight, before the day turns: those times belong to tonight
    .map((b) => (b.start! < cut ? { ...b, start: b.start! + 1440, end: b.end! + 1440 } : b))
    .sort((a, b) => (a.start! - b.start!) || (a.kind === 'task' ? -1 : 1)), [day.data]);
  const current = blocks.filter((b) => b.start! <= nowMin && nowMin < b.end!);
  const currentTask = current.find((b) => b.kind === 'task' && !b.completed) ?? current.find((b) => b.kind !== 'task') ?? current[0];
  const next = blocks.filter((b) => b.start! > nowMin).slice(0, 4);
  const openTasks = blocks.filter((b) => b.kind === 'task');
  const doneCount = openTasks.filter((b) => b.completed).length;

  // the moment something starts: open it at once
  useEffect(() => {
    if (!day.data) return;
    for (const b of blocks) {
      const key = `${date}|${b.kind}|${b.id}|${b.start}`;
      if (seen.current.has(key)) continue;
      if (b.start! <= nowMin) {
        seen.current.add(key);
        // only things starting right now (not everything already past when the page opened)
        if (nowMin - b.start! <= 2 && nowMin < b.end! && !(b.kind === 'task' && b.completed)) { setPop(b); chime(audio.current); }
      }
    }
  }, [nowMin, blocks, date, day.data]);
  useEffect(() => {
    if (!pop) return;
    const t = setTimeout(() => setPop(null), 90_000);
    return () => clearTimeout(t);
  }, [pop]);

  async function done(b: Block) {
    if (await run(() => patch(`/api/tasks/${b.id}`, { completed: true }), '완료')) {
      setPop(null);
      void qc.invalidateQueries({ queryKey: ['week'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: ['task-checks'] });
    }
  }
  function arm() {
    if (armed) return;
    try { audio.current = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)(); void audio.current.resume(); } catch { audio.current = null; }
    setArmed(true);
  }
  function toggleFull() {
    arm();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }

  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  const [, mo, dd] = date.split('-').map(Number);
  const progress = currentTask ? Math.min(1, Math.max(0, (nowMin - currentTask.start!) / Math.max(1, currentTask.end! - currentTask.start!))) : 0;

  const label = (b: Block) => `${b.kind === 'lesson' && b.period ? `${b.period}교시 ` : ''}${b.title}`;
  const wd = WD[new Date(`${date}T12:00:00Z`).getUTCDay()];
  return (
    <div className={`focus-mode kio${currentTask && missed.has(currentTask.id) ? ' is-x' : ''}`} onPointerDown={arm}>
      <div className="kio-tools">
        {typeof document.documentElement.requestFullscreen === 'function' && (
          <button className="focus-close kio-icon" onClick={toggleFull} aria-label={full ? '전체 화면 끄기' : '전체 화면'}>{full ? <Minimize /> : <Maximize />}</button>
        )}
        <a className="focus-close kio-icon" href="/" aria-label="나가기"><X /></a>
      </div>

      <div className="focus-hw num">{currentTask ? `${hm(currentTask.start!)} – ${hm(currentTask.end!)}` : `${mo}월 ${dd}일 ${wd}요일`}{openTasks.length ? <span className="kio-count"> · {doneCount}/{openTasks.length}</span> : null}</div>
      <div className="focus-title kio-title">{currentTask ? label(currentTask) : next[0] ? `다음 ${hm(next[0].start!)} ${label(next[0])}` : day.isLoading ? '' : '오늘 일정 끝'}</div>
      <div className="focus-clock num" aria-label={`${h}시 ${m}분`}>{h}<span className="kio-colon">:</span>{m}</div>
      {currentTask && <div className="focus-bar"><i style={{ width: `${progress * 100}%` }} /></div>}
      {currentTask && <div className="focus-sub">{left(currentTask.end! - nowMin)} 남음</div>}
      {currentTask?.kind === 'task' && !currentTask.completed && <button className="focus-done kio-done" onClick={() => void done(currentTask)}><Check /> 완료</button>}
      {currentTask?.kind === 'task' && currentTask.completed && <span className="kio-ok"><Check /> 완료함</span>}

      {next.length > (currentTask ? 0 : 1) && (
        <ul className="kio-next">
          {next.slice(currentTask ? 0 : 1).map((b) => (
            <li key={`${b.kind}-${b.id}-${b.start}`} className={b.kind === 'task' ? 'is-task' : ''}>
              <span className="num">{hm(b.start!)}</span>
              <b>{label(b)}</b>
              {b.start! - nowMin < 60 && <small className="num">{b.start! - nowMin}분 뒤</small>}
            </li>
          ))}
        </ul>
      )}

      {pop && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label={pop.title}>
          <div className="kio-pop__card">
            <span className="kio-pop__time num">{hm(pop.start!)} – {hm(pop.end!)}</span>
            <h2>{pop.kind === 'lesson' && pop.period ? `${pop.period}교시 ` : ''}{pop.title}</h2>
            <div className="kio-pop__go">
              <button className="kio-pop__btn" onClick={() => setPop(null)}>시작</button>
              {pop.kind === 'task' && <button className="kio-pop__btn is-quiet" onClick={() => void done(pop)}>이미 함</button>}
            </div>
          </div>
        </div>
      )}
      <ReasonPrompt dark />
      <NoticePopups load={loadNotices} storeKey="infotype.notice-at" />
    </div>
  );
}
