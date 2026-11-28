/**
 * Web push for this browser: the student (signed in) or a parent (by the 학부모 link).
 * iPhone and iPad deliver it only to a site added to the home screen.
 */
import { post } from './api';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function keyBytes(b64: string) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Whether this browser already gets them. */
export async function pushOn() {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return Boolean(await reg?.pushManager.getSubscription());
}

/**
 * Turn notifications on. `send` keeps the subscription on the server.
 * Errors come back as a sentence to show.
 */
export async function enablePush(key: string, send: (sub: PushSubscriptionJSON) => Promise<unknown>): Promise<string | null> {
  if (!pushSupported()) return isApple() && !standalone() ? '공유 버튼에서 홈 화면에 추가한 뒤 그 앱에서 켜 주세요.' : '이 브라우저는 알림을 받을 수 없어요.';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return '알림이 허용되지 않았어요. 설정에서 알림을 허용해 주세요.';
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await send(sub.toJSON());
  return null;
}

export async function disablePush(send: (endpoint: string) => Promise<unknown>) {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await send(sub.endpoint).catch(() => undefined);
  await sub.unsubscribe();
}

/** The student's own subscription. */
export const studentPush = {
  on: (key: string) => enablePush(key, (sub) => post('/api/push/subscribe', sub)),
  off: () => disablePush((endpoint) => post('/api/push/unsubscribe', { endpoint })),
};
