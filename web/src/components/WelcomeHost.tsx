import { useEffect, useState } from 'react';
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
  if (!w) return null;
  return (
    <div className="login-welcome" key={w.n} role="status" onAnimationEnd={(e) => { if (e.currentTarget === e.target && e.animationName === 'welcome-out') setW(null); }}>
      <div className="login-welcome-card">
        <div className="lw-stage">
          <svg className="lw-ring" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" /></svg>
          <svg className="lw-check" viewBox="0 0 52 52" aria-hidden="true"><path d="M12 27l10 10 18-21" /></svg>
          <div className="lw-photo">{w.avatar ? <img src={w.avatar} alt="" /> : <span>{(w.name || 'IT').slice(0, 1)}</span>}</div>
        </div>
        <h1>{w.name ? `${w.name}님, 어서 와요` : '어서 와요'}</h1><p>로그인했어요</p>
      </div>
    </div>
  );
}
