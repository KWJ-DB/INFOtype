import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';

const TRIGGER = 72;

/** 당겨서 새로고침 (폰): at the very top of the page, pull down and let go to reload what is on screen. */
export function PullToRefresh() {
  const qc = useQueryClient();
  const [pull, setPull] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const st = useRef<{ y: number; x: number; active: boolean } | null>(null);
  const pullRef = useRef(0);
  useEffect(() => {
    if (!window.matchMedia?.('(pointer: coarse)').matches) return;
    // Inside a box that scrolls on its own (강의 목록, 시간표 …) a downward drag scrolls that box, never the page refresh.
    const inScroller = (el: HTMLElement | null) => {
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return true;
      }
      return false;
    };
    const blocked = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (inScroller(el)) return true;
      return !!el?.closest?.('.dialog, .search-palette, input, textarea, select, video, canvas, [data-no-ptr], .pl, .week-scroll, .task.is-swiping')
        || !!document.querySelector('.dialog, .scan-camera, .omr-cam');
    };
    const set = (v: number) => { pullRef.current = v; setPull(v); };
    const down = (e: TouchEvent) => {
      if (window.scrollY > 0 || e.touches.length !== 1 || blocked(e.target)) { st.current = null; return; }
      st.current = { y: e.touches[0].clientY, x: e.touches[0].clientX, active: false };
    };
    const move = (e: TouchEvent) => {
      const s = st.current;
      if (!s) return;
      const dy = e.touches[0].clientY - s.y;
      const dx = e.touches[0].clientX - s.x;
      if (!s.active) {
        if (dy > 8 && dy > Math.abs(dx) * 1.5 && window.scrollY <= 0) s.active = true;
        else if (Math.abs(dx) > 10 || dy < -4) { st.current = null; return; }
        else return;
      }
      if (e.cancelable) e.preventDefault();
      set(Math.min(120, (dy - 8) * 0.5));
    };
    const up = () => {
      const s = st.current;
      st.current = null;
      if (!s?.active) return;
      if (pullRef.current >= TRIGGER * 0.75) {
        setSpinning(true);
        set(52);
        navigator.vibrate?.(10);
        void qc.invalidateQueries().finally(() => setTimeout(() => { setSpinning(false); set(0); }, 350));
      } else set(0);
    };
    window.addEventListener('touchstart', down, { passive: true });
    window.addEventListener('touchmove', move, { passive: false });
    window.addEventListener('touchend', up);
    window.addEventListener('touchcancel', up);
    return () => {
      window.removeEventListener('touchstart', down);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', up);
      window.removeEventListener('touchcancel', up);
    };
  }, [qc]);
  if (!pull && !spinning) return null;
  const p = Math.min(1, pull / (TRIGGER * 0.75));
  return (
    <div className={`ptr ${spinning ? 'is-spinning' : ''} ${st.current ? 'is-dragging' : ''}`} style={{ '--ptr-y': `${pull}px`, '--ptr-p': p } as React.CSSProperties} aria-hidden>
      <span className="ptr__ball"><RotateCw size={18} strokeWidth={2.4} style={{ transform: spinning ? undefined : `rotate(${p * 270}deg)` }} /></span>
    </div>
  );
}
