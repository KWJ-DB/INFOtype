import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import type { Active } from '../pages/materials-common';
import { FocusMode } from './FocusMode';

const KEY = 'infotype.padTimer';
/** An iPad (or another big touch screen) shows the timer by itself; any device can turn it on or off. */
export function padTimerOn(): boolean {
  try {
    const v = localStorage.getItem(KEY);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch { /* no storage */ }
  const ipad = /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return ipad || (navigator.maxTouchPoints > 1 && Math.min(window.screen.width, window.screen.height) >= 700);
}
export function setPadTimer(on: boolean) {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* ignore */ }
  window.dispatchEvent(new Event('infotype:pad-timer'));
}

/**
 * 패드 타이머: with the site open on any screen, a sitting started elsewhere (the phone's camera on a label)
 * opens the big timer here within a few seconds. Closing it hides it for that sitting; finishing goes to the scan page.
 */
export function PadTimerHost() {
  const [on, setOn] = useState(padTimerOn);
  useEffect(() => { const f = () => setOn(padTimerOn()); window.addEventListener('infotype:pad-timer', f); return () => window.removeEventListener('infotype:pad-timer', f); }, []);
  const navigate = useNavigate();
  const { data: active } = useQuery({
    queryKey: ['material-active'],
    queryFn: () => get<Active | null>('/api/materials/active'),
    enabled: on,
    refetchInterval: on ? 3000 : false,
    refetchIntervalInBackground: false,
  });
  const [hidden, setHidden] = useState<string | null>(null);
  useEffect(() => { if (!active) setHidden(null); }, [active]);
  if (!on || !active || hidden === active.id || window.location.pathname === '/scan') return null;
  return (
    <FocusMode
      title={active.title}
      startedAt={active.started_at}
      onClose={() => setHidden(active.id)}
      onFinish={() => { setHidden(active.id); navigate('/scan'); }}
    />
  );
}
