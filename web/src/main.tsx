import { WelcomeHost } from './components/WelcomeHost';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import { isNativeApp } from './lib/native';
import { ConfirmProvider, ToastProvider } from './components/ui';
import { App } from './App';
import './styles/app.css';
import './styles/notion.css';
import './styles/stage.css';
import './styles/google.css';
import './styles/show.css';
import './styles/mock-exams.css';
import './styles/omr.css';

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

const tree = (
  <BrowserRouter>
    <ToastProvider>
      <ConfirmProvider>
        <App />
        <WelcomeHost />
      </ConfirmProvider>
    </ToastProvider>
  </BrowserRouter>
);

/*
 * In the iPhone app (a personal device that stays signed in) the last data is kept on the phone, so screens
 * appear at once on the next open and refresh in the background. Browsers (which may be shared, e.g. at a
 * print shop) keep nothing. Who is signed in is never kept: it is always asked fresh.
 */
const persister = isNativeApp
  ? (() => { try { return createSyncStoragePersister({ storage: window.localStorage, key: 'infotype.cache', throttleTime: 2000 }); } catch { return null; } })()
  : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {persister ? (
      <PersistQueryClientProvider
        client={queryClient}
        persistOptions={{
          persister,
          maxAge: 3 * 24 * 3600_000,
          buster: import.meta.env.VITE_BUILD_ID ?? '1',
          dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.status === 'success' && q.queryKey[0] !== 'me' && q.queryKey[0] !== 'material-active' },
        }}
      >
        {tree}
      </PersistQueryClientProvider>
    ) : (
      <QueryClientProvider client={queryClient}>{tree}</QueryClientProvider>
    )}
  </StrictMode>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
}
