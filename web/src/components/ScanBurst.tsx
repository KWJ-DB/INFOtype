import { useEffect, useState } from 'react';

/** The full-screen "got it" beat: a ring draws, fills, a check draws with a chime, the name rises. */
export const BURST_MS = 1700;

/** A short bright two-note chime (made here with Web Audio, no sound file). */
let ctx: AudioContext | null = null;
function audio() {
  try { ctx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)(); } catch { return null; }
  return ctx;
}
// iOS only lets sound play after a touch: wake the audio on the first one.
if (typeof window !== 'undefined') {
  const unlock = () => { const a = audio(); if (a && a.state === 'suspended') void a.resume(); const b = a?.createBuffer(1, 1, 22050); if (a && b) { const s = a.createBufferSource(); s.buffer = b; s.connect(a.destination); s.start(0); } };
  window.addEventListener('touchend', unlock, { once: true, passive: true });
  window.addEventListener('pointerdown', unlock, { once: true, passive: true });
}
export function chime(delay = 0) {
  const a = audio();
  if (!a) return;
  if (a.state === 'suspended') void a.resume().catch(() => undefined);
  const t0 = a.currentTime + delay;
  const out = a.createGain();
  out.gain.value = 0.32;
  out.connect(a.destination);
  ([[1318.5, 0], [1760, 0.085]] as const).forEach(([f, at]) => {
    for (const [mult, vol] of [[1, 1], [2, 0.18], [3, 0.06]] as const) {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = 'sine';
      o.frequency.value = f * mult;
      g.gain.setValueAtTime(0, t0 + at);
      g.gain.linearRampToValueAtTime(vol, t0 + at + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.55);
      o.connect(g).connect(out);
      o.start(t0 + at);
      o.stop(t0 + at + 0.6);
    }
  });
}
export function scanBurst(title: string, kind: 'start' | 'done' = 'start') {
  window.dispatchEvent(new CustomEvent('infotype:scan-burst', { detail: { title, kind } }));
}

export function ScanBurstHost() {
  const [shown, setShown] = useState<{ title: string; kind: 'start' | 'done'; n: number } | null>(null);
  useEffect(() => {
    let n = 0;
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail as { title?: string; kind?: 'start' | 'done' } | string;
      const o = typeof d === 'string' ? { title: d } : d;
      setShown({ title: o.title ?? '', kind: o.kind ?? 'start', n: ++n });
      chime(0.66);
    };
    window.addEventListener('infotype:scan-burst', on);
    return () => window.removeEventListener('infotype:scan-burst', on);
  }, []);
  useEffect(() => { if (!shown) return; const t = setTimeout(() => setShown(null), BURST_MS); return () => clearTimeout(t); }, [shown]);
  if (!shown) return null;
  return (
    <div className={`scan-burst is-${shown.kind}`} key={shown.n} role="status" aria-live="polite">
      <div className="scan-burst-core">
        <svg className="sb-ring" viewBox="0 0 120 120" aria-hidden="true"><circle className="sb-fill" cx="60" cy="60" r="52" /><circle className="sb-stroke" cx="60" cy="60" r="54" /></svg>
        <svg className="sb-check" viewBox="0 0 52 52" aria-hidden="true"><path d="M12 27l10 10 18-21" /></svg>
      </div>
      <p>{shown.title}</p>
      <small>{shown.kind === 'done' ? '제출했어요' : '시작해요'}</small>
    </div>
  );
}
