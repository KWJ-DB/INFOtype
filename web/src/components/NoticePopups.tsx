import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, X } from 'lucide-react';

export type Notice = { id: string; title: string; body: string; url: string | null; created_at: string };

/**
 * Popups on the open site for what was also sent as a notification (할 일 시간, X, 독서실, 승인 요청 …).
 * New ones are looked for every 30 seconds and when the page comes back; each stays 9 seconds or until tapped.
 */
export function NoticePopups({ load, storeKey, onOpen }: { load: (after: string) => Promise<Notice[]>; storeKey: string; onOpen?: (n: Notice) => void }) {
  const [shown, setShown] = useState<Notice[]>([]);
  const cursor = useRef<string>('');
  useEffect(() => {
    try { cursor.current = localStorage.getItem(storeKey) ?? ''; } catch { cursor.current = ''; }
    // first visit: only what came in the last 10 minutes
    if (!cursor.current) cursor.current = new Date(Date.now() - 10 * 60_000).toISOString();
    let stop = false;
    const tick = async () => {
      if (document.visibilityState !== 'visible') return;
      const got = await load(cursor.current).catch(() => [] as Notice[]);
      // each notice pops up once, whatever the clock says
      let seen: string[] = [];
      try { seen = JSON.parse(localStorage.getItem(`${storeKey}.seen`) || '[]'); } catch { seen = []; }
      const list = got.filter((n) => !seen.includes(n.id));
      if (got.length) { cursor.current = got[got.length - 1].created_at; try { localStorage.setItem(storeKey, cursor.current); } catch { /* storage off */ } }
      try { localStorage.setItem(`${storeKey}.seen`, JSON.stringify([...seen, ...list.map((n) => n.id)].slice(-200))); } catch { /* storage off */ }
      if (stop || !list.length) return;
      setShown((s) => [...s, ...list].slice(-1));
      for (const n of list) window.setTimeout(() => setShown((s) => s.filter((x) => x.id !== n.id)), 9000);
    };
    void tick();
    const t = window.setInterval(() => void tick(), 30_000);
    const vis = () => void tick();
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('infotype:notice-check', vis);
    return () => { stop = true; window.clearInterval(t); document.removeEventListener('visibilitychange', vis); window.removeEventListener('infotype:notice-check', vis); };
  }, [load, storeKey]);
  if (!shown.length) return null;
  return createPortal(
    <div className="np" role="status" aria-live="polite">
      {shown.map((n) => (
        <div key={n.id} className="np-card">
          <button className="np-main" onClick={() => { setShown((s) => s.filter((x) => x.id !== n.id)); onOpen?.(n); }}>
            <span className="np-ico"><Bell size={16} /></span>
            <span className="np-text"><b>{n.title}</b>{n.body && <span>{n.body}</span>}</span>
          </button>
          <button className="np-x" aria-label="닫기" onClick={() => setShown((s) => s.filter((x) => x.id !== n.id))}><X size={15} /></button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
