import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Cross-device updates: use per-isolate SSE where available and a small durable
 * sequence check so saves also reach screens connected to a different Worker isolate.
 * Invalidate only active queries and coalesce bursts from multi-row saves.
 */
export function LiveSync() {
  const qc = useQueryClient();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    let source: EventSource | null = null;
    let disposed = false;
    let lastSequence: number | null = null;
    let pollTimer: number | undefined;

    const refresh = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        if (!disposed && !document.hidden) void qc.invalidateQueries({
          predicate: (query) => query.getObserversCount() > 0 && Date.now() - query.state.dataUpdatedAt > 2500,
          refetchType: 'active',
        });
      }, 180);
    };

    const pollState = async () => {
      if (disposed || document.hidden) return;
      try {
        const response = await fetch('/api/live/state', {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) return;
        const data = await response.json() as { sequence?: number | string };
        const next = Number(data.sequence ?? 0);
        if (lastSequence !== null && next !== lastSequence) refresh();
        lastSequence = next;
      } catch {
        // SSE and ordinary query refetching remain available while the cursor endpoint recovers.
      }
    };

    const connect = () => {
      if (disposed || document.hidden) return;
      source?.close();
      source = new EventSource('/api/live', { withCredentials: true });
      source.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as { type?: string; sequence?: number };
          if (data.type === 'changed') {
            if (typeof data.sequence === 'number') lastSequence = data.sequence;
            refresh();
          }
        } catch { /* ignore malformed events */ }
      };
    };

    connect();
    void pollState();
    pollTimer = window.setInterval(() => { void pollState(); }, 15_000);

    const onFocus = () => { refresh(); void pollState(); };

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refresh();
        connect();
        void pollState();
      } else source?.close();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      disposed = true;
      window.clearTimeout(timer.current);
      if (pollTimer !== undefined) window.clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      source?.close();
    };
  }, [qc]);
  return null;
}
