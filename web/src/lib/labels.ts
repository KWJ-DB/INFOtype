import { useQuery } from '@tanstack/react-query';
import { get } from './api';

/**
 * Labels hold a web address, not just the code: the phone's own Camera app can read it, and tapping it opens
 * the quick-scan page on that item and starts it (no app, no sign-in; the secret link is the key).
 * Scanners inside the site read either form.
 */
export function labelUrl(token: string, code: string) {
  return `${window.location.origin}/s/${token}?c=${encodeURIComponent(code)}`;
}

/** What a scan means: a label address gives its code; anything else is the code itself. */
export function codeFromScan(text: string) {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) {
    try { const c = new URL(t).searchParams.get('c'); if (c) return c; } catch { /* not a URL after all */ }
  }
  return t;
}

/** The quick-scan link's key, for printing labels as addresses (undefined until loaded or when signed out). */
export function useScanToken() {
  const { data } = useQuery({ queryKey: ['calendar-feed'], queryFn: () => get<{ url: string }>('/api/calendar/feed'), staleTime: 600_000, retry: false });
  return data?.url.match(/feed\/([^/.]+)\.ics/)?.[1];
}
