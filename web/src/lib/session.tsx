import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, setCsrf } from './api';
import type { Me, Settings } from './types';
import { setDayReset } from './format';
import { LiveSync } from '../components/LiveSync';

type SessionValue = { me: Me; settings: Settings; refresh: () => Promise<unknown> };
const Ctx = createContext<SessionValue | null>(null);

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside provider');
  return v;
}

export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  const qc = useQueryClient();
  setDayReset(me.settings.dayResetHour ?? 4);
  // While the app is open, touch the server every few minutes (and when the tab comes back) so the login session does not run out and the server stays awake.
  useEffect(() => {
    const ping = () => { void get('/api/me').catch(() => {}); };
    const timer = setInterval(ping, 4 * 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') ping(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  return <Ctx.Provider value={{ me, settings: me.settings, refresh: () => qc.invalidateQueries({ queryKey: ['me'] }) }}><LiveSync />{children}</Ctx.Provider>;
}

const ME_KEY = 'infotype.me-last';
function keepMe(me: Me | null) {
  try { if (me) { const { csrfToken: _c, ...rest } = me as Me & { csrfToken?: string }; void _c; localStorage.setItem(ME_KEY, JSON.stringify(rest)); } else localStorage.removeItem(ME_KEY); } catch { /* storage off */ }
}
function lastMe(): Me | undefined {
  try { const v = localStorage.getItem(ME_KEY); return v ? (JSON.parse(v) as Me) : undefined; } catch { return undefined; }
}
export function useMeQuery() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      // The page already asked while it was loading (wake.js): use that answer once.
      const early = (window as { __infotypeMe?: Promise<Response> }).__infotypeMe;
      (window as { __infotypeMe?: Promise<Response> }).__infotypeMe = undefined;
      if (early) {
        const r = await early.catch(() => null);
        if (r?.status === 401) { keepMe(null); return null; }
        if (r?.ok) {
          const me = (await r.json().catch(() => null)) as Me | null;
          if (me?.csrfToken) { setCsrf(me.csrfToken); keepMe(me); return me; }
        }
      }
      try {
        const me = await get<Me>('/api/me');
        setCsrf(me.csrfToken);
        keepMe(me);
        return me;
      } catch (error) {
        if ((error as { status?: number }).status === 401) { keepMe(null); return null; }
        throw error;
      }
    },
    // the account last seen on this device shows the app at once; the real answer replaces it a moment later
    placeholderData: () => lastMe(),
    staleTime: 60_000,
  });
}
