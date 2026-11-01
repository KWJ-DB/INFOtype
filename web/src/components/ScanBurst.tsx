import { useEffect, useState } from 'react';

/** A full-screen "got it" moment after a label is read: rings spread, a check draws itself, the item's name rises. */
export function scanBurst(title: string) {
  window.dispatchEvent(new CustomEvent('infotype:scan-burst', { detail: title }));
}

export function ScanBurstHost() {
  const [shown, setShown] = useState<{ title: string; n: number } | null>(null);
  useEffect(() => {
    let n = 0;
    const on = (e: Event) => { setShown({ title: String((e as CustomEvent).detail || ''), n: ++n }); };
    window.addEventListener('infotype:scan-burst', on);
    return () => window.removeEventListener('infotype:scan-burst', on);
  }, []);
  useEffect(() => { if (!shown) return; const t = setTimeout(() => setShown(null), 1700); return () => clearTimeout(t); }, [shown]);
  if (!shown) return null;
  return (
    <div className="scan-burst" key={shown.n} role="status" aria-live="polite">
      <div className="scan-burst-core">
        <i /><i /><i />
        <svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23" /><path d="M15 27l8 8 15-17" /></svg>
      </div>
      <p>{shown.title}</p>
      <small>시작했어요</small>
    </div>
  );
}
