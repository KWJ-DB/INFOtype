import { useEffect, useState } from 'react';
import { post } from '../lib/api';

/** 집중도: asked when a task (or a book's sitting) ends, to find the hours focus goes best. */
export type FocusInfo = { taskId?: string | null; title: string; startedAt?: string | null; minutes?: number | null };

export function askFocus(info: FocusInfo) {
  window.dispatchEvent(new CustomEvent<FocusInfo>('infotype:focus-ask', { detail: info }));
}

const LEVELS: [number, string][] = [[1, '안 됨'], [2, '조금'], [3, '보통'], [4, '잘 됨'], [5, '아주 잘 됨']];

export function FocusAskHost() {
  const [q, setQ] = useState<FocusInfo | null>(null);
  useEffect(() => {
    const on = (e: Event) => setQ((e as CustomEvent<FocusInfo>).detail);
    window.addEventListener('infotype:focus-ask', on);
    return () => window.removeEventListener('infotype:focus-ask', on);
  }, []);
  useEffect(() => {
    if (!q) return;
    const t = setTimeout(() => setQ(null), 90_000);
    return () => clearTimeout(t);
  }, [q]);
  if (!q) return null;
  const answer = (rating: number) => {
    const body = { task_id: q.taskId ?? null, title: q.title.slice(0, 200), started_at: q.startedAt ?? null, minutes: q.minutes ? Math.max(1, Math.min(600, Math.round(q.minutes))) : null, rating };
    setQ(null);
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
        <div className="kio-pop__go"><button type="button" className="kio-pop__btn is-quiet" onClick={() => setQ(null)}>건너뛰기</button></div>
      </div>
    </div>
  );
}
