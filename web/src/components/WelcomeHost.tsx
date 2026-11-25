import { useEffect, useState } from 'react';
import { PopGlyph } from './ScanBurst';
import { get } from '../lib/api';
import { chime, syncCustomSound } from './ScanBurst';

/** Shown right after the passkey is accepted. Mounted once, outside the sign-in / app switch, so it plays exactly once. */
export function showWelcome(name: string, avatar?: string | null) {
  window.dispatchEvent(new CustomEvent('infotype:welcome', { detail: { name, avatar } }));
}

export function WelcomeHost() {
  const [w, setW] = useState<{ name: string; avatar: string | null; n: number } | null>(null);
  useEffect(() => {
    let n = 0;
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail as { name?: string; avatar?: string | null };
      const id = ++n;
      setW({ name: d.name ?? '', avatar: d.avatar ?? null, n: id });
      // The account's own sound (Settings), fetched first on a device that has not cached it yet.
      const t0 = Date.now();
      void syncCustomSound().finally(() => chime(Math.max(0, 0.5 - (Date.now() - t0) / 1000)));
      if (!d.avatar || !d.name) {
        void get<{ name?: string; avatarData?: string | null }>('/api/me').then((me) => setW((cur) => (cur && cur.n === id ? { ...cur, name: cur.name || me.name || '', avatar: cur.avatar || me.avatarData || null } : cur))).catch(() => undefined);
      }
    };
    window.addEventListener('infotype:welcome', on);
    return () => window.removeEventListener('infotype:welcome', on);
  }, []);
  // gone on its own after a moment
  useEffect(() => { if (!w) return; const t = setTimeout(() => setW(null), 2400); return () => clearTimeout(t); }, [w?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!w) return null;
  return (
    <div className="done-pop is-login" key={w.n} role="status" onClick={() => setW(null)}>
      <div className="done-pop__card">
        <PopGlyph kind="login" />
        <b className="done-pop__label">{w.name ? `${w.name}님, 어서 와요` : '어서 와요'}</b>
        <p className="done-pop__title">패스키로 로그인했어요</p>
      </div>
    </div>
  );
}
