import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, setCsrf } from './api';
import type { Me, Settings } from './types';
import { setDayReset } from './format';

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
  return <Ctx.Provider value={{ me, settings: me.settings, refresh: () => qc.invalidateQueries({ queryKey: ['me'] }) }}>{children}</Ctx.Provider>;
}

export function useMeQuery() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const me = await get<Me>('/api/me');
        setCsrf(me.csrfToken);
        return me;
      } catch (error) {
        if ((error as { status?: number }).status === 401) return null;
        throw error;
      }
    },
    staleTime: 60_000,
  });
}
