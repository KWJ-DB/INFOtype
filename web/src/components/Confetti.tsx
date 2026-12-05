import { useEffect, useRef, useState } from 'react';

const COLORS = ['#12a05c', '#5a82f0', '#9bb4ff', '#c9d6fb', '#1e3a8a'];

/** One burst of paper pieces from the given point; removes itself after it falls. */
export function ConfettiBurst({ x, y, onDone }: { x: number; y: number; onDone: () => void }) {
  const pieces = useRef(
    Array.from({ length: 42 }, (_, i) => {
      const a = (-90 + (Math.random() - 0.5) * 150) * (Math.PI / 180);
      const v = 160 + Math.random() * 220;
      return {
        i,
        dx: Math.cos(a) * v,
        dy: Math.sin(a) * v,
        r: (Math.random() - 0.5) * 720,
        c: COLORS[i % COLORS.length],
        w: 5 + Math.random() * 5,
        round: i % 4 === 0,
        delay: Math.random() * 60,
      };
    }),
  ).current;
  useEffect(() => { const t = setTimeout(onDone, 1700); return () => clearTimeout(t); }, [onDone]);
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;
  return (
    <div className="confetti" aria-hidden style={{ left: x, top: y }}>
      {pieces.map((p) => (
        <i
          key={p.i}
          style={{
            '--dx': `${p.dx}px`, '--dy': `${p.dy}px`, '--r': `${p.r}deg`, background: p.c,
            width: p.w, height: p.round ? p.w : p.w * 0.45, borderRadius: p.round ? '50%' : 1, animationDelay: `${p.delay}ms`,
          } as React.CSSProperties}
        />
      ))}
    </div>
  );
}

/** Fires once a day, the moment the last open task of today is ticked (not on page load). */
export function useAllDoneCelebration(today: string, open: number | null, total: number) {
  const prev = useRef<number | null>(null);
  const [burst, setBurst] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const before = prev.current;
    prev.current = open;
    if (open !== 0 || before === null || before === 0 || total === 0) return;
    const key = `infotype.allDone.${today}`;
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, '1'); } catch { /* private mode: still celebrate */ }
    setBurst({ x: window.innerWidth / 2, y: Math.min(window.innerHeight * 0.38, 320) });
  }, [open, total, today]);
  return burst ? <ConfettiBurst x={burst.x} y={burst.y} onDone={() => setBurst(null)} /> : null;
}

/** Small ring for "done of total". */
export function ProgressRing({ done, total, size = 30 }: { done: number; total: number; size?: number }) {
  const r = (size - 4) / 2;
  const c = 2 * Math.PI * r;
  const p = total ? done / total : 0;
  return (
    <svg className={`p-ring ${total && done >= total ? 'is-full' : ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} className="p-ring__track" />
      <circle cx={size / 2} cy={size / 2} r={r} className="p-ring__bar" strokeDasharray={c} strokeDashoffset={c * (1 - p)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      {total > 0 && done >= total && <path d={`M${size * 0.32} ${size * 0.52} l${size * 0.12} ${size * 0.12} l${size * 0.24} -${size * 0.26}`} className="p-ring__check" />}
    </svg>
  );
}
