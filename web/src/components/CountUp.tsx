import { useEffect, useRef, useState } from 'react';

const reduce = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A number that counts up to its value the first time it appears, then jumps when the value changes.
 * Pure display: no layout or logic change, and it respects reduced motion.
 */
export function CountUp({ value, duration = 480, className }: { value: number; duration?: number; className?: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const started = useRef(false);
  useEffect(() => {
    if (reduce()) { setShown(value); return; }
    const start = performance.now();
    const a = from.current;
    const b = value;
    if (a === b) { setShown(b); return; }
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(Math.round(a + (b - a) * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = b;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  // The very first mount counts from 0; later mounts start from the last shown value.
  if (!started.current) { started.current = true; from.current = 0; }
  // Plain text (no wrapper) so it inherits the number's own style, not label rules for spans.
  return className ? <span className={className}>{shown}</span> : <>{shown}</>;
}
