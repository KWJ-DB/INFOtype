import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listenTags } from '../lib/nfc';
import { FocusMode } from '../components/FocusMode';
import { padTimerOn } from '../components/PadTimer';
import { CheckCircle2, ChevronRight, FolderOpen, ScanLine } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { Skeleton, useAction, useToast } from '../components/ui';
import { FinishExtras, InsightView, type Insight, type MatUnit } from './materials-common';
import { scanBurst } from '../components/ScanBurst';
import { mockLimit } from '../lib/mockLimits';
import { at, MatThumb, Scanner, span, startLabel, statusLabel, unitWord, type Active, type Material, type Sitting } from './Materials';

type ScannedFolder = { id: string; code: string; name: string; subject: string; color: string; location: string; note: string };

type Client = {
  active: () => Promise<Active | null>;
  lookup: (code: string) => Promise<Material>;
  history: (id: string) => Promise<Sitting[]>;
  start: (id: string) => Promise<unknown>;
  finish: (sid: string, body: { page_to?: number; done?: boolean; note?: string; units?: string[] }) => Promise<unknown>;
  insight: (id: string) => Promise<Insight>;
  units: (id: string) => Promise<MatUnit[]>;
  status: (id: string, status: 'done' | 'filed') => Promise<unknown>;
  open: () => Promise<Material[]>;
  match: (text: string, sig?: string) => Promise<(Material & { score: number })[]>;
  folderLookup: (code: string) => Promise<ScannedFolder>;
  folderItems: (id: string) => Promise<Material[]>;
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
      insight: (id) => get<Insight>(`/api/materials/${id}/insight`),
      units: (id) => get<MatUnit[]>(`/api/materials/${id}/units`),
      status: (id, status) => patch(`/api/materials/${id}`, { status }),
      open: () => get<Material[]>('/api/materials/open'),
      match: (text, sig) => post<(Material & { score: number })[]>('/api/materials/match', { text, sig }),
      folderLookup: (code) => get<ScannedFolder>('/api/materials/folders/lookup/' + encodeURIComponent(code)),
      folderItems: (id) => get<Material[]>(`/api/materials/folders/${id}/items`),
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
    insight: (id) => call<Insight>({ action: 'insight', id }),
    units: (id) => call<MatUnit[]>({ action: 'units', id }),
    status: (id, status) => call({ action: 'status', id, status }),
    open: () => call<Material[]>({ action: 'open' }),
    match: (text, sig) => call<(Material & { score: number })[]>({ action: 'match', text, sig }),
    folderLookup: (code) => call<ScannedFolder>({ action: 'folder-lookup', code }),
    folderItems: (id) => call<Material[]>({ action: 'folder-items', id }),
  };
}
const ClientContext = createContext<Client>(makeClient());

/**
 * 빠른 스캔 — the fast lane for 자료함: the camera is on as soon as the page opens.
 * Scan a book or printout → see where it was left → start → (study) → enter the page reached → back to scanning.
 */
export default function ScanStudy({ token }: { token?: string }) {
  const client = useMemo(() => makeClient(token), [token]);
  // ?pad=1 — the iPad shows the timer; ?remote=1 — the phone only scans and starts it there.
  // The tabs at the top switch between them; the choice stays in the address so a reload keeps it.
  type Mode = 'normal' | 'remote' | 'pad';
  const [mode, setMode] = useState<Mode>(() => { const q = new URLSearchParams(window.location.search); const phone = /iPhone|iPod|Android.*Mobile|Mobile/i.test(navigator.userAgent); return q.get('pad') === '1' ? 'pad' : q.get('remote') === '1' ? 'remote' : phone ? 'remote' : 'normal'; });
  const pick = (m: Mode) => {
    const url = new URL(window.location.href);
    url.searchParams.delete('pad'); url.searchParams.delete('remote');
    if (m !== 'normal') url.searchParams.set(m, '1');
    window.history.replaceState(null, '', url.pathname + url.search);
    setMode(m);
  };
  // A device used as the pad shows the timer itself, so "phone only scans" makes no sense there.
  const tabs: [Mode, string][] = padTimerOn() ? [['normal', '빠른 스캔']] : [['normal', '빠른 스캔'], ['remote', '모바일 스캐너']];
  return (
    <ClientContext.Provider value={client}>
      {tabs.length > 1 && <div className="scan-modes-wrap">
        <div className="scan-modes" role="tablist" aria-label="빠른 스캔 방식">
          {tabs.map(([m, label]) => <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => pick(m)}>{label}</button>)}
        </div>
      </div>}
      {mode === 'pad' ? <PadView key="pad" token={token} /> : mode === 'remote' ? <RemoteScanner key="remote" linked={Boolean(token)} /> : <ScanFlow key="normal" linked={Boolean(token)} />}
    </ClientContext.Provider>
  );
}

/** This device as the pad: any page shows the timer when a sitting starts (from the phone's camera). */
/**
 * 패드에서 공부하기: the iPad stays on this screen. It waits until the phone scans a book (or printout),
 * then shows the running timer (집중 모드) right away; finishing is done here on the iPad.
 */
function PadView({ token }: { token?: string }) {
  const client = useContext(ClientContext);
  const qc = useQueryClient();
  // Ask often: the phone may start a sitting at any moment.
  const { data: active } = useQuery({ queryKey: ['material-active'], queryFn: () => client.active(), refetchInterval: 2000, refetchIntervalInBackground: false });
  const [launchNotice, setLaunchNotice] = useState(false);
  const seenActive = useRef<string | null>(null);
  // Briefly identify the newly scanned item on the pad; keep the running timer unobstructed.
  useEffect(() => {
    if (!active) { seenActive.current = null; setLaunchNotice(false); return; }
    if (seenActive.current !== active.id) {
      seenActive.current = active.id;
      setLaunchNotice(true);
      const timer = window.setTimeout(() => setLaunchNotice(false), 1900);
      return () => window.clearTimeout(timer);
    }
  }, [active?.id]);

  if (active) {
    return (
      <div className="scan-page pad-page">
        <div className="scan-top"><h1>패드에서 공부</h1>{token ? null : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}</div>
        {launchNotice && <div className="pad-scan-confirmation" role="status"><CheckCircle2 aria-hidden="true" /><span><b>{active.title}</b><small>스캔 완료 · 공부를 시작했어요</small></span></div>}
        <Running key={active.id} active={active} autoFocus onDone={() => { setLaunchNotice(false); void qc.invalidateQueries({ queryKey: ['material-active'] }); }} />
      </div>
    );
  }
  return (
    <div className="scan-page pad-page">
      <div className="scan-top"><h1>패드에서 공부</h1>{token ? null : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}</div>
      <div className="pad-wait">
        <div className="pad-wait-text">
          <b>폰 카메라로 라벨을 찍으면<br />여기서 타이머가 시작돼요</b>
        </div>
      </div>
    </div>
  );
}

/**
 * 폰 스캐너: only scans. The camera stays on between scans (asked once per visit), a scanned item starts on
 * the iPad at once, and the phone goes straight back to scanning.
 */
function RemoteScanner({ linked }: { linked: boolean }) {
  const client = useContext(ClientContext);
  const qc = useQueryClient();
  const toast = useToast();
  const { data: active } = useQuery({ queryKey: ['material-active'], queryFn: () => client.active(), refetchInterval: 5000 });
  const [done, setDone] = useState<string | null>(null);
  const [folder, setFolder] = useState<ScannedFolder | null>(null);
  const [busy, setBusy] = useState(false);
  const last = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  async function begin(m: Material) {
    if (active && active.material_id === m.id) { setDone(`${m.title} · 이미 패드에서 공부 중이에요`); return; }
    if (active) { toast(`패드에서 '${active.title}' 공부를 먼저 끝내 주세요.`, 'error'); return; }
    await client.start(m.id);
    navigator.vibrate?.([40, 60, 40]);
    scanBurst(m.title);
    setDone(`${m.title} · 패드에서 시작했어요`);
    void qc.invalidateQueries({ queryKey: ['material-active'] });
  }

  async function onCode(code: string) {
    // The camera keeps reading the same label: act once, then ignore it for a few seconds.
    if (busy || (last.current.code === code && Date.now() - last.current.at < 4000)) return;
    last.current = { code, at: Date.now() };
    setBusy(true);
    try {
      const f = await client.folderLookup(code).catch(() => null);
      if (f) { setFolder(f); return; }
      const m = await client.lookup(code).catch(() => null);
      if (!m) { toast(`등록되지 않은 코드예요: ${code}`, 'error'); return; }
      await begin(m);
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  }
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(null), 2500); return () => clearTimeout(t); }, [done]);

  return (
    <div className="scan-page remote-page">
      <div className="scan-top">
        <h1>모바일 스캐너</h1>
        {linked ? null : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}
      </div>
      {active && <div className="remote-status"><span className="sitting-dot" /> 패드에서 <b>{active.title}</b> 공부 중</div>}
      {folder ? (
        <FolderReady folder={folder} onBack={() => setFolder(null)} onSelect={(m) => { setFolder(null); void begin(m).catch((e) => toast((e as Error).message, 'error')); }} />
      ) : (
        <Scanner continuous manualEntry={false} onCode={(code) => void onCode(code)} hint="책이나 프린트의 QR·바코드를 비추면 패드에서 바로 시작돼요." />
      )}
    </div>
  );
}

function ScanFlow({ linked }: { linked: boolean }) {
  const client = useContext(ClientContext);
  const qc = useQueryClient();
  const toast = useToast();
  const run = useAction();
  const { data: active, isLoading } = useQuery({ queryKey: ['material-active'], queryFn: () => client.active() });
  const [item, setItem] = useState<{ m: Material; viaCamera: boolean } | null>(null);
  const [folder, setFolder] = useState<ScannedFolder | null>(null);
  const [scanKey, setScanKey] = useState(0);
  // Without a label: candidates from a photo, or the list of printouts still to do.
  const [pickFrom, setPickFrom] = useState<{ title: string; items: Material[] } | null>(null);

  // Opened from a label read by the phone's own Camera app, or an NFC sticker (…/s/<link>?c=CODE):
  // the item is in hand, so it starts right away (and shows on a pad that has the site open).
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('c');
    if (!code) return;
    window.history.replaceState(null, '', window.location.pathname);
    void (async () => {
      const running = await client.active().catch(() => null);
      const m = await client.lookup(code).catch(() => null);
      if (m && !running) {
        try { await client.start(m.id); navigator.vibrate?.([40, 60, 40]); scanBurst(m.title); await qc.invalidateQueries({ queryKey: ['material-active'] }); return; } catch { /* fall back to the normal screen */ }
      }
      await onCode(code, true);
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Android Chrome: holding a sticker to the phone while this page is open works too.
  useEffect(() => listenTags((code) => void onCode(code, true)), []); // eslint-disable-line react-hooks/exhaustive-deps

  async function showOpen() {
    try { setPickFrom({ title: '아직 안 끝난 자료', items: await client.open() }); } catch (e) { toast((e as Error).message, 'error'); }
  }

  async function onCode(code: string, viaCamera: boolean) {
    // Resolve L-file labels before material aliases: an L-file intentionally may share
    // an older B-/P- code, and should open as a collection rather than a separate route.
    const foundFolder = await client.folderLookup(code).catch(() => null);
    if (foundFolder) { setFolder(foundFolder); return; }
    try {
      const m = await client.lookup(code);
      if (linked && !active && (viaCamera || m.kind !== 'book')) {
        try { await client.start(m.id); } catch (e) { toast((e as Error).message, 'error'); setScanKey((k) => k + 1); return; }
        navigator.vibrate?.([40, 60, 40]);
        scanBurst(m.title);
        await qc.invalidateQueries({ queryKey: ['material-active'] });
        return;
      }
      setItem({ m, viaCamera: viaCamera || m.kind !== 'book' });
    } catch {
      // A loose label from the preprinted pool is a registration shortcut, not an unknown-code error.
      if (!linked && /^I-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{7}$/.test(code)) {
        window.location.assign('/materials?label=' + encodeURIComponent(code));
        return;
      }
      toast(`등록되지 않은 코드예요: ${code}. 자료함에서 먼저 추가해 주세요.`, 'error');
      setScanKey((k) => k + 1);
    }
  }

  async function start(m: Material) {
    if (await run(() => client.start(m.id))) {
      scanBurst(m.title);
      setItem(null);
      await qc.invalidateQueries({ queryKey: ['material-active'] });
    }
  }

  if (isLoading) return <div className="scan-page" />;

  return (
    <div className="scan-page">
      <div className="scan-top">
        <h1>{linked ? '빠른 스캔' : '자료함 스캔'}</h1>
        {linked ? <a href="/" className="btn btn-sm btn-ghost">사이트</a> : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}
      </div>
      {active ? (
        <Running active={active} onDone={() => { setScanKey((k) => k + 1); void qc.invalidateQueries({ queryKey: ['material-active'] }); }} />
      ) : folder ? (
        <FolderReady folder={folder} onBack={() => { setFolder(null); setScanKey((k) => k + 1); }} onSelect={(m) => { setFolder(null); setItem({ m, viaCamera: false }); }} />
      ) : item ? (
        <Ready item={item.m} viaCamera={item.viaCamera} onStart={() => start(item.m)} onBack={() => { setItem(null); setScanKey((k) => k + 1); }} onStatus={async (status) => {
          if (await run(() => client.status(item.m.id, status), '바꿨어요.')) { setItem(null); setScanKey((k) => k + 1); }
        }} />
      ) : pickFrom ? (
        <div className="scan-card">
          <b>{pickFrom.title}</b>
          {pickFrom.items.length ? (
            <div className="scan-pick">
              {pickFrom.items.map((m) => (
                <button key={m.id} type="button" onClick={() => { setPickFrom(null); setItem({ m, viaCamera: pickFrom.title.startsWith('이 중') || m.kind !== 'book' }); }}>
                  <MatThumb m={m} />
                  <span><b>{m.title}</b><small>{[m.code, m.subject, statusLabel(m)].filter(Boolean).join(' · ')}</small></span>
                </button>
              ))}
            </div>
          ) : <p className="small muted">남은 자료가 없어요.</p>}
          <button className="btn btn-ghost btn-block" onClick={() => { setPickFrom(null); setScanKey((k) => k + 1); }}><ScanLine /> 찍기</button>
        </div>
      ) : (
        <div className="scan-alt">
          <Scanner key={scanKey} onCode={onCode} hint="책이나 프린트의 바코드·QR을 비춰 주세요. 찍히면 바로 보여요." />
          <button className="btn btn-ghost btn-block" onClick={() => void showOpen()}>바코드 없이 목록에서 고르기</button>
        </div>
      )}
    </div>
  );
}

function FolderReady({ folder, onBack, onSelect }: { folder: ScannedFolder; onBack: () => void; onSelect: (item: Material) => void }) {
  const client = useContext(ClientContext);
  const { data: items, isLoading } = useQuery({
    queryKey: ['material-folder-items', folder.id],
    queryFn: () => client.folderItems(folder.id),
  });
  const palette: Record<string, string> = { blue: '#4387db', red: '#df6262', orange: '#e18b3b', yellow: '#c9a52c', green: '#39a477', purple: '#9870c9', gray: '#87909e' };
  return (
    <div className="scan-card scan-folder-view">
      <div className="scan-result-kicker"><span className="scan-result-check">✓</span> L자파일 QR 스캔 완료 <span className="scan-result-code">{folder.code}</span></div>
      <div className="scan-folder-cover" style={{ '--folder-color': palette[folder.color] || palette.gray } as React.CSSProperties}>
        <div className="scan-folder-cover-top"><span>INFOTYPE · MY MATERIALS</span><span className="scan-folder-chip">L-FILE</span></div>
        <div className="scan-folder-cover-main"><span className="scan-folder-subject">{folder.subject || '개인 자료 보관함'}</span><h2>{folder.name}</h2><p>{folder.location ? `보관 위치 · ${folder.location}` : '한곳에 모아 둔 나의 자료'}</p></div>
        <div className="scan-folder-cover-bottom"><code>{folder.code}</code><span>{items?.length ?? '—'}개 자료</span></div>
      </div>
      {folder.note && <p className="scan-folder-note">{folder.note}</p>}
      <div className="scan-folder-section-head"><div><small>INSIDE THIS FILE</small><h3>파일 속 자료</h3></div><span>{items?.length ?? 0}개</span></div>
      {isLoading ? <Skeleton h={90} /> : !items?.length ? (
        <p className="small muted">아직 이 L자파일에 넣은 자료가 없어요.</p>
      ) : (
        <div className="scan-folder-items">
          {items.map((item) => <button type="button" className="scan-folder-item" key={item.id} onClick={() => onSelect(item)}>
            <MatThumb m={item} /><span><b>{item.title}</b><small>{[item.subject, item.kind === 'book' ? '책' : item.kind === 'print' ? '프린트' : '자료', item.code].filter(Boolean).join(' · ')}</small></span><ChevronRight size={18} />
          </button>)}
        </div>
      )}
      <button className="btn btn-ghost btn-block" onClick={onBack}><ScanLine /> 찍기</button>
    </div>
  );
}

function Ready({ item, viaCamera, onStart, onBack, onStatus }: { item: Material; viaCamera: boolean; onStart: () => void; onBack: () => void; onStatus: (s: 'done' | 'filed') => void }) {
  const client = useContext(ClientContext);
  const { data: history } = useQuery({ queryKey: ['material-history', item.id], queryFn: () => client.history(item.id) });
  const isBook = item.kind === 'book';
  const last = history?.[0];
  const { data: insight } = useQuery({ queryKey: ['material-insight', item.id], queryFn: () => client.insight(item.id) });
  const pct = item.pages_total ? Math.min(100, Math.round(((item.pages_done ?? 0) / item.pages_total) * 100)) : null;
  return (
    <div className="scan-card scan-result-content">
      <div className="scan-result-kicker"><span className="scan-result-check">✓</span> {viaCamera ? 'QR 스캔 완료' : '자료 미리보기'} <span className="scan-result-code">{item.code}</span></div>
      <div className="scan-result-hero">
        <MatThumb m={item} large />
        <div className="scan-result-heading">
          <span className="scan-result-kind">{item.kind === 'book' ? '책' : item.kind === 'print' ? '프린트' : '자료'}{item.subject ? ` · ${item.subject}` : ''}</span>
          <b>{item.title}</b><small>{[item.location && `📍 ${item.location}`, statusLabel(item)].filter(Boolean).join(' · ')}</small>
        </div>
      </div>
      {!!item.folder_names?.length && <div className="scan-result-folder"><FolderOpen size={16} /><span><small>보관 중인 L자파일</small><b>{item.folder_names.join(' · ')}</b></span></div>}
      {isBook ? (
        <div className="scan-big">
          <span>여기까지 했어요</span>
          <b>{at(item, item.pages_done)}</b>
          {pct != null && <><span className="mat-progress" style={{ maxWidth: 'none', height: 8, width: '100%' }}><i style={{ width: `${pct}%` }} /></span><small>{item.pages_total}{unitWord(item)} 중 {pct}%</small></>}
        </div>
      ) : null}
      <InsightView data={insight} />
      {item.page_text && <details className="scan-result-ocr"><summary>첫 장에서 읽은 내용 보기</summary><p>{item.page_text}</p></details>}
      {item.note && <p className="mat-last-note">📝 {item.note}</p>}
      {last?.note && <p className="mat-last-note">지난 학습 메모 · {last.note}</p>}
      <p className="small muted">{last ? `지난번 ${new Date(last.started_at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' })} · ${last.minutes ?? 0}분${isBook && last.page_to != null ? ` · ${span(item, last.page_from ?? 0, last.page_to)}` : ''}` : '처음 시작해요.'}</p>
      {viaCamera
        ? <button className="btn btn-primary btn-lg btn-block" onClick={onStart}>{isBook ? startLabel(item) : item.kind === 'print' ? '프린트 학습 시작' : '자료 학습 시작'}</button>
        : <p className="notice notice-warn small">책은 바코드를 카메라로 찍어야 시작할 수 있어요.</p>}
      {item.status !== 'done' && item.status !== 'filed' && <button className="btn btn-sm" onClick={() => onStatus('done')}>완료로 표시</button>}
      <button className="btn btn-ghost btn-block" onClick={onBack}><ScanLine /> 찍기</button>
    </div>
  );
}

/** While studying: a big clock, then the page reached (books) or done / not yet (printouts). */
function Running({ active, onDone, autoFocus = false }: { active: Active; onDone: () => void; autoFocus?: boolean }) {
  const client = useContext(ClientContext);
  const run = useAction();
  const qc = useQueryClient();
  const [now, setNow] = useState(Date.now());
  const round = active.progress_unit === 'round';
  const [page, setPage] = useState<number>((active.page_from ?? active.pages_done ?? 0) + (round ? 1 : 0));
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const sec = Math.max(0, Math.floor((now - Date.parse(active.started_at)) / 1000));
  const clock = `${Math.floor(sec / 3600) ? `${Math.floor(sec / 3600)}:` : ''}${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  const isBook = active.kind === 'book';
  // A mock exam counts down from its time limit instead of counting up.
  const { data: exam } = useQuery({ queryKey: ['mock-exam-for', active.material_id], queryFn: () => get<{ id: string; material_id: string | null; subject: string; title: string; answer_key: number[] }[]>('/api/mock-exams').then((l) => l.find((x) => x.material_id === active.material_id) ?? null).catch(() => null), staleTime: 60_000 });
  const limit = exam ? mockLimit(exam.subject, exam) : 0;
  const left = Math.max(0, limit * 60 - sec);
  const fmt = (n: number) => `${Math.floor(n / 3600) ? `${Math.floor(n / 3600)}:` : ''}${String(Math.floor((n % 3600) / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

  const { data: units } = useQuery({ queryKey: ['material-units', active.material_id], queryFn: () => client.units(active.material_id) });
  const [focus, setFocus] = useState(autoFocus);
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const handedIn = useRef(false);
  useEffect(() => { if (limit && left === 0 && !focus && !handedIn.current) { handedIn.current = true; navigator.vibrate?.([300, 150, 300]); void finish({ done: true }); } }, [limit, left, focus]); // eslint-disable-line react-hooks/exhaustive-deps
  async function finish(body: { page_to?: number; done?: boolean }) {
    // The 제출 beat plays the moment it is pressed; saving happens underneath.
    scanBurst(active.title, 'done');
    const exam = await get<{ id: string; material_id: string | null }[]>('/api/mock-exams').then((l) => l.find((x) => x.material_id === active.material_id)).catch(() => undefined);
    const r = await run(() => client.finish(active.id, { ...body, note: note.trim() || undefined, units: picked.length ? picked : undefined }));
    if (r) {
      for (const k of ['materials', 'materials-today', 'material-units', 'material-insight', 'material-history', 'material-days', 'material-tasks', 'tasks', 'study', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
      // A mock exam goes straight on to OMR grading.
      if (exam) { setTimeout(() => window.location.assign(`/mock-exams?grade=${exam.id}`), 1500); return; }
      onDone();
    }
  }


  return (
    <div className="scan-card">
      <div className="start-head"><span className="sitting-dot" /><div><b>{active.title}</b><small>{active.code}{isBook && active.page_from != null ? (round ? ` · ${active.page_from + 1}회` : ` · p.${active.page_from}부터`) : ''}</small></div></div>
      {limit ? <><div className={`scan-clock${left === 0 ? ' over' : ''}`}>{fmt(left)}</div><p className="small muted" style={{ textAlign: 'center', margin: 0 }}>제한시간 {limit}분 · 남은 시간</p></> : <div className="scan-clock">{clock}</div>}
      <button className="btn btn-block" onClick={() => setFocus(true)}>{limit ? '시험 화면 (화면 켜 두기)' : '집중 모드 (화면 켜 두기 · 뽀모도로)'}</button>
      {focus && <FocusMode title={active.title} startedAt={active.started_at} onClose={() => setFocus(false)} limit={limit || undefined} finishLabel={limit ? '제출하기' : undefined} onFinish={limit ? () => { setFocus(false); void finish({ done: true }); } : undefined} />}
      <FinishExtras units={units} picked={picked} onPick={setPicked} note={note} onNote={setNote} />
      {isBook ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void finish({ page_to: page }); }}>
          <label className="scan-page-input">
            <span>{round ? '몇 회까지 했어요?' : '어디까지 했어요?'}</span>
            <span className="row">{!round && <b>p.</b>}<input className="input" type="number" inputMode="numeric" min={0} max={5000} value={page} onChange={(e) => setPage(Number(e.target.value))} />{round && <b>회</b>}</span>
          </label>
          <div className="row-wrap">{(round ? [1, 2, 3] : [1, 2, 5, 10]).map((n) => <button type="button" key={n} className="btn btn-sm" onClick={() => setPage((p) => p + n)}>+{n}</button>)}</div>
          <button className="btn btn-primary btn-lg btn-block">끝내기 · {at(active, page)} 저장</button>
        </form>
      ) : (
        <div className="stack">
          <button className="btn btn-primary btn-lg btn-block" onClick={() => finish({ done: true })}>{limit ? '제출하기' : '다 풀었어요'}</button>
          {!limit && <button className="btn btn-block" onClick={() => finish({})}>아직 남았어요 (끝내기)</button>}
        </div>
      )}
    </div>
  );
}
