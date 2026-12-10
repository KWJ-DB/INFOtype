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
      // Ask the public auth endpoint first. An unsigned visitor must reach the login
      // screen even if the private profile endpoint is temporarily unhealthy.
      const early = (window as { __infotypeAuthStatus?: Promise<Response> }).__infotypeAuthStatus;
      (window as { __infotypeAuthStatus?: Promise<Response> }).__infotypeAuthStatus = undefined;

      let status: { authenticated?: boolean; csrfToken?: string } | null = null;
      if (early) {
        const response = await early.catch(() => null);
        if (response?.ok) status = await response.json().catch(() => null);
      }
      if (!status) {
        try {
          status = await get<{ authenticated?: boolean; csrfToken?: string }>('/api/auth/status');
        } catch {
          // Older deployments or a transient status failure: fall back to the session endpoint.
          try {
            const me = await get<Me>('/api/me');
            if (me && typeof me === 'object' && me.id && me.settings) {
              if (typeof me.csrfToken === 'string' && me.csrfToken) setCsrf(me.csrfToken);
              keepMe(me);
              return me;
            }
          } catch (error) {
            if ((error as { status?: number }).status === 401) { keepMe(null); return null; }
            throw error;
          }
          throw new Error('로그인 상태를 확인하지 못했어요. 다시 시도해 주세요.');
        }
      }

      // A successful HTTP response can still contain JSON null (a broken proxy/cache response).
      if (!status || typeof status !== 'object') {
        throw new Error('로그인 상태 응답이 비어 있어요. 다시 시도해 주세요.');
      }
      if (typeof status.csrfToken === 'string' && status.csrfToken) setCsrf(status.csrfToken);
      if (status.authenticated !== true) {
        keepMe(null);
        return null;
      }

      try {
        const me = await get<Me>('/api/me');
        if (!me || typeof me !== 'object' || !me.id || !me.settings) {
          throw new Error('계정 정보를 올바르게 받지 못했어요.');
        }
        if (typeof me.csrfToken === 'string' && me.csrfToken) setCsrf(me.csrfToken);
        keepMe(me);
        return me;
      } catch (error) {
        if ((error as { status?: number }).status === 401) { keepMe(null); return null; }
        // A stale session can exist after an interrupted deployment. Retrying the public
        // status endpoint distinguishes that case from a real server outage.
        try {
          const latest = await get<{ authenticated?: boolean; csrfToken?: string }>('/api/auth/status');
          if (typeof latest.csrfToken === 'string' && latest.csrfToken) setCsrf(latest.csrfToken);
          if (latest.authenticated !== true) { keepMe(null); return null; }
          const retry = await get<Me>('/api/me');
          if (retry && typeof retry === 'object' && retry.id && retry.settings) {
            if (typeof retry.csrfToken === 'string' && retry.csrfToken) setCsrf(retry.csrfToken);
            keepMe(retry);
            return retry;
          }
        } catch (retryError) {
          if ((retryError as { status?: number }).status === 401) { keepMe(null); return null; }
        }
        throw error;
      }
    },
    // the account last seen on this device shows the app at once; the real answer replaces it a moment later
    placeholderData: () => lastMe(),
    staleTime: 60_000,
  });
}
