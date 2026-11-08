import { useEffect, useRef, useState } from 'react';

type OrientationCtor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };

export function useFlipFocus(enabled: boolean) {
  const [flipped, setFlipped] = useState(false);
  const [pickups, setPickups] = useState(0);
  const [on, setOn] = useState(false);
  const was = useRef(false);
  useEffect(() => {
    if (!enabled || !on) return;
    const onOri = (e: DeviceOrientationEvent) => {
      const b = e.beta ?? 0;
      const down = Math.abs(b) > 150;
      if (down !== was.current) {
        if (was.current && !down) { setPickups((n) => n + 1); navigator.vibrate?.([120, 80, 120]); }
        was.current = down;
        setFlipped(down);
      }
    };
    window.addEventListener('deviceorientation', onOri);
    return () => window.removeEventListener('deviceorientation', onOri);
  }, [enabled, on]);
  const start = async () => {
    const C = (window as unknown as { DeviceOrientationEvent?: OrientationCtor }).DeviceOrientationEvent;
    if (C?.requestPermission) {
      try { if ((await C.requestPermission()) !== 'granted') return false; } catch { return false; }
    }
    setOn(true);
    return true;
  };
  return { on, flipped, pickups, start, stop: () => { setOn(false); setFlipped(false); was.current = false; } };
}

export function useDistraction() {
  const [awaySec, setAwaySec] = useState(0);
  const hiddenAt = useRef<number | null>(null);
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') hiddenAt.current = Date.now();
      else if (hiddenAt.current) { const d = Math.round((Date.now() - hiddenAt.current) / 1000); hiddenAt.current = null; if (d > 3) setAwaySec((s) => s + d); }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  return { awaySec, addAway: (s: number) => setAwaySec((v) => v + s) };
}

export const focusScore = (elapsedSec: number, awaySec: number) => (elapsedSec < 60 ? null : Math.max(0, Math.min(100, Math.round((1 - awaySec / elapsedSec) * 100))));
