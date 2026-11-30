import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get } from '../lib/api';

/**
 * 엄마 승인: while a plan change waits, its state is asked for every few seconds; the moment it is decided,
 * everything on screen is fetched again (so an approved change shows at once).
 */
export function PlanWatch() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['plan-req-state'],
    queryFn: () => get<{ state: string; pending: number }>('/api/plan-requests/state'),
    refetchInterval: (query) => ((query.state.data?.pending ?? 0) > 0 ? 3000 : 60_000),
    retry: false,
  });
  useEffect(() => { const on = () => void q.refetch(); window.addEventListener('infotype:plan-pending', on); return () => window.removeEventListener('infotype:plan-pending', on); }, [q]);
  const last = useRef<string | null>(null);
  useEffect(() => {
    const st = q.data?.state;
    if (st == null) return;
    if (last.current != null && last.current !== st) void qc.invalidateQueries({ predicate: (x) => x.queryKey[0] !== 'plan-req-state' });
    last.current = st;
  }, [q.data?.state, qc]);
  return null;
}
