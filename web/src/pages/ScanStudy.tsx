import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { reloadIfStale } from '../lib/stale';
import { listenTags } from '../lib/nfc';
import { FocusMode } from '../components/FocusMode';
import { padTimerOn, setPadTimer } from '../components/PadTimer';
import { ChevronRight, FolderOpen, ScanLine } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { Skeleton, useAction, useToast } from '../components/ui';
import { FinishExtras, InsightView, type Insight, type MatUnit } from './materials-common';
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
  shelf: (texts: string[]) => Promise<(Material & { score: number })[]>;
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
      shelf: (texts) => post<(Material & { score: number })[]>('/api/materials/shelf', { texts }),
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
    shelf: (texts) => call<(Material & { score: number })[]>({ action: 'shelf', texts }),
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
  const [mode, setMode] = useState<Mode>(() => { const q = new URLSearchParams(window.location.search); return q.get('pad') === '1' ? 'pad' : q.get('remote') === '1' ? 'remote' : 'normal'; });
  const pick = (m: Mode) => {
    const url = new URL(window.location.href);
    url.searchParams.delete('pad'); url.searchParams.delete('remote');
    if (m !== 'normal') url.searchParams.set(m, '1');
    window.history.replaceState(null, '', url.pathname + url.search);
    setMode(m);
  };
  const tabs: [Mode, string][] = [['normal', '스캔하고 공부'], ['remote', '폰은 스캐너만']];
  return (
    <ClientContext.Provider value={client}>
      <div className="scan-modes-wrap">
        <div className="scan-modes" role="tablist" aria-label="빠른 스캔 방식">
          {tabs.map(([m, label]) => <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => pick(m)}>{label}</button>)}
        </div>
        {!token && <PadToggle />}
      </div>
      {mode === 'pad' ? <PadView key="pad" token={token} /> : mode === 'remote' ? <RemoteScanner key="remote" linked={Boolean(token)} /> : <ScanFlow key="normal" linked={Boolean(token)} />}
    </ClientContext.Provider>
  );
}

/** This device as the pad: any page shows the timer when a sitting starts (from the phone's camera). */
function PadToggle() {
  const [on, setOn] = useState(padTimerOn);
  return (
    <label className="check small pad-toggle">
      <input type="checkbox" checked={on} onChange={(e) => { setPadTimer(e.target.checked); setOn(e.target.checked); }} />
      이 기기를 패드로 쓰기 — 사이트만 열어 두면, 폰 카메라로 라벨을 찍을 때 여기 타이머가 떠요
    </label>
  );
}

/**
 * 패드에서 공부하기: the iPad stays on this screen. It waits until the phone scans a book (or printout),
 * then shows the running timer (집중 모드) right away; finishing is done here on the iPad.
 */
function PadView({ token }: { token?: string }) {
  const client = useContext(ClientContext);
  const qc = useQueryClient();
  // Ask often: the phone may start a sitting at any moment.
  const { data: active } = useQuery({ queryKey: ['material-active'], queryFn: () => client.active(), refetchInterval: 2000, refetchIntervalInBackground: false });
  const { data: feed } = useQuery({ queryKey: ['calendar-feed'], queryFn: () => get<{ url: string }>('/api/calendar/feed'), enabled: !token, staleTime: 600_000 });
  const link = token ?? feed?.url.match(/feed\/([^/.]+)\.ics/)?.[1];
  const phoneUrl = link ? `${window.location.origin}/s/${link}?remote=1` : '';
  const [qr, setQr] = useState('');
  useEffect(() => {
    if (!phoneUrl) return;
    void import('qrcode').then((QR) => QR.toString(phoneUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })).then(setQr);
  }, [phoneUrl]);
  const [focusFor, setFocusFor] = useState<string | null>(null);
  // A new sitting opens straight into the big timer.
  useEffect(() => { if (active && focusFor !== active.id) setFocusFor(active.id); }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (active) {
    return (
      <div className="scan-page pad-page">
        <div className="scan-top"><h1>패드에서 공부</h1>{token ? null : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}</div>
        <Running key={active.id} active={active} autoFocus onDone={() => { setFocusFor(null); void qc.invalidateQueries({ queryKey: ['material-active'] }); }} />
      </div>
    );
  }
  return (
    <div className="scan-page pad-page">
      <div className="scan-top"><h1>패드에서 공부</h1>{token ? null : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}</div>
      <div className="pad-wait">
        <div className="pad-wait-text">
          <b>폰으로 책 QR을 찍으면<br />여기서 타이머가 시작돼요</b>
          <p>폰은 찍기만 해요. 끝내기와 쪽수 입력은 패드에서 해요.</p>
          <ol>
            <li>폰 카메라로 오른쪽 QR을 찍어 스캐너를 열어요 (한 번만, 사파리에서 열어 두면 다음부터 바로).</li>
            <li>책이나 프린트의 QR·바코드를 폰으로 찍어요.</li>
            <li>이 화면이 바로 타이머로 바뀌어요.</li>
          </ol>
        </div>
        {qr ? <div className="pad-qr" dangerouslySetInnerHTML={{ __html: qr }} aria-label="폰 스캐너 열기 QR" /> : <Skeleton h={220} />}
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
        <h1>폰 스캐너</h1>
        {linked ? null : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}
      </div>
      {active && <div className="remote-status"><span className="sitting-dot" /> 패드에서 <b>{active.title}</b> 공부 중</div>}
      {folder ? (
        <FolderReady folder={folder} onBack={() => setFolder(null)} onSelect={(m) => { setFolder(null); void begin(m).catch((e) => toast((e as Error).message, 'error')); }} />
      ) : (
        <Scanner continuous manualEntry={false} onCode={(code) => void onCode(code)} hint="책이나 프린트의 QR·바코드를 비추면 패드에서 바로 시작돼요." />
      )}
      {done && <div className="remote-done" role="status">✓ {done}</div>}
      <p className="small muted remote-tip">카메라 허용을 매번 묻지 않게 하려면: 사파리 주소창 왼쪽 <b>가가</b> → 웹사이트 설정 → 카메라 → <b>허용</b>. 이 탭을 닫지 않고 두면 다시 묻지 않아요.</p>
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
        try { await client.start(m.id); navigator.vibrate?.([40, 60, 40]); toast(`${m.title} 시작했어요.`); await qc.invalidateQueries({ queryKey: ['material-active'] }); return; } catch { /* fall back to the normal screen */ }
      }
      await onCode(code, true);
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Android Chrome: holding a sticker to the phone while this page is open works too.
  useEffect(() => listenTags((code) => void onCode(code, true)), []); // eslint-disable-line react-hooks/exhaustive-deps

  async function onPhoto(video: HTMLVideoElement) {
    try {
      const [{ readText }, { coverSigFromVideo }] = await Promise.all([import('../lib/ocr'), import('../lib/coversig')]);
      // The picture of the cover (colours, layout) and its words, both from the same moment.
      const sig = coverSigFromVideo(video) ?? undefined;
      const found = await client.match(await readText(video), sig);
      if (!found.length) { toast('맞는 자료를 못 찾았어요. 자료함에서 첫 장을 찍어 두거나 목록에서 골라 주세요.', 'error'); return; }
      setPickFrom({ title: '이 중에 있어요? (비슷한 순)', items: found });
    } catch (e) { if (!reloadIfStale(e)) toast((e as Error).message, 'error'); }
  }
  const [shelfReading, setShelfReading] = useState<string | null>(null);
  async function onShelf(file: File) {
    setShelfReading('책 등 찾는 중…');
    try {
      const { readShelf } = await import('../lib/ocr');
      const texts = await readShelf(file, (done, total) => setShelfReading(`책 등 읽는 중 ${Math.min(done + 1, total)}/${total}`));
      const found = await client.shelf(texts);
      if (!found.length) { toast('책장에서 아는 책을 못 찾았어요. 책 등이 크게 나오게 다시 찍어 주세요.', 'error'); return; }
      setPickFrom({ title: `책장에서 찾은 책 ${found.length}권`, items: found });
    } catch (e) { if (!reloadIfStale(e)) toast((e as Error).message, 'error'); } finally { setShelfReading(null); }
  }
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
                <button key={m.id} type="button" onClick={() => { setPickFrom(null); setItem({ m, viaCamera: pickFrom.title.startsWith('이 중') || pickFrom.title.startsWith('책장') || m.kind !== 'book' }); }}>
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
          <Scanner key={scanKey} onCode={onCode} onPhoto={onPhoto} hint="책이나 프린트의 바코드·QR을 비춰 주세요. 찍히면 바로 보여요." />
          <label className={`btn btn-block${shelfReading ? ' disabled' : ''}`}>
            📚 {shelfReading ?? '책장 찍어서 여러 권 찾기'}
            <input type="file" accept="image/*" capture="environment" hidden disabled={!!shelfReading} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void onShelf(f); }} />
          </label>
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

  const { data: units } = useQuery({ queryKey: ['material-units', active.material_id], queryFn: () => client.units(active.material_id) });
  const [focus, setFocus] = useState(autoFocus);
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  async function finish(body: { page_to?: number; done?: boolean }) {
    const r = await run(() => client.finish(active.id, { ...body, note: note.trim() || undefined, units: picked.length ? picked : undefined }), `${Math.round(sec / 60)}분 기록했어요.`);
    if (r) {
      for (const k of ['materials', 'materials-today', 'material-units', 'material-insight', 'material-history', 'material-days', 'material-tasks', 'tasks', 'study', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
      onDone();
    }
  }

  return (
    <div className="scan-card">
      <div className="start-head"><span className="sitting-dot" /><div><b>{active.title}</b><small>{active.code}{isBook && active.page_from != null ? (round ? ` · ${active.page_from + 1}회` : ` · p.${active.page_from}부터`) : ''}</small></div></div>
      <div className="scan-clock">{clock}</div>
      <button className="btn btn-block" onClick={() => setFocus(true)}>집중 모드 (화면 켜 두기 · 뽀모도로)</button>
      {focus && <FocusMode title={active.title} startedAt={active.started_at} onClose={() => setFocus(false)} />}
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
          <button className="btn btn-primary btn-lg btn-block" onClick={() => finish({ done: true })}>다 풀었어요</button>
          <button className="btn btn-block" onClick={() => finish({})}>아직 남았어요 (끝내기)</button>
        </div>
      )}
    </div>
  );
}
