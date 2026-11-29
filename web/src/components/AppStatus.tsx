import { useEffect, useState } from 'react';

/** Offline: what is on screen is the last copy, saving waits. */
export function useOnline() {
  const [on, setOn] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOn(true), down = () => setOn(false);
    window.addEventListener('online', up); window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  return on;
}

/** The site was updated since this page was opened. */
function useNewVersion() {
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    const mine = [...document.scripts].map((x) => x.src).find((x) => /\/assets\/index-/.test(x)) ?? '';
    if (!mine) return;
    const check = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      void fetch('/', { cache: 'no-store' }).then((r) => r.text()).then((html) => {
        const now = html.match(/\/assets\/index-[^"']+\.js/)?.[0];
        if (now && !mine.endsWith(now)) setFresh(true);
      }).catch(() => undefined);
    };
    const t = setInterval(check, 10 * 60_000);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', check); };
  }, []);
  return fresh;
}

/** One bar at the top for the states every screen shares: offline, and a new version. */
export function AppStatus({ update = true }: { update?: boolean }) {
  const online = useOnline();
  const fresh = useNewVersion();
  if (!online) return <div className="app-status is-offline" role="status">인터넷 연결이 끊겼어요</div>;
  if (update && fresh) return (
    <div className="app-status" role="status">
      <span>새 버전이 있어요</span>
      <button type="button" onClick={() => window.location.reload()}>업데이트</button>
    </div>
  );
  return null;
}
