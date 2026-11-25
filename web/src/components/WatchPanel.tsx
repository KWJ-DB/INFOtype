import type { WatchLive, WatchState, WatchStats } from '../lib/studyWatch';
import { watchLabel } from '../lib/studyWatch';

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

/** Face ID style mark that follows the face: scanning while the camera comes on, eyes that shut, a head that turns. Never the camera picture. */
export function FaceGlyph({ state, live }: { state: WatchState; live: WatchLive | null }) {
  const scanning = state === 'loading' || state === 'calibrating';
  const broken = state === 'error' || state === 'denied' || state === 'nocam' || state === 'stuck';
  const tone = broken || state === 'away' || state === 'drowsy' || state === 'asleep' || state === 'stranger' ? 'bad' : state === 'phone' || state === 'looking' ? 'warn' : scanning ? 'scan' : 'ok';
  const seen = Boolean(live?.face) || state === 'down';
  // which way the head points (shown like a mirror)
  const dir = live?.dir ?? '';
  const dx = dir === '왼쪽' ? -8 : dir === '오른쪽' ? 8 : 0, dy = dir === '위' ? -7 : dir === '아래' ? 7 : 0;
  const open = state === 'drowsy' || state === 'asleep' ? 0.12 : live?.eyes == null ? 1 : Math.max(0.12, Math.min(1, live.eyes / 70));
  const mouth = state === 'drowsy' || state === 'asleep' || state === 'away' ? 'M40 67 Q50 62 60 67' : state === 'phone' || state === 'looking' ? 'M41 65 L59 65' : 'M39 62 Q50 70 61 62';
  return (
    <svg key={tone} className={`faceid is-${tone}${scanning ? ' is-scanning' : ''}${state === 'drowsy' || state === 'asleep' ? ' is-shake' : ''}${!seen && !scanning ? ' is-empty' : ''}`} viewBox="0 0 100 100" aria-hidden>
      <g className="faceid-frame">
        <path d="M12 32 V22 Q12 12 22 12 H32" /><path d="M68 12 H78 Q88 12 88 22 V32" />
        <path d="M88 68 V78 Q88 88 78 88 H68" /><path d="M32 88 H22 Q12 88 12 78 V68" />
      </g>
      {scanning && <circle className="faceid-ring" cx="50" cy="50" r="27" />}
      {broken ? (
        <g className="faceid-face"><path d="M42 42 L58 58" /><path d="M58 42 L42 58" /></g>
      ) : !scanning && (
        <g className="faceid-face" style={{ transform: `translate(${dx}px, ${dy}px)` }}>
          {/* the pupils move with where the eyes look (mirror) */}
          <g className="faceid-eyes" style={{ transform: `translate(${-(live?.gx ?? 0) * 5}px, ${(live?.gy ?? 0) * 4}px)` }}>
            <line className="faceid-eye" x1="39" y1="37" x2="39" y2="45" style={{ transform: `scaleY(${open})` }} />
            <line className="faceid-eye" x1="61" y1="37" x2="61" y2="45" style={{ transform: `scaleY(${open})` }} />
          </g>
          <path d="M50 38 V53 H46.5" />
          <path className="faceid-mouth" d={mouth} />
        </g>
      )}
      {live?.phone && <rect className="faceid-phone" x="73" y="64" width="11" height="18" rx="3" />}
    </svg>
  );
}
