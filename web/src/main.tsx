import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmProvider, ToastProvider } from './components/ui';
import { App } from './App';
import './styles/app.css';
import './styles/notion.css';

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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
}
