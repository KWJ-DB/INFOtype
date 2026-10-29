import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, FileText, ScanLine } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { useAction, useToast } from '../components/ui';
import { Scanner, statusLabel, type Active, type Material, type Sitting } from './Materials';

type Client = {
  active: () => Promise<Active | null>;
  lookup: (code: string) => Promise<Material>;
  history: (id: string) => Promise<Sitting[]>;
  start: (id: string) => Promise<unknown>;
  finish: (sid: string, body: { page_to?: number; done?: boolean }) => Promise<unknown>;
  status: (id: string, status: 'done' | 'filed') => Promise<unknown>;
};

/** Signed in: the normal API. With the secret link: one POST per action to /calendar/feed/<token>.scan, no sign-in. */
function makeClient(token?: string): Client {
  if (!token) {
    return {
      active: () => get<Active | null>('/api/materials/active'),
      lookup: (code) => get<Material>(`/api/materials/lookup/${encodeURIComponent(code)}`),
      history: (id) => get<Sitting[]>(`/api/materials/${id}/history`),
      start: (id) => post(`/api/materials/${id}/start`, {}),
      finish: (sid, body) => post(`/api/materials/sessions/${sid}/finish`, body),
      status: (id, status) => patch(`/api/materials/${id}`, { status }),
    };
  }
  const call = async <T,>(body: Record<string, unknown>): Promise<T> => {
    const r = await fetch(`/calendar/feed/${token}.scan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((data as { error?: string }).error || `요청이 실패했어요 (${r.status})`);
    return data as T;
  };
  return {
    active: () => call<Active | null>({ action: 'active' }),
    lookup: (code) => call<Material>({ action: 'lookup', code }),
    history: (id) => call<Sitting[]>({ action: 'history', id }),
    start: (id) => call({ action: 'start', id }),
    finish: (sid, body) => call({ action: 'finish', sid, ...body }),
    status: (id, status) => call({ action: 'status', id, status }),
  };
}
const ClientContext = createContext<Client>(makeClient());

/**
 * 빠른 스캔 — the fast lane for 자료함: the camera is on as soon as the page opens.
 * Scan a book or printout → see where it was left → start → (study) → enter the page reached → back to scanning.
 */
export default function ScanStudy({ token }: { token?: string }) {
  const client = useMemo(() => makeClient(token), [token]);
  return <ClientContext.Provider value={client}><ScanFlow linked={Boolean(token)} /></ClientContext.Provider>;
}

function ScanFlow({ linked }: { linked: boolean }) {
  const client = useContext(ClientContext);
  const qc = useQueryClient();
  const toast = useToast();
  const run = useAction();
  const { data: active, isLoading } = useQuery({ queryKey: ['material-active'], queryFn: () => client.active() });
  const [item, setItem] = useState<{ m: Material; viaCamera: boolean } | null>(null);
  const [scanKey, setScanKey] = useState(0);

  async function onCode(code: string, viaCamera: boolean) {
    try {
      const m = await client.lookup(code);
      setItem({ m, viaCamera });
    } catch {
      toast(`등록되지 않은 코드예요: ${code}. 자료함에서 먼저 추가해 주세요.`, 'error');
      setScanKey((k) => k + 1);
    }
  }

  async function start(m: Material) {
    if (await run(() => client.start(m.id))) {
      setItem(null);
      await qc.invalidateQueries({ queryKey: ['material-active'] });
    }
  }

  if (isLoading) return <div className="scan-page" />;

  return (
    <div className="scan-page">
      <div className="scan-top">
        <h1>빠른 스캔</h1>
        {linked ? <a href="/" className="btn btn-sm btn-ghost">사이트</a> : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}
      </div>
      {active ? (
        <Running active={active} onDone={() => { setScanKey((k) => k + 1); void qc.invalidateQueries({ queryKey: ['material-active'] }); }} />
      ) : item ? (
        <Ready item={item.m} viaCamera={item.viaCamera} onStart={() => start(item.m)} onBack={() => { setItem(null); setScanKey((k) => k + 1); }} onStatus={async (status) => {
          if (await run(() => client.status(item.m.id, status), '바꿨어요.')) { setItem(null); setScanKey((k) => k + 1); }
        }} />
      ) : (
        <Scanner key={scanKey} onCode={onCode} hint="책이나 프린트의 바코드를 비춰 주세요. 찍히면 바로 보여요." />
      )}
    </div>
  );
}

function Ready({ item, viaCamera, onStart, onBack, onStatus }: { item: Material; viaCamera: boolean; onStart: () => void; onBack: () => void; onStatus: (s: 'done' | 'filed') => void }) {
  const client = useContext(ClientContext);
  const { data: history } = useQuery({ queryKey: ['material-history', item.id], queryFn: () => client.history(item.id) });
  const isBook = item.kind === 'book';
  const last = history?.[0];
  const pct = item.pages_total ? Math.min(100, Math.round(((item.pages_done ?? 0) / item.pages_total) * 100)) : null;
  return (
    <div className="scan-card">
      <div className="start-head">
        {item.cover_url ? <img className="mat-cover" src={item.cover_url} alt="" /> : <span className={`mat-icon k-${item.kind}`}>{isBook ? <BookOpen size={20} /> : <FileText size={20} />}</span>}
        <div><b>{item.title}</b><small>{[item.code, item.subject, statusLabel(item)].filter(Boolean).join(' · ')}</small></div>
      </div>
      {isBook ? (
        <div className="scan-big">
          <span>여기까지 했어요</span>
          <b>p.{item.pages_done ?? 0}</b>
          {pct != null && <><span className="mat-progress" style={{ maxWidth: 'none', height: 8, width: '100%' }}><i style={{ width: `${pct}%` }} /></span><small>{item.pages_total}쪽 중 {pct}%</small></>}
        </div>
      ) : null}
      <p className="small muted">{last ? `지난번 ${new Date(last.started_at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' })} · ${last.minutes ?? 0}분${isBook && last.page_to != null ? ` · p.${last.page_from ?? 0}→${last.page_to}` : ''}` : '처음 시작해요.'}</p>
      {viaCamera
        ? <button className="btn btn-primary btn-lg btn-block" onClick={onStart}>{isBook ? `p.${item.pages_done ?? 0}부터 시작` : '풀기 시작'}</button>
        : <p className="notice notice-warn small">시작은 바코드를 카메라로 찍어야 해요.</p>}
      {!isBook && <div className="row-wrap"><button className="btn btn-sm" onClick={() => onStatus('done')}>다 함으로</button><button className="btn btn-sm" onClick={() => onStatus('filed')}>보관함으로</button></div>}
      <button className="btn btn-ghost btn-block" onClick={onBack}><ScanLine /> 다른 거 찍기</button>
    </div>
  );
}

/** While studying: a big clock, then the page reached (books) or done / not yet (printouts). */
function Running({ active, onDone }: { active: Active; onDone: () => void }) {
  const client = useContext(ClientContext);
  const run = useAction();
  const qc = useQueryClient();
  const [now, setNow] = useState(Date.now());
  const [page, setPage] = useState<number>(active.page_from ?? active.pages_done ?? 0);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const sec = Math.max(0, Math.floor((now - Date.parse(active.started_at)) / 1000));
  const clock = `${Math.floor(sec / 3600) ? `${Math.floor(sec / 3600)}:` : ''}${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  const isBook = active.kind === 'book';

  async function finish(body: { page_to?: number; done?: boolean }) {
    const r = await run(() => client.finish(active.id, body), `${Math.round(sec / 60)}분 기록했어요.`);
    if (r) {
      for (const k of ['materials', 'study', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
      onDone();
    }
  }

  return (
    <div className="scan-card">
      <div className="start-head"><span className="sitting-dot" /><div><b>{active.title}</b><small>{active.code}{isBook && active.page_from != null ? ` · p.${active.page_from}부터` : ''}</small></div></div>
      <div className="scan-clock">{clock}</div>
      {isBook ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void finish({ page_to: page }); }}>
          <label className="scan-page-input">
            <span>어디까지 했어요?</span>
            <span className="row"><b>p.</b><input className="input" type="number" inputMode="numeric" min={0} max={5000} value={page} onChange={(e) => setPage(Number(e.target.value))} /></span>
          </label>
          <div className="row-wrap">{[1, 2, 5, 10].map((n) => <button type="button" key={n} className="btn btn-sm" onClick={() => setPage((p) => p + n)}>+{n}</button>)}</div>
          <button className="btn btn-primary btn-lg btn-block">끝내기 · p.{page} 저장</button>
        </form>
      ) : (
        <div className="stack">
          <button className="btn btn-primary btn-lg btn-block" onClick={() => finish({ done: true })}>다 풀었어요</button>
          <button className="btn btn-block" onClick={() => finish({})}>아직 남았어요 (끝내기)</button>
        </div>
      )}
    </div>
  );
}
