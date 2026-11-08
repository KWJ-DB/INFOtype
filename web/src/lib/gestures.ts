import { useEffect, type RefObject } from 'react';

const IOS_EASE = 'cubic-bezier(.32,.72,0,1)';

/**
 * iOS sheet drag: the sheet follows the finger down (and resists upward), the dim fades with it,
 * and on release it either closes (dragged far enough or flicked) or springs back.
 */
export function useSheetDrag(sheet: RefObject<HTMLElement | null>, onClose: () => void, opts: { enabled?: boolean; dim?: RefObject<HTMLElement | null> } = {}) {
  const { enabled = true, dim } = opts;
  useEffect(() => {
    const el = sheet.current;
    if (!el || !enabled) return;
    let startY = 0, lastY = 0, lastT = 0, v = 0, dy = 0, active = false, tracking = false, id = -1;
    const scroller = (t: EventTarget | null) => {
      for (let n = t as HTMLElement | null; n && n !== el.parentElement; n = n.parentElement) {
        if (n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) return n;
      }
      return null;
    };
    const setY = (y: number, anim: boolean) => {
      el.style.transition = anim ? `transform .42s ${IOS_EASE}` : 'none';
      el.style.transform = y ? `translate3d(0,${y}px,0)` : '';
      if (dim?.current) {
        dim.current.style.transition = anim ? `opacity .42s ${IOS_EASE}` : 'none';
        dim.current.style.opacity = String(Math.max(0, 1 - y / (el.offsetHeight || 1)));
      }
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"], .lg-segmented, .lg-slider')) return;
      const sc = scroller(e.target);
      if (sc && sc.scrollTop > 0) return;
      tracking = true; active = false; id = e.pointerId; startY = lastY = e.clientY; lastT = e.timeStamp; v = 0; dy = 0;
    };
    const move = (e: PointerEvent) => {
      if (!tracking || e.pointerId !== id) return;
      const d = e.clientY - startY;
      if (!active) {
        if (Math.abs(d) < 6) return;
        if (d < 0) { tracking = false; return; }
        active = true;
        try { el.setPointerCapture(id); } catch { /* ignore */ }
      }
      const dt = Math.max(1, e.timeStamp - lastT);
      v = (e.clientY - lastY) / dt; lastY = e.clientY; lastT = e.timeStamp;
      dy = d > 0 ? d : -Math.sqrt(-d) * 3;
      setY(dy, false);
      e.preventDefault();
    };
    const up = () => {
      if (!tracking) return;
      tracking = false;
      if (!active) return;
      const h = el.offsetHeight || 400;
      if (dy > h * 0.3 || v > 0.6) {
        el.style.transition = `transform .3s ${IOS_EASE}`;
        el.style.transform = `translate3d(0,${h + 40}px,0)`;
        if (dim?.current) { dim.current.style.transition = 'opacity .3s ease'; dim.current.style.opacity = '0'; }
        navigator.vibrate?.(8);
        setTimeout(onClose, 260);
      } else setY(0, true);
      const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
      el.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => el.removeEventListener('click', swallow, { capture: true }), 50);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move, { passive: false });
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.style.touchAction = 'pan-y';
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
  }, [sheet, onClose, enabled, dim]);
}

/**
 * iOS back swipe: drag from the left edge, the page follows the finger, and letting go past a third
 * (or with a flick) goes back.
 */
export function useEdgeSwipeBack(target: RefObject<HTMLElement | null>, canGoBack: () => boolean, goBack: () => void) {
  useEffect(() => {
    const el = target.current;
    if (!el || !window.matchMedia?.('(pointer: coarse)').matches) return;
    let sx = 0, sy = 0, lx = 0, lt = 0, v = 0, dx = 0, on = false, maybe = false;
    const page = () => el.querySelector<HTMLElement>('.page, .scan-page') ?? el;
    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      maybe = e.touches.length === 1 && t.clientX < 24 && canGoBack() && !document.querySelector('.dialog, .quick-sheet, .focus-mode, .done-sheet');
      on = false; sx = lx = t.clientX; sy = t.clientY; lt = e.timeStamp; v = 0; dx = 0;
    };
    const moveH = (e: TouchEvent) => {
      if (!maybe) return;
      const t = e.touches[0];
      const ddx = t.clientX - sx, ddy = t.clientY - sy;
      if (!on) {
        if (Math.abs(ddy) > 12 && Math.abs(ddy) > Math.abs(ddx)) { maybe = false; return; }
        if (ddx < 10) return;
        on = true;
      }
      v = (t.clientX - lx) / Math.max(1, e.timeStamp - lt); lx = t.clientX; lt = e.timeStamp;
      dx = Math.max(0, ddx);
      const p = page();
      p.style.transition = 'none';
      p.style.transform = `translate3d(${dx}px,0,0)`;
      p.style.boxShadow = '-12px 0 30px -12px rgba(0,0,0,.25)';
      if (e.cancelable) e.preventDefault();
    };
    const end = () => {
      if (!maybe || !on) { maybe = false; return; }
      maybe = false;
      const p = page();
      const w = window.innerWidth;
      if (dx > w * 0.33 || v > 0.5) {
        p.style.transition = `transform .25s ${IOS_EASE}`;
        p.style.transform = `translate3d(${w}px,0,0)`;
        setTimeout(() => { goBack(); p.style.transition = ''; p.style.transform = ''; p.style.boxShadow = ''; }, 220);
      } else {
        p.style.transition = `transform .35s ${IOS_EASE}`;
        p.style.transform = '';
        setTimeout(() => { p.style.boxShadow = ''; }, 350);
      }
    };
    window.addEventListener('touchstart', start, { passive: true });
    window.addEventListener('touchmove', moveH, { passive: false });
    window.addEventListener('touchend', end);
    window.addEventListener('touchcancel', end);
    return () => {
      window.removeEventListener('touchstart', start);
      window.removeEventListener('touchmove', moveH);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', end);
    };
  }, [target, canGoBack, goBack]);
}
