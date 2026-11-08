import { useEffect, useRef, useState } from 'react';
import { focusScore, useDistraction, useFlipFocus } from '../lib/focusExtras';
import { useSheetDrag } from '../lib/gestures';
import { createPortal } from 'react-dom';

type Plan = { label: string; work: number; rest: number } | null;
const PLANS: Plan[] = [null, { label: '25·5', work: 25, rest: 5 }, { label: '50·10', work: 50, rest: 10 }];

/**
 * 집중 모드: the whole screen is the clock. Optional 뽀모도로 (25분 공부·5분 휴식, or 50·10) counted from when the
 * sitting started, the screen kept on while it is open, and a note when you come back from another app.
 */
export function FocusMode({ title, startedAt, onClose, onFinish, limit, finishLabel, finishPanel, subtitle, pausedAt = null, pausedSeconds = 0, onPause, pausing, timer = null, onTimer }: { timer?: number | null; onTimer?: (minutes: number | null) => void; pausedAt?: string | null; pausedSeconds?: number; onPause?: () => void; pausing?: boolean; subtitle?: string; title: string; startedAt: string; onClose: () => void; onFinish?: () => void; limit?: number; finishLabel?: string; finishPanel?: React.ReactNode }) {
  const [ending, setEnding] = useState(false);
  const isPhone = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse) and (max-width: 640px)').matches;
  const flip = useFlipFocus(isPhone);
  const dist = useDistraction();
  const flipAwayAt = useRef<number | null>(null);
  useEffect(() => {
    if (!flip.on) return;
    if (!flip.flipped) flipAwayAt.current = Date.now();
    else if (flipAwayAt.current) { const d = Math.round((Date.now() - flipAwayAt.current) / 1000); flipAwayAt.current = null; if (d > 3) dist.addAway(d); }
  }, [flip.flipped, flip.on]);
  const [now, setNow] = useState(Date.now());
  const [plan, setPlan] = useState<Plan>(() => { try { const v = localStorage.getItem('infotype.pomodoro'); return PLANS.find((p) => p?.label === v) ?? null; } catch { return null; } });
  const [away, setAway] = useState<number | null>(null);
  const leftAt = useRef<number | null>(null);
  const lastPhase = useRef<string>('');

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  // Keep the iPad display awake for the entire focus session. Re-request after
  // returning from another app/tab and after a user gesture (Safari may reject
  // the first request while the page is still becoming active).
  useEffect(() => {
    type ScreenLock = { release: () => Promise<void>; addEventListener?: (name: 'release', fn: () => void) => void };
    const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<ScreenLock> } };
    let lock: ScreenLock | null = null;
    let requesting = false;
    let disposed = false;

    const keepAwake = async () => {
      if (disposed || document.visibilityState !== 'visible' || !nav.wakeLock || lock || requesting) return;
      requesting = true;
      try {
        const next = await nav.wakeLock.request('screen');
        if (disposed || document.visibilityState !== 'visible') {
          await next.release().catch(() => undefined);
          return;
        }
        lock = next;
        next.addEventListener?.('release', () => { if (lock === next) lock = null; });
      } catch {
        // Unsupported browsers and low-power mode may reject the request.
      } finally {
        requesting = false;
      }
    };

    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        leftAt.current = Date.now();
      } else {
        void keepAwake();
        if (leftAt.current && Date.now() - leftAt.current > 15_000) setAway(Math.round((Date.now() - leftAt.current) / 60000));
        leftAt.current = null;
      }
    };
    const onInteraction = () => { void keepAwake(); };

    void keepAwake();
    document.addEventListener('visibilitychange', onVis);
    document.addEventListener('pointerdown', onInteraction, { passive: true });
    document.addEventListener('touchstart', onInteraction, { passive: true });
    document.addEventListener('keydown', onInteraction);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVis);
      document.removeEventListener('pointerdown', onInteraction);
      document.removeEventListener('touchstart', onInteraction);
      document.removeEventListener('keydown', onInteraction);
      void lock?.release().catch(() => undefined);
      lock = null;
    };
  }, []);

  const sec = Math.max(0, Math.floor(((pausedAt ? Date.parse(pausedAt) : now) - Date.parse(startedAt)) / 1000) - pausedSeconds);
  const fmt = (s: number) => `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  let phase = '집중';
  let phaseLeft = 0;
  let cycle = 1;
  let pct = 0;
  if (plan) {
    const len = (plan.work + plan.rest) * 60;
    const into = sec % len;
    cycle = Math.floor(sec / len) + 1;
    const working = into < plan.work * 60;
    phase = working ? '집중' : '휴식';
    phaseLeft = working ? plan.work * 60 - into : len - into;
    pct = working ? into / (plan.work * 60) : (into - plan.work * 60) / (plan.rest * 60);
  }
  const [picking, setPicking] = useState(false);
  const timerLeft = !limit && timer ? timer * 60 - sec : null;
  const timerBuzz = useRef<number | null>(null);
  // The timer only rings; the sitting keeps going until 끝내기.
  useEffect(() => {
    if (timerLeft == null) { timerBuzz.current = null; return; }
    if (timerLeft <= 0 && timerBuzz.current !== timer) { timerBuzz.current = timer; navigator.vibrate?.([300, 150, 300, 150, 300]); }
  }, [timerLeft, timer]);
  const buzzed = useRef(false);
  // A timed exam ends itself at the limit: buzz, then hand in.
  useEffect(() => {
    if (limit && sec >= limit * 60 && !buzzed.current) {
      buzzed.current = true;
      navigator.vibrate?.([300, 150, 300, 150, 300]);
      (onFinish ?? onClose)();
    }
  }, [limit, sec, onFinish, onClose]);
  // A short buzz when 집중 turns into 휴식 and back.
  useEffect(() => {
    if (!plan) return;
    if (lastPhase.current && lastPhase.current !== phase) navigator.vibrate?.([200, 100, 200]);
    lastPhase.current = phase;
  }, [phase, plan]);

  return createPortal(
    <div className={`focus-mode${plan && phase === '휴식' ? ' rest' : ''}`} role="dialog" aria-label="집중 모드">
      <div className="focus-title">{title}</div>
      {subtitle && <div className="focus-hw">{subtitle}</div>}
      {limit ? (
        <>
          <div className="focus-phase">{sec < limit * 60 ? `제한시간 ${limit}분` : '시간 끝'}</div>
          <div className={`focus-clock${sec >= limit * 60 ? ' over' : ''}`}>{fmt(Math.max(0, limit * 60 - sec))}</div>
          <div className="focus-bar"><i style={{ width: `${Math.min(100, Math.round((sec / (limit * 60)) * 100))}%`, background: sec >= limit * 60 ? '#ff6b6b' : undefined }} /></div>
          <div className="focus-sub">{sec < limit * 60 ? `지난 시간 ${fmt(sec)}` : '시간이 끝나 제출했어요'}</div>
        </>
      ) : timerLeft != null && timer ? (
        <>
          <div className="focus-phase">{timerLeft > 0 ? `타이머 ${timer}분` : '시간 끝'}</div>
          <div className={`focus-clock${timerLeft <= 0 ? ' over' : ''}${pausedAt ? ' is-paused' : ''}`}>{timerLeft > 0 ? fmt(timerLeft) : `+${fmt(-timerLeft)}`}</div>
          <div className="focus-bar"><i style={{ width: `${Math.min(100, Math.round((sec / (timer * 60)) * 100))}%` }} /></div>
          <div className="focus-sub">공부한 시간 {fmt(sec)}</div>
        </>
      ) : plan ? (
        <>
          <div className="focus-phase">{phase} · {cycle}번째</div>
          <div className="focus-clock">{fmt(phaseLeft)}</div>
          <div className="focus-bar"><i style={{ width: `${Math.round(pct * 100)}%` }} /></div>
          <div className="focus-sub">전체 {fmt(sec)}</div>
        </>
      ) : (
        <div className={`focus-clock${pausedAt ? ' is-paused' : ''}`}>{fmt(sec)}</div>
      )}
      {away != null && <p className="focus-away" onClick={() => setAway(null)}>다른 앱에 {away || 1}분 있었어요. 다시 집중!</p>}
      {!limit && picking && onTimer && (
        <div className="focus-timer" role="group" aria-label="타이머">
          {[10, 20, 30, 45, 60, 90].map((n) => (
            <button type="button" key={n} onClick={() => { setPicking(false); onTimer(Math.ceil(sec / 60) + n); }}>{n}분</button>
          ))}
          {timer ? <button type="button" className="off" onClick={() => { setPicking(false); onTimer(null); }}>끄기</button> : null}
        </div>
      )}
      {!limit && !timer && !picking && <div className="focus-plans" role="radiogroup" aria-label="뽀모도로">
        {PLANS.map((p) => (
          <button key={p?.label ?? 'off'} role="radio" aria-checked={plan?.label === p?.label} onClick={() => { setPlan(p); try { localStorage.setItem('infotype.pomodoro', p?.label ?? ''); } catch { /* ignore */ } }}>
            {p ? `${p.work}분·${p.rest}분` : '타이머만'}
          </button>
        ))}
      </div>}
      <button className="focus-done" onClick={finishPanel ? () => setEnding(true) : onFinish ?? onClose}>{finishLabel ?? '끝내기'}</button>
      <div className="focus-tools">
        {isPhone && <button type="button" className={flip.on ? 'on' : ''} onClick={() => (flip.on ? flip.stop() : void flip.start())}>{flip.on ? '뒤집기 끄기' : '폰 뒤집어 두기'}</button>}
        {onTimer && !limit && <button type="button" className={timer || picking ? 'on' : ''} onClick={() => setPicking((v) => !v)}>{timer ? '타이머 바꾸기' : '타이머'}</button>}
        {onPause && <button type="button" className={`focus-pause ${pausedAt ? 'on' : ''}`} disabled={pausing} onClick={onPause}>{pausedAt ? '다시 시작' : '일시정지'}</button>}
      </div>
      {(dist.awaySec > 0 || flip.pickups > 0) && <div className="focus-stats">{focusScore(sec, dist.awaySec) != null && <b>집중도 {focusScore(sec, dist.awaySec)}%</b>}<span>딴짓 {Math.ceil(dist.awaySec / 60)}분{flip.pickups ? ` · 폰 든 횟수 ${flip.pickups}` : ''}</span></div>}
      {flip.on && flip.flipped && <div className="focus-flipped" aria-live="polite"><b>{fmt(sec)}</b><span>뒤집어 둔 동안 공부 중</span></div>}
      {ending && finishPanel && <EndSheet title={title} sub={focusScore(sec, dist.awaySec) != null ? `집중도 ${focusScore(sec, dist.awaySec)}% · 딴짓 ${Math.ceil(dist.awaySec / 60)}분` : undefined} onClose={() => setEnding(false)}>{finishPanel}</EndSheet>}
    </div>,
    document.body,
  );
}

function EndSheet({ title, sub, back = '계속 공부하기', onClose, children }: { title: string; sub?: string; back?: string; onClose: () => void; children: React.ReactNode }) {
  const card = useRef<HTMLDivElement>(null);
  const dim = useRef<HTMLDivElement>(null);
  useSheetDrag(card, onClose, { dim });
  return (
    <div ref={dim} className="focus-end" onClick={onClose}>
      <div ref={card} className="focus-end__card" onClick={(e) => e.stopPropagation()}>
        <span className="focus-end__grabber" aria-hidden />
        <b className="focus-end__title">{title}</b>
        {sub && <span className="focus-end__sub">{sub}</span>}
        {children}
        <button type="button" className="btn btn-block focus-end__back" onClick={onClose}>{back}</button>
      </div>
    </div>
  );
}
