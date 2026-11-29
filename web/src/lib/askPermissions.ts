import { useEffect, useRef } from 'react';
import { enablePush, pushSupported } from './push';

/**
 * The apps ask for everything they need at once, on the first touch (Safari only asks from a touch):
 * notifications (and the push subscription), and the camera where it is used.
 */
export function useAskPermissions(getKey: () => Promise<string>, subscribe: (sub: PushSubscriptionJSON) => Promise<unknown>, camera = false) {
  const key = useRef<string | null>(null);
  const asked = useRef(false);
  const sub = useRef(subscribe);
  sub.current = subscribe;
  useEffect(() => { void getKey().then((k) => { key.current = k; }).catch(() => undefined); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const ask = () => {
      if (asked.current) return;
      asked.current = true;
      document.removeEventListener('pointerdown', ask, true);
      if (key.current && pushSupported() && typeof Notification !== 'undefined' && Notification.permission !== 'denied') {
        void enablePush(key.current, (s) => sub.current(s)).catch(() => undefined);
      }
      if (camera && navigator.mediaDevices?.getUserMedia) {
        void navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }).then((st) => st.getTracks().forEach((t) => t.stop())).catch(() => undefined);
      }
    };
    document.addEventListener('pointerdown', ask, true);
    return () => document.removeEventListener('pointerdown', ask, true);
  }, [camera]);
}
