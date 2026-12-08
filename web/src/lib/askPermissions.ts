import { useEffect, useRef } from 'react';
import { enablePush, pushSupported } from './push';

/**
 * The apps ask for everything they need at once, on the first touch (Safari only asks from a touch):
 * notifications (and the push subscription), and the camera where it is used.
 */
export function useAskPermissions(getKey: () => Promise<string>, subscribe: (sub: PushSubscriptionJSON) => Promise<unknown>, camera = false) {
  const key = useRef<string | null>(null);
  const sub = useRef(subscribe);
  sub.current = subscribe;
  useEffect(() => { void getKey().then((k) => { key.current = k; }).catch(() => undefined); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let camAsked = !camera, busy = false;
    // Safari shows one permission sheet per touch: notifications first (asked again on later touches until answered),
    // the camera on the touch after
    const ask = () => {
      if (busy) return;
      const canPush = key.current && pushSupported() && typeof Notification !== 'undefined';
      if (canPush && Notification.permission === 'default') {
        busy = true;
        void enablePush(key.current!, (s) => sub.current(s)).catch(() => undefined).finally(() => { busy = false; });
        return;
      }
      if (canPush && Notification.permission === 'granted') void enablePush(key.current!, (s) => sub.current(s)).catch(() => undefined);
      if (!camAsked && navigator.mediaDevices?.getUserMedia) {
        camAsked = true;
        void navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }).then((st) => st.getTracks().forEach((t) => t.stop())).catch(() => undefined);
      }
      // done once notifications are answered (or cannot be asked here) and the camera was asked
      if ((!canPush || Notification.permission !== 'default') && camAsked && key.current) document.removeEventListener('pointerdown', ask, true);
    };
    document.addEventListener('pointerdown', ask, true);
    return () => document.removeEventListener('pointerdown', ask, true);
  }, [camera]);
}
