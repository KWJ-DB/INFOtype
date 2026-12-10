import { WelcomeHost } from './components/WelcomeHost';
import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import { installDirectApi } from './lib/direct';
import { ConfirmProvider, ToastProvider } from './components/ui';
import { App } from './App';
import { SkulletProvider } from 'skullet/react';
import './styles/app.css';
import './styles/notion.css';
import './styles/stage.css';
import './styles/google.css';
import './styles/show.css';
import './styles/mock-exams.css';
import './styles/omr.css';
import './styles/kiosk-gl.css';
import './styles/apps-gl.css';

class AppRenderBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: Error) {
    return { message: error?.message || '화면을 표시하는 중 오류가 발생했어요.' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[INFOtype render error]', error, info.componentStack);
  }

  render() {
    if (this.state.message) {
      return (
        <main className="page" role="alert" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24 }}>
          <section className="stack" style={{ width: '100%', maxWidth: 480 }}>
            <h1>화면을 불러오지 못했어요</h1>
            <p className="muted">로그인과 저장된 자료는 삭제되지 않았어요. 다시 불러오거나 오류 내용을 확인해 주세요.</p>
            <details>
              <summary>오류 내용</summary>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{this.state.message}</pre>
            </details>
            <button className="btn btn-primary btn-block" type="button" onClick={() => window.location.reload()}>
              다시 불러오기
            </button>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}

installDirectApi();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, error) => count < 2 && ![400, 401, 403, 404].includes((error as { status?: number }).status ?? 0),
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      // Do not poll every query globally. Explicitly opt time-sensitive widgets into polling;
      // otherwise playback/auth-protected routes can retrigger requests in the background.
      // Data stays fresh for a minute: moving between screens shows it at once; saves refresh what they change.
      staleTime: 60_000,
      gcTime: 30 * 60_000,
    },
  },
});

/*
 * 가만히 둬도 최신으로: every 2 minutes (only while the page is visible, nothing is being typed and no dialog is
 * open) the queries on screen refetch quietly. Every 10 minutes it also checks for a newly published version and,
 * when the page is idle the same way, reloads into it.
 */
const idle = () => {
  if (document.hidden) return false;
  const el = document.activeElement as HTMLElement | null;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return false;
  return !document.querySelector('[role="dialog"], .dialog, .scan-burst, .focus-mode');
};
// Refresh active screens less aggressively; saves and live events still invalidate immediately.
window.setInterval(() => { if (idle()) void queryClient.refetchQueries({ type: 'active', stale: true }); }, 300_000);
const myBuild = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute('src') ?? '';
window.setInterval(async () => {
  if (!myBuild || !idle()) return;
  try {
    const html = await fetch('/', { cache: 'no-store', credentials: 'same-origin' }).then((r) => (r.ok ? r.text() : ''));
    const latest = /<script[^>]+type="module"[^>]+src="([^"]*\/assets\/[^"]+)"/.exec(html)?.[1];
    if (latest && latest !== myBuild && idle()) window.location.reload();
  } catch { /* offline: try again later */ }
}, 600_000);

/* Opened in Safari from the Home Screen app to print (?print=1): print once the screen's data has loaded. */
if (new URLSearchParams(window.location.search).get('print') === '1') {
  const url = new URL(window.location.href);
  url.searchParams.delete('print');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  let waited = 0;
  const tryPrint = () => {
    waited += 500;
    if ((queryClient.isFetching() > 0 || document.querySelector('.skeleton')) && waited < 12_000) { window.setTimeout(tryPrint, 500); return; }
    window.setTimeout(() => window.print(), 400);
  };
  window.setTimeout(tryPrint, 1500);
}

/*
 * After a new version is published, a page opened earlier still asks for the old version's code files,
 * which no longer exist (the server answers with the page itself: "text/html is not a valid JavaScript").
 * Reload once to get the new version instead of showing an error. At most once a minute, so it cannot loop.
 */
function reloadForNewVersion() {
  try {
    const last = Number(sessionStorage.getItem('infotype.reloadedAt') || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem('infotype.reloadedAt', String(Date.now()));
  } catch { /* no storage: still reload */ }
  window.location.reload();
  return true;
}
window.addEventListener('vite:preloadError', (event) => { if (reloadForNewVersion()) event.preventDefault(); });
window.addEventListener('unhandledrejection', (event) => {
  const msg = String((event.reason as Error)?.message ?? event.reason ?? '');
  if (/valid JavaScript MIME type|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(msg)) reloadForNewVersion();
});
(window as { __infotypeReload?: () => boolean }).__infotypeReload = reloadForNewVersion;

// Signing out (or switching account) empties what is kept.
window.addEventListener('infotype:signed-out', () => queryClient.clear());

const tree0 = (
  <BrowserRouter>
    <ToastProvider>
      <ConfirmProvider>
        <App />
        <WelcomeHost />
      </ConfirmProvider>
    </ToastProvider>
  </BrowserRouter>
);
// 불러오는 동안: 화면 모양 그대로 반짝이는 자리표시 (skullet), 사이트 색에 맞춰서.
const tree = (
  <SkulletProvider mode="system" reveal="together" theme={{ animation: 'shimmer', speed: 'fast', radius: '6px', light: { base: 'rgba(120,120,128,.12)', highlight: 'rgba(255,255,255,.55)' }, dark: { base: 'rgba(255,255,255,.07)', highlight: 'rgba(255,255,255,.14)' } }}>
    {tree0}
  </SkulletProvider>
);

/*
 * In the iPhone app (a personal device that stays signed in) the last data is kept on the phone, so screens
 * appear at once on the next open and refresh in the background. Browsers (which may be shared, e.g. at a
 * print shop) keep nothing. Who is signed in is never kept: it is always asked fresh.
 */
// The last data is kept on this device (the student's own iPad and phone) so every screen shows at once and
// refreshes behind; signing out on purpose clears it.
const persister = (() => { try { return createSyncStoragePersister({ storage: window.localStorage, key: 'infotype.cache', throttleTime: 2000 }); } catch { return null; } })();

// No pinch zoom (Safari ignores user-scalable=no, so the gesture itself is stopped).
for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

if (!(window as { __infotypeFeed?: boolean }).__infotypeFeed) createRoot(document.getElementById('root')!).render(
  <AppRenderBoundary>
    <StrictMode>
      {persister ? (
      <PersistQueryClientProvider
        client={queryClient}
        persistOptions={{
          persister,
          maxAge: 3 * 24 * 3600_000,
          // kept across new versions (a new version every few hours must not mean a slow open each time); bump to drop it
          buster: 'keep-2',
          dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.status === 'success' && q.queryKey[0] !== 'me' && q.queryKey[0] !== 'auth-status' && q.queryKey[0] !== 'material-active' },
        }}
      >
        {tree}
      </PersistQueryClientProvider>
      ) : (
        <QueryClientProvider client={queryClient}>{tree}</QueryClientProvider>
      )}
    </StrictMode>
  </AppRenderBoundary>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // old caching workers go; the push worker (/sw.js, notifications only) stays
  navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => { if (!(r.active?.scriptURL ?? r.installing?.scriptURL ?? '').endsWith('/sw.js')) void r.unregister(); }));
}

// keeps the built files on the device (see sw.js), so the home-screen apps open without downloading them again
if ('serviceWorker' in navigator) window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined); });

// the first screen's own code is asked for at once, alongside the app (not after it has started)
{
  const p = window.location.pathname;
  if (p === '/' || p === '/today') { void import('./components/Shell'); void import('./pages/Today'); }
  else if (/^\/(s|k)\//.test(p) || p === '/s') void import('./pages/StudentApp');
  else if (p.startsWith('/parent/')) void import('./pages/Parent');
  else if (p === '/kiosk' || p.startsWith('/k/')) void import('./pages/Kiosk');
}
