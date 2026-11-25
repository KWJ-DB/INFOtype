import type { WatchLive, WatchState, WatchStats } from '../lib/studyWatch';
import { useEffect, useRef } from 'react';
import { watchLabel, watchPose, type PoseDetail } from '../lib/studyWatch';

/** Under 끝내기: the Face ID style mark on a frosted tile and one word, focused or not. */
export function WatchPanel({ state, live, onRetry }: { state: WatchState; stats: WatchStats; live: WatchLive | null; onRetry: () => void }) {
  const broken = state === 'error' || state === 'denied' || state === 'nocam' || state === 'stuck';
  const focused = state === 'focus' || state === 'down' || state === 'other';
  const word = broken ? watchLabel[state] : state === 'loading' ? '카메라 켜는 중' : focused ? '집중' : '집중 안 함';
  const tone = broken || state === 'away' || state === 'drowsy' || state === 'asleep' || state === 'stranger' ? 'bad' : state === 'phone' || state === 'looking' ? 'warn' : state === 'loading' ? 'scan' : 'ok';
  return (
    <div className={`watch-panel is-${tone}`} role="status" aria-label={word}>
      <div className="watch-tile"><FaceGlyph state={state} live={live} /></div>
      {broken && (
        <div className="watch-word">
          <span className="watch-cap"><i />{word}</span>
          <button type="button" className="btn btn-sm" onClick={onRetry}>다시 켜기</button>
        </div>
      )}
    </div>
  );
}

/** Face ID style mark that follows the face: scanning while the camera comes on, eyes that shut, a head that turns. Never the camera picture.
 *  The movement is applied straight to the drawing every frame (eased), so it stays smooth while the page itself updates slowly. */
export function FaceGlyph({ state, live }: { state: WatchState; live: WatchLive | null }) {
  const scanning = state === 'loading' || state === 'calibrating';
  const broken = state === 'error' || state === 'denied' || state === 'nocam' || state === 'stuck';
  const tone = broken || state === 'away' || state === 'drowsy' || state === 'asleep' || state === 'stranger' ? 'bad' : state === 'phone' || state === 'looking' ? 'warn' : scanning ? 'scan' : 'ok';
  const seen = Boolean(live?.face) || state === 'down';
  const sleepy = state === 'drowsy' || state === 'asleep';
  const mouth = sleepy || state === 'away' ? 'sad' : state === 'phone' || state === 'looking' ? 'flat' : 'smile';
  const faceRef = useRef<SVGGElement>(null), eyesRef = useRef<SVGGElement>(null), lRef = useRef<SVGLineElement>(null), rRef = useRef<SVGLineElement>(null);
  const sleepyRef = useRef(sleepy); sleepyRef.current = sleepy;
  useEffect(() => {
    const target: PoseDetail = { dx: 0, dy: 0, gx: 0, gy: 0, open: 1, seen: true };
    const cur = { ...target };
    const on = (e: Event) => Object.assign(target, (e as CustomEvent<PoseDetail>).detail);
    watchPose.addEventListener('pose', on);
    let raf = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      // ease toward where the face is (smooth at the screen's own frame rate)
      for (const k of ['dx', 'dy', 'gx', 'gy'] as const) cur[k] += (target[k] - cur[k]) * 0.22;
      const open = sleepyRef.current ? 0.12 : target.open;
      cur.open += (open - cur.open) * 0.45;
      faceRef.current?.setAttribute('transform', `translate(${cur.dx.toFixed(2)} ${cur.dy.toFixed(2)})`);
      eyesRef.current?.setAttribute('transform', `translate(${cur.gx.toFixed(2)} ${cur.gy.toFixed(2)})`);
      const sy = cur.open.toFixed(3);
      for (const el of [lRef.current, rRef.current]) if (el) el.setAttribute('transform', `translate(0 ${(41 * (1 - Number(sy))).toFixed(2)}) scale(1 ${sy})`);
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); watchPose.removeEventListener('pose', on); };
  }, []);
  return (
    <div className={`faceid-wrap is-${tone}${sleepy ? ' is-shake' : ''}`}>
      <svg className={`faceid is-${tone}${scanning ? ' is-scanning' : ''}${!seen && !scanning ? ' is-empty' : ''}`} viewBox="0 0 100 100" aria-hidden>
        <g className="faceid-frame">
          <path d="M12 32 V22 Q12 12 22 12 H32" /><path d="M68 12 H78 Q88 12 88 22 V32" />
          <path d="M88 68 V78 Q88 88 78 88 H68" /><path d="M32 88 H22 Q12 88 12 78 V68" />
        </g>
        {broken ? (
          <g className="faceid-face"><path d="M42 42 L58 58" /><path d="M58 42 L42 58" /></g>
        ) : (
          <g ref={faceRef} className={`faceid-face${scanning ? ' is-hidden' : ''}`}>
            <g ref={eyesRef}>
              <line ref={lRef} x1="39" y1="37" x2="39" y2="45" />
              <line ref={rRef} x1="61" y1="37" x2="61" y2="45" />
            </g>
            <path d="M50 38 V53 H46.5" />
            <path className={`faceid-m${mouth === 'smile' ? ' is-on' : ''}`} d="M39 62 Q50 70 61 62" />
            <path className={`faceid-m${mouth === 'flat' ? ' is-on' : ''}`} d="M41 65 L59 65" />
            <path className={`faceid-m${mouth === 'sad' ? ' is-on' : ''}`} d="M40 67 Q50 62 60 67" />
          </g>
        )}
        {live?.phone && <rect className="faceid-phone" x="73" y="64" width="11" height="18" rx="3" />}
      </svg>
      {/* the scanning ring turns as a whole element (smooth even while the camera is busy) */}
      {scanning && <svg className="faceid-spin" viewBox="0 0 100 100" aria-hidden><circle cx="50" cy="50" r="27" /></svg>}
    </div>
  );
}
