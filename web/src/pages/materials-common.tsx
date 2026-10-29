import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { Dialog, Field, useAction } from '../components/ui';

/*
 * What every screen needs from 자료함 (the running-sitting bar and its finish dialog, and the shared types),
 * kept apart so the 자료함 page itself loads only when opened.
 */

export type Kind = 'print' | 'book' | 'other';
export type Status = 'new' | 'doing' | 'done' | 'filed';
export type Material = {
  id: string; kind: Kind; code: string; title: string; subject: string; isbn: string; author: string; publisher: string;
  cover_url: string; received_on: string | null; status: Status; location: string; pages_total: number | null; pages_done: number | null;
  lent_to: string; note: string; created_at: string; updated_at?: string; alt_codes?: string[]; page_text?: string; progress_unit?: Unit;
};
/** Books are followed by page (p.120) or by 회차 (3회): 모의고사, 회차별 문제집. */
export type Unit = 'page' | 'round';
export const byRound = (m: { progress_unit?: Unit }) => m.progress_unit === 'round';
/** "p.120" or "3회". */
export const at = (m: { progress_unit?: Unit }, n: number | null | undefined) => (byRound(m) ? `${n ?? 0}회` : `p.${n ?? 0}`);
export const unitWord = (m: { progress_unit?: Unit }) => (byRound(m) ? '회' : '쪽');
/** Where the next sitting begins: the page reached, or the next 회차. */
export const startLabel = (m: { progress_unit?: Unit; pages_done: number | null }) => (byRound(m) ? `${(m.pages_done ?? 0) + 1}회 시작` : `p.${m.pages_done ?? 0}부터 시작`);
/** "p.10→24" or "3회→5회". */
export const span = (m: { progress_unit?: Unit }, from: number | null, to: number | null) => (from != null && to != null ? (byRound(m) ? `${from}회→${to}회` : `p.${from}→${to}`) : '');

export type Sitting = { id: string; started_at: string; ended_at: string | null; page_from: number | null; page_to: number | null; minutes: number | null };

export type Active = Sitting & { material_id: string; title: string; code: string; kind: Kind; subject: string; pages_total: number | null; pages_done: number | null; progress_unit?: Unit };

/** The sitting in progress, on every screen: a running clock and the button to finish it. */
export function ActiveSittingBar() {
  const onScanPage = useLocation().pathname === '/scan';
  const { data: active } = useQuery({ queryKey: ['material-active'], queryFn: () => get<Active | null>('/api/materials/active'), refetchInterval: 120_000 });
  const [now, setNow] = useState(Date.now());
  const [finishing, setFinishing] = useState(false);
  useEffect(() => { if (!active) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [active]);
  if (!active || onScanPage) return null;
  const sec = Math.max(0, Math.floor((now - Date.parse(active.started_at)) / 1000));
  const clock = `${Math.floor(sec / 3600) ? `${Math.floor(sec / 3600)}:` : ''}${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  return (
    <>
      <div className="sitting-bar" role="status">
        <span className="sitting-dot" />
        <span className="sitting-title">{active.title}{active.kind === 'book' && active.page_from != null ? (byRound(active) ? ` · ${active.page_from + 1}회` : ` · p.${active.page_from}~`) : ''}</span>
        <b className="sitting-clock">{clock}</b>
        <button className="btn btn-sm btn-primary" onClick={() => setFinishing(true)}>끝내기</button>
      </div>
      {finishing && <FinishDialog active={active} minutes={Math.round(sec / 60)} onClose={() => setFinishing(false)} />}
    </>
  );
}

export function FinishDialog({ active, minutes, onClose }: { active: Active; minutes: number; onClose: () => void }) {
  const run = useAction();
  const qc = useQueryClient();
  const isBook = active.kind === 'book';
  const [page, setPage] = useState<number>((active.page_from ?? active.pages_done ?? 0) + (byRound(active) ? 1 : 0));
  async function finish(body: { page_to?: number; done?: boolean }) {
    const r = await run(() => post<{ minutes: number; done: boolean }>(`/api/materials/sessions/${active.id}/finish`, body), `${minutes}분 기록했어요.`);
    if (r) {
      for (const k of ['material-active', 'materials', 'study', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
      onClose();
    }
  }
  return (
    <Dialog title={`${active.title} 끝내기`} onClose={onClose}>
      <div className="stack">
        <p className="muted small">{minutes}분 했어요. 공부 기록에도 들어가요.</p>
        {isBook ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void finish({ page_to: page }); }}>
            <Field label={byRound(active) ? `몇 회까지 했어요? (${active.page_from ?? 0}회까지 했었어요)` : `어디까지 했어요? (p.${active.page_from ?? 0}에서 시작)`}>
              <input className="input" type="number" inputMode="numeric" min={0} max={5000} value={page} onChange={(e) => setPage(Number(e.target.value))} autoFocus />
            </Field>
            <div className="row-wrap">{(byRound(active) ? [1, 2, 3] : [2, 5, 10, 20]).map((n) => <button type="button" key={n} className="btn btn-sm" onClick={() => setPage((active.page_from ?? 0) + n)}>+{n}{unitWord(active)}</button>)}</div>
            <button className="btn btn-primary btn-block">{at(active, page)}까지 저장</button>
          </form>
        ) : (
          <div className="row-wrap">
            <button className="btn btn-primary" onClick={() => finish({ done: true })}>다 풀었어요</button>
            <button className="btn" onClick={() => finish({})}>아직 남았어요</button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

