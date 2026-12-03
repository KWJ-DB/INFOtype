import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Cross-device updates: the API sends a tiny per-user event when a save succeeds.
 * Invalidate only active queries and coalesce bursts from multi-row saves.
 */
export function LiveSync() {
  const qc = useQueryClient();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    let source: EventSource | null = null;
    let disposed = false;
    const refresh = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        if (!disposed && !document.hidden) void qc.invalidateQueries({
          predicate: (query) => query.getObserversCount() > 0 && Date.now() - query.state.dataUpdatedAt > 2500,
          refetchType: 'active',
        });
      }, 180);
    };
    const connect = () => {
      if (disposed || document.hidden) return;
      source?.close();
      source = new EventSource('/api/live', { withCredentials: true });
      source.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as { type?: string };
          if (data.type === 'changed') refresh();
        } catch { /* ignore malformed events */ }
      };
    };
    connect();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refresh();
        if (!source || source.readyState === EventSource.CLOSED) connect();
      } else source?.close();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refresh);
      source?.close();
    };
  }, [qc]);
  return null;
}
