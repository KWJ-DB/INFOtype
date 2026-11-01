import { useEffect, useState } from 'react';

/** The full-screen "got it" beat: a green check pops in and draws itself, the name rises. Over in under a second. */
export const BURST_MS = 1000;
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
