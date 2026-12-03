import { useEffect, useRef, useState } from 'react';
import { post } from '../lib/api';

/** 집중도: asked when a task (or a book's sitting) ends, to find the hours focus goes best. */
export type FocusInfo = { taskId?: string | null; title: string; startedAt?: string | null; minutes?: number | null };

export function askFocus(info: FocusInfo) {
  window.dispatchEvent(new CustomEvent<FocusInfo>('infotype:focus-ask', { detail: info }));
}

const LEVELS: [number, string][] = [[1, '안 됨'], [2, '조금'], [3, '보통'], [4, '잘 됨'], [5, '아주 잘 됨']];

// A task is rated once per task ID, even if two kiosk completion paths report different start timestamps.
const focusKey = (info: FocusInfo) => info.taskId
  ? `infotype.focus-asked:task:${info.taskId}`
  : `infotype.focus-asked:session:${info.startedAt || info.title.trim()}`;

export function FocusAskHost() {
  const [q, setQ] = useState<FocusInfo | null>(null);
  const seen = useRef<Set<string>>(new Set());
  const activeKey = useRef<string | null>(null);
  function finish() {
    const key = activeKey.current;
    if (key) { try { localStorage.setItem(key, '1'); } catch { /* storage off */ } }
    activeKey.current = null;
    setQ(null);
  }
  useEffect(() => {
    const on = (e: Event) => {
      const info = (e as CustomEvent<FocusInfo>).detail;
      const key = focusKey(info);
      try { if (localStorage.getItem(key) === '1') return; } catch { /* storage off */ }
      if (seen.current.has(key) || activeKey.current === key) return;
      seen.current.add(key);
      activeKey.current = key;
      setQ(info);
    };
    window.addEventListener('infotype:focus-ask', on);
    return () => window.removeEventListener('infotype:focus-ask', on);
  }, []);
  useEffect(() => {
    if (!q) return;
    const t = setTimeout(() => {
      const key = activeKey.current;
      if (key) { try { localStorage.setItem(key, '1'); } catch { /* storage off */ } }
      activeKey.current = null;
      setQ(null);
    }, 90_000);
    return () => clearTimeout(t);
  }, [q]);
  if (!q) return null;
  const answer = (rating: number) => {
    const body = { task_id: q.taskId ?? null, title: q.title.slice(0, 200), started_at: q.startedAt ?? null, minutes: q.minutes ? Math.max(1, Math.min(600, Math.round(q.minutes))) : null, rating };
    finish();
    void post('/api/focus', body).catch(() => undefined);
  };
  return (
    <div className="kio-pop focus-ask" role="alertdialog" aria-modal="true" aria-label="집중도">
      <div className="kio-pop__card">
        <span className="kio-pop__time">{q.title}</span>
        <h2>집중 어땠어요?</h2>
        <div className="focus-ask__row" role="group" aria-label="집중도">
          {LEVELS.map(([n, label]) => (
            <button key={n} type="button" className={`focus-ask__b is-${n}`} onClick={() => answer(n)}>
              <span className="focus-ask__dots" aria-hidden="true">{Array.from({ length: 5 }, (_, i) => <i key={i} className={i < n ? 'on' : ''} />)}</span>
              {label}
            </button>
          ))}
        </div>
        <div className="kio-pop__go"><button type="button" className="kio-pop__btn is-quiet" onClick={finish}>건너뛰기</button></div>
      </div>
    </div>
  );
}
