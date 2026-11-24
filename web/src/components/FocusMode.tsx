import { useEffect, useRef, useState } from 'react';
import { focusScore, useDistraction, useFlipFocus } from '../lib/focusExtras';
import { useSheetDrag } from '../lib/gestures';
import { createPortal } from 'react-dom';


/**
 * 집중 모드: the whole screen is the clock (a time-limited book counts down), the screen kept on while it is open, and a note when you come back from another app.
 */
export function FocusMode({ title, startedAt, onClose, onFinish, limit, finishLabel, finishPanel, subtitle, pausedAt = null, pausedSeconds = 0, onPause, pausing, timer = null, below, tools }: { below?: React.ReactNode; tools?: React.ReactNode; timer?: number | null; pausedAt?: string | null; pausedSeconds?: number; onPause?: () => void; pausing?: boolean; subtitle?: string; title: string; startedAt: string; onClose: () => void; onFinish?: () => void; limit?: number; finishLabel?: string; finishPanel?: React.ReactNode }) {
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
  const [away, setAway] = useState<number | null>(null);
  const leftAt = useRef<number | null>(null);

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
    // Face down the screen may sleep: the lock is let go, and taken again when the phone is lifted.
    let faceDown = false;
    const onFace = (e: Event) => {
      faceDown = Boolean((e as CustomEvent<{ on: boolean }>).detail?.on);
      if (faceDown) { void lock?.release().catch(() => undefined); lock = null; } else void keepAwake();
    };
    window.addEventListener('infotype:face-down', onFace);

    const keepAwake = async () => {
      if (disposed || faceDown || document.visibilityState !== 'visible' || !nav.wakeLock || lock || requesting) return;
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
      window.removeEventListener('infotype:face-down', onFace);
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

  return createPortal(
    <div className="focus-mode" role="dialog" aria-label="집중 모드">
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
          <div className="focus-phase">{timerLeft > 0 ? `제한시간 ${timer}분` : '제한시간 끝'}</div>
          <div className={`focus-clock${timerLeft <= 0 ? ' over' : ''}${pausedAt ? ' is-paused' : ''}`}>{timerLeft > 0 ? fmt(timerLeft) : `+${fmt(-timerLeft)}`}</div>
          <div className="focus-bar"><i style={{ width: `${Math.min(100, Math.round((sec / (timer * 60)) * 100))}%`, background: timerLeft <= 0 ? '#ff6b6b' : undefined }} /></div>
          <div className="focus-sub">{timerLeft > 0 ? `공부한 시간 ${fmt(sec)}` : '계속하거나 끝내기를 눌러 주세요'}</div>
        </>
      ) : (
        <div className={`focus-clock${pausedAt ? ' is-paused' : ''}`}>{fmt(sec)}</div>
      )}
      {away != null && <p className="focus-away" onClick={() => setAway(null)}>다른 앱에 {away || 1}분 있었어요. 다시 집중!</p>}
      <button className="focus-done" onClick={finishPanel ? () => setEnding(true) : onFinish ?? onClose}>{finishLabel ?? '끝내기'}</button>
      {below && <div className="focus-watch">{below}</div>}
      <div className="focus-tools">
        {tools}
        {isPhone && <button type="button" className={flip.on ? 'on' : ''} onClick={() => (flip.on ? flip.stop() : void flip.start())}>{flip.on ? '뒤집기 끄기' : '폰 뒤집어 두기'}</button>}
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
