import { createContext, useContext, useEffect, type ReactNode } from 'react';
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
  useEffect(() => { void renamePasskeys(me); }, [me.id, me.name, me.rpId]);
  // While the app is open, touch the server every few minutes (and when the tab comes back) so the login session does not run out and the server stays awake.
  useEffect(() => {
    const ping = () => { void get('/api/me').catch(() => {}); };
    const timer = setInterval(ping, 4 * 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') ping(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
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

/**
 * Passkeys show a name in the keychain (iCloud Keychain, Google Password Manager). Older ones were made
 * as "infotype-xxxxxxxx"; tell the password manager the account's real name so the entry is renamed.
 * Browsers without the WebAuthn Signal API simply skip this.
 */
async function renamePasskeys(me: Me) {
  const signal = (PublicKeyCredential as unknown as { signalCurrentUserDetails?: (o: { rpId: string; userId: string; name: string; displayName: string }) => Promise<void> }).signalCurrentUserDetails;
  if (!signal || !me.name) return;
  const bytes = new TextEncoder().encode(me.id);
  const userId = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  try {
    await signal.call(PublicKeyCredential, { rpId: me.rpId || location.hostname, userId, name: me.name, displayName: me.name });
  } catch {
    /* not supported here, or no passkey for this site on this device */
  }
}
