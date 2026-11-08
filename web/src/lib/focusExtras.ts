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

export function useNoise() {
  const ctx = useRef<AudioContext | null>(null);
  const node = useRef<AudioBufferSourceNode | null>(null);
  const [kind, setKind] = useState<'' | 'rain' | 'brown'>('');
  const stop = () => { try { node.current?.stop(); } catch { /* ignore */ } node.current = null; };
  const play = (k: '' | 'rain' | 'brown') => {
    stop();
    setKind(k);
    if (!k) return;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx.current ??= new AC();
    const c = ctx.current;
    void c.resume();
    const len = c.sampleRate * 4;
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = k === 'brown' ? (last + 0.02 * w) / 1.02 : last * 0.6 + w * 0.4;
      d[i] = last * (k === 'brown' ? 3.2 : 0.5);
    }
    const src = c.createBufferSource();
    src.buffer = buf; src.loop = true;
    const f = c.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = k === 'brown' ? 900 : 4200;
    const g = c.createGain(); g.gain.value = 0.35;
    src.connect(f).connect(g).connect(c.destination);
    src.start();
    node.current = src;
  };
  useEffect(() => () => stop(), []);
  return { kind, play };
}

export const focusScore = (elapsedSec: number, awaySec: number) => (elapsedSec < 60 ? null : Math.max(0, Math.min(100, Math.round((1 - awaySec / elapsedSec) * 100))));
