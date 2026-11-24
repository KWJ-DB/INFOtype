import { useStudyWatch, watchLabel, type WatchLive, type WatchReport, type WatchState, type WatchStats } from '../lib/studyWatch';
import { BookOmr, type AnswerData, type AnswerMark } from '../components/BookOmr';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { SearchField } from 'glisse';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FocusMode } from '../components/FocusMode';
import { Backpack, Check, ChevronRight, FolderOpen, Minus, Plus, ScanLine } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { SheetCamera } from '../components/SheetCamera';
import { Dialog, Skeleton, SwitchRow, useAction, useToast } from '../components/ui';
import { FinishExtras, InsightView, isMoveNight, NightMove, type Insight, type MatUnit, type WhereInfo } from './materials-common';
import { BURST_MS, scanBurst } from '../components/ScanBurst';
import { MorphLabel } from '../components/MorphButton';
import { mockLimit } from '../lib/mockLimits';

const EMBED = new URLSearchParams(window.location.search).get('embed') === '1';
if (EMBED) {
  document.documentElement.classList.add('is-embed');
  let last = false;
  const report = () => {
    const open = Boolean(document.querySelector('.overlay, .quick-sheet, .done-sheet, .focus-mode, .search-palette'));
    if (open !== last) { last = open; window.parent?.postMessage({ type: 'infotype:overlay', open }, window.location.origin); }
  };
  new MutationObserver(report).observe(document.body, { childList: true, subtree: true });
}
import { at, MatThumb, Scanner, span, startLabel, statusLabel, unitWord, type Active, type Material, type Sitting } from './Materials';
import { elapsedSec, pollActive, setPauseNow, togglePauseNow } from './materials-common';
import { homeworkLine } from '../components/PadTimer';
const localToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

type ScannedFolder = { id: string; code: string; name: string; subject: string; color: string; location: string; note: string };

type Client = {
  active: () => Promise<Active | null>;
  pause: (paused: boolean) => Promise<{ ok: boolean; active: Active | null }>;
  lookup: (code: string) => Promise<Material>;
  history: (id: string) => Promise<Sitting[]>;
  start: (id: string, useTimeLimit?: boolean) => Promise<unknown>;
  finish: (sid: string, body: { page_to?: number; done?: boolean; note?: string; units?: string[]; focus?: WatchReport | null }) => Promise<unknown>;
  insight: (id: string) => Promise<Insight>;
  units: (id: string) => Promise<MatUnit[]>;
  status: (id: string, status: 'done' | 'filed') => Promise<unknown>;
  open: () => Promise<Material[]>;
  match: (text: string, sig?: string) => Promise<(Material & { score: number })[]>;
  folderLookup: (code: string) => Promise<ScannedFolder>;
  folderItems: (id: string) => Promise<Material[]>;
  /** A 준비물 this label stands for (due next school day, not packed yet), or null. */
  supplyFor: (code: string) => Promise<DueSupply | null>;
  pack: (id: string, day: string) => Promise<unknown>;
  where: (code: string) => Promise<WhereInfo>;
  places: () => Promise<string[]>;
  move: (code: string, location: string) => Promise<WhereInfo>;
  homework: (id: string) => Promise<Homework>;
  routines: () => Promise<{ id: string; title: string }[]>;
  linkRoutine: (id: string, routineId: string) => Promise<Homework>;
  linkAcademy: (title: string, routineId: string) => Promise<{ ok: boolean; linked: number }>;
  noHomework: (id: string, promptKey?: string) => Promise<Homework>;
  editHomework: (id: string, taskId: string, ranges: { from: number | null; to: number }[]) => Promise<Homework>;
  reopenHomework: (id: string, promptKey?: string) => Promise<Homework>;
  assign: (id: string, body: { page_from?: number | null; page_to?: number | null; due_date?: string; note?: string; prompt_key?: string; ranges?: { from: number | null; to: number }[] }) => Promise<{ title: string; nth: number }>;
  animation: (event: { event_key: string; title: string; kind: 'start' | 'done' | 'homework' | 'submit' | 'assign' }) => Promise<unknown>;
  resolve: (code: string, opts: { autostart?: boolean; skipSupply?: boolean }) => Promise<Resolved>;
  answers: (id: string, who?: string | null) => Promise<AnswerData>;
  answerMark: (id: string, key: string, answers: number[], seconds: number, who?: string | null) => Promise<AnswerMark & { key: number[] }>;
  answerClear: (id: string, who?: string | null) => Promise<unknown>;
  answerUnmark: (markId: string) => Promise<unknown>;
  /** The book a printed answer sheet's QR code belongs to. */
  sheet: (code: string) => Promise<{ id: string; title: string }>;
};
type HwTask = { id: string; title: string; due_date: string; routine_id?: string | null; material_page_from?: number | null; material_page_to?: number | null; material_range?: string | null; completed?: boolean };
type Homework = { registered?: HwTask | null; academy_name?: string | null; academy_start_time?: string | null; academy_date?: string | null; academy_started?: boolean; series: { page_to: number | null; count: number; last_title: string } | null; routine?: { id: string; title: string } | null; open: HwTask[]; current?: HwTask | null; fill?: HwTask | null; can_enter_next?: boolean; ask?: boolean; prompt_key?: string | null; prompt_done?: boolean; no_homework?: boolean };
type DueSupply = { id: string; title: string; subject: string; day: string; kind: 'material' | 'folder'; location?: string; supply?: string; total?: number; done?: number };

/** Signed in: the normal API. With the secret link: one POST per action to /calendar/feed/<token>.scan, no sign-in. */
function makeClient(token?: string): Client {
  if (!token) {
    return {
      active: () => get<Active | null>('/api/materials/active'),
      pause: (paused) => post('/api/materials/active/pause', { paused }),
      lookup: (code) => get<Material>(`/api/materials/lookup/${encodeURIComponent(code)}`),
      history: (id) => get<Sitting[]>(`/api/materials/${id}/history`),
      start: (id, useTimeLimit = false) => post(`/api/materials/${id}/start`, { use_time_limit: useTimeLimit }),
      finish: (sid, body) => post(`/api/materials/sessions/${sid}/finish`, body),
      insight: (id) => get<Insight>(`/api/materials/${id}/insight`),
      units: (id) => get<MatUnit[]>(`/api/materials/${id}/units`),
      status: (id, status) => patch(`/api/materials/${id}`, { status }),
      open: () => get<Material[]>('/api/materials/open'),
      match: (text, sig) => post<(Material & { score: number })[]>('/api/materials/match', { text, sig }),
      folderLookup: (code) => get<ScannedFolder>('/api/materials/folders/lookup/' + encodeURIComponent(code)),
      folderItems: (id) => get<Material[]>(`/api/materials/folders/${id}/items`),
      supplyFor: (code) => get<DueSupply | null>(`/api/supplies/for-code/${encodeURIComponent(code)}`),
      pack: (id, day) => post(`/api/supplies/${id}/pack-code`, { day }),
      where: (code) => get<WhereInfo>(`/api/materials/where/${encodeURIComponent(code)}`),
      places: () => get<string[]>('/api/materials/places'),
      move: (code, location) => post<WhereInfo>('/api/materials/move', { code, location }),
      homework: (id) => get<Homework>(`/api/materials/${id}/homework`),
      routines: () => get<{ id: string; title: string }[]>('/api/materials/routines-for-scan'),
      linkRoutine: (id, routineId) => post<Homework>(`/api/materials/${id}/homework/routine`, { routine_id: routineId }),
      linkAcademy: (title, routineId) => post('/api/materials/academy-links/by-title', { title, routine_id: routineId }),
      noHomework: (id, promptKey) => post<Homework>(`/api/materials/${id}/homework/none`, { prompt_key: promptKey }),
      editHomework: (id, taskId, ranges) => post<Homework>(`/api/materials/${id}/homework/edit`, { task_id: taskId, ranges }),
      reopenHomework: (id, promptKey) => post<Homework>(`/api/materials/${id}/homework/reopen`, { prompt_key: promptKey }),
      assign: (id, body) => post(`/api/materials/${id}/homework`, body),
      animation: (event) => post('/api/animations', event),
      resolve: (code, o) => post<Resolved>('/api/materials/resolve', { code, autostart: !!o.autostart, skip_supply: !!o.skipSupply }),
      answers: (id, who) => get<AnswerData>(`/api/materials/${id}/answers${who ? `?who=${encodeURIComponent(who)}` : ''}`),
      answerMark: (id, key, answers, seconds, who) => post(`/api/materials/${id}/answers/${key}/mark`, { answers, seconds, who: who ?? null }),
      answerClear: (id, who) => del(`/api/materials/${id}/answers/marks${who ? `?who=${encodeURIComponent(who)}` : ''}`),
      answerUnmark: (markId) => del(`/api/materials/answer-marks/${markId}`),
      sheet: (code) => get<{ id: string; title: string }>(`/api/materials/sheet/${encodeURIComponent(code)}`),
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
    pause: (paused) => call({ action: 'pause', paused }),
    lookup: (code) => call<Material>({ action: 'lookup', code }),
    history: (id) => call<Sitting[]>({ action: 'history', id }),
    start: (id, useTimeLimit = false) => call({ action: 'start', id, use_time_limit: useTimeLimit }),
    finish: (sid, body) => call({ action: 'finish', sid, ...body }),
    insight: (id) => call<Insight>({ action: 'insight', id }),
    units: (id) => call<MatUnit[]>({ action: 'units', id }),
    status: (id, status) => call({ action: 'status', id, status }),
    open: () => call<Material[]>({ action: 'open' }),
    match: (text, sig) => call<(Material & { score: number })[]>({ action: 'match', text, sig }),
    folderLookup: (code) => call<ScannedFolder>({ action: 'folder-lookup', code }),
    folderItems: (id) => call<Material[]>({ action: 'folder-items', id }),
    supplyFor: (code) => call<DueSupply | null>({ action: 'supply', code }),
    pack: (id, day) => call({ action: 'pack', id, day }),
    where: (code) => call<WhereInfo>({ action: 'where', code }),
    places: () => call<string[]>({ action: 'places' }),
    move: (code, location) => call<WhereInfo>({ action: 'move', code, location }),
    homework: (id) => call<Homework>({ action: 'homework', id }),
    routines: () => call<{ id: string; title: string }[]>({ action: 'routines' }),
    linkRoutine: (id, routineId) => call<Homework>({ action: 'routine-link', id, routine_id: routineId }),
    linkAcademy: (title, routineId) => call({ action: 'academy-link', title, routine_id: routineId }),
    noHomework: (id, promptKey) => call<Homework>({ action: 'homework-none', id, prompt_key: promptKey }),
    editHomework: (id, taskId, ranges) => call<Homework>({ action: 'homework-edit', id, task_id: taskId, ranges }),
    reopenHomework: (id, promptKey) => call<Homework>({ action: 'homework-reopen', id, prompt_key: promptKey }),
    assign: (id, body) => call({ action: 'assign', id, ...body }),
    animation: (event) => call({ action: 'animation', ...event }),
    resolve: (code, o) => call<Resolved>({ action: 'resolve', code, autostart: !!o.autostart, skip_supply: !!o.skipSupply }),
    answers: (id, who) => call<AnswerData>({ action: 'answers', id, who: who ?? null }),
    answerMark: (id, key, answers, seconds, who) => call({ action: 'answer-mark', id, key, answers, seconds, who: who ?? null }),
    answerClear: (id, who) => call({ action: 'answer-clear', id, who: who ?? null }),
    answerUnmark: (markId) => call({ action: 'answer-unmark', id: markId }),
    sheet: (code) => call<{ id: string; title: string }>({ action: 'sheet', code }),
  };
}
/** What one scanned code turned out to be, in a single answer from the server. */
type Resolved = { supply?: DueSupply; folder?: ScannedFolder; material?: Material | null; homework?: Homework | null; started?: unknown };
const ClientContext = createContext<Client>(makeClient());
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const dayLabel = (d: string) => { const t = new Date(d + 'T00:00:00+09:00'); return `${t.getMonth() + 1}월 ${t.getDate()}일 (${WEEK[t.getDay()]})`; };

/**
 * 빠른 스캔 — the fast lane for 자료함: the camera is on as soon as the page opens.
 * Scan a book or printout → see where it was left → start → (study) → enter the page reached → back to scanning.
 */
export default function ScanStudy({ token }: { token?: string }) {
  const client = useMemo(() => makeClient(token), [token]);
  // ?pad=1 — this device shows the timer. Otherwise the scan screen (a phone's own camera opens it with ?c=CODE).
  const mode: 'normal' | 'pad' = new URLSearchParams(window.location.search).get('pad') === '1' ? 'pad' : 'normal';
  return (
    <ClientContext.Provider value={client}>
      {mode === 'pad' ? <PadView key="pad" token={token} /> : <ScanFlow key="normal" linked={Boolean(token)} />}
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
  const { data: active } = useQuery({ queryKey: ['material-active'], queryFn: () => pollActive(qc, () => client.active()), refetchInterval: (q) => (q.state.data === null ? 10000 : 1500), refetchIntervalInBackground: false, staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  // A single stale/null poll must not unmount the timer or falsely announce completion.
  const [visibleActive, setVisibleActive] = useState<Active | null>(null);
  // A brief empty poll must never bring the camera back while a study session is running.
  // Keep the study view latched until the API has reported no active session continuously.
  useEffect(() => {
    if (active) { setVisibleActive(active); return; }
    const timer = window.setTimeout(() => setVisibleActive(null), 3500);
    return () => window.clearTimeout(timer);
  }, [active]);
  // ScanBurstHost is the single source of start/completion animations; avoid a duplicate polling banner.

  if (visibleActive) {
    return (
      <div className="scan-page pad-page">
        <div className="scan-top"><h1>패드에서 공부</h1>{token ? null : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}</div>
        <Running key={visibleActive.id} active={visibleActive} autoFocus onDone={() => { setVisibleActive(null); void qc.invalidateQueries({ queryKey: ['material-active'] }); }} />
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

function ScanFlow({ linked }: { linked: boolean }) {
  const [camOn, setCamOn] = useState(() => !(EMBED && new URLSearchParams(window.location.search).get('idle') === '1'));
  useEffect(() => {
    if (!EMBED) return;
    const on = (e: MessageEvent) => { if (e.origin === window.location.origin && e.data?.type === 'infotype:cam') setCamOn(Boolean(e.data.on)); };
    window.addEventListener('message', on);
    window.parent?.postMessage({ type: 'infotype:ready' }, window.location.origin);
    return () => window.removeEventListener('message', on);
  }, []);
  const client = useContext(ClientContext);
  const qc = useQueryClient();
  const toast = useToast();
  const run = useAction();
  const { data: active } = useQuery({ queryKey: ['material-active'], queryFn: () => pollActive(qc, () => client.active()), refetchInterval: (q) => (q.state.data === null ? 10000 : 1500), refetchIntervalInBackground: false, staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  // Keep the scanner/timer mounted through brief stale null responses from the API.
  const [visibleActive, setVisibleActive] = useState<Active | null>(null);
  const studyLock = useRef(false);
  // A book answer sheet: its QR names the book, then the camera scans the marked sheet and it is graded.
  const [sheetScan, setSheetScan] = useState<{ id: string; title: string; code: string } | null>(null);
  const [sheet, setSheet] = useState<{ id: string; title: string; photo: Blob } | null>(null);
  async function onSheet(code: string) {
    const m = await client.sheet(code).catch(() => null);
    if (!m) { toast('이 답안지의 자료를 찾지 못했어요', 'error'); setScanKey((k) => k + 1); return; }
    setSheetScan({ id: m.id, title: m.title, code });
  }
  useEffect(() => {
    if (active) { setVisibleActive(active); return; }
    // Do not return to the scanner during a transient empty active-session response.
    if (studyLock.current) return;
    const timer = window.setTimeout(() => setVisibleActive(null), 3500);
    return () => window.clearTimeout(timer);
  }, [active]);
  // A finish on the iPad is announced through the shared animation stream.
  // Keep the phone's study view mounted for the complete animation, then restore its scanner.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onRemoteFinish = (event: Event) => {
      const detail = (event as CustomEvent).detail as { kind?: string; event_key?: string } | undefined;
      if (detail?.kind !== 'submit' && detail?.kind !== 'homework') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        studyLock.current = false;
        setVisibleActive(null);
        setScanKey((key) => key + 1);
        void qc.invalidateQueries({ queryKey: ['material-active'] });
      }, BURST_MS);
    };
    window.addEventListener('infotype:scan-burst', onRemoteFinish);
    return () => {
      window.removeEventListener('infotype:scan-burst', onRemoteFinish);
      if (timer) clearTimeout(timer);
    };
  }, [qc]);
  // Do not infer completion from polling: brief null responses after a QR scan
  // can otherwise fire a false blue "submitted" animation over the scan confirmation.

  const [item, setItem] = useState<{ m: Material; viaCamera: boolean } | null>(null);
  const [folder, setFolder] = useState<ScannedFolder | null>(null);
  const [scanKey, setScanKey] = useState(0);
  // Without a label: candidates from a photo, or the list of printouts still to do.
  const [pickFrom, setPickFrom] = useState<{ title: string; items: Material[] } | null>(null);
  // A label that is also tomorrow's 준비물: ask to pack it first (the usual scan stays one tap away).
  const [supply, setSupply] = useState<{ s: DueSupply; code: string } | null>(null);
  const [packedOk, setPackedOk] = useState(false);
  // 밤 11시~새벽 1시: every scan first asks where it goes.
  const [night, setNight] = useState<{ code: string; info: WhereInfo; places: string[] } | null>(null);
  const [moving, setMoving] = useState(false);
  async function askNight(code: string) {
    const info = await client.where(code).catch(() => null);
    if (!info) return false;
    const places = await client.places().catch(() => ['가방', '스카 사물함']);
    setNight({ code, info, places });
    return true;
  }

  // Opened from a label read by the phone's own Camera app (…/s/<link>?c=CODE):
  // the item is in hand, so it starts right away (and shows on a pad that has the site open).
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('c');
    if (!code) return;
    window.history.replaceState(null, '', window.location.pathname);
    void (async () => {
      if (isMoveNight() && await askNight(code)) return;
      studyLock.current = true;
      const r = await client.resolve(code, { autostart: true }).catch(() => null);
      studyLock.current = false;
      if (r?.supply) { setSupply({ s: r.supply, code }); return; }
      if (r?.started && r.material) {
        studyLock.current = true; navigator.vibrate?.([40, 60, 40]);
        scanBurst(r.material.title, 'start', (event) => client.animation(event));
        void qc.invalidateQueries({ queryKey: ['material-active'] });
        return;
      }
      await onCode(code, true, false, r);
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Android Chrome: holding a sticker to the phone while this page is open works too.



  async function onCode(code: string, viaCamera: boolean, skipSupply = false, known?: Resolved | null) {
    if (studyLock.current || visibleActive) { setScanKey((k) => k + 1); return; }
    if (!skipSupply && isMoveNight() && await askNight(code)) return;
    // One request answers everything (준비물, L자파일, 자료, 숙제) and, when nothing needs asking, starts at once.
    // A scan with the camera goes straight into studying once the homework for the class is entered.
    const autostart = viaCamera;
    let r: Resolved | null = known ?? null;
    if (!r) {
      studyLock.current = true;
      try { r = await client.resolve(code, { autostart, skipSupply }); }
      catch (e) { studyLock.current = false; toast((e as Error).message, 'error'); setScanKey((k) => k + 1); return; }
      studyLock.current = false;
    }
    if (r.supply && !skipSupply) { setSupply({ s: r.supply, code }); return; }
    // L-file labels win over material aliases: an L-file may share an older B-/P- code on purpose.
    if (r.folder) { setFolder(r.folder); return; }
    try {
      const m = r.material;
      if (!m) throw new Error('unknown');
      if (r.homework) qc.setQueryData(['material-homework', m.id], r.homework);
      if (r.started) {
        studyLock.current = true;
        navigator.vibrate?.([40, 60, 40]);
        scanBurst(m.title, 'start', (event) => client.animation(event));
        void qc.invalidateQueries({ queryKey: ['material-active'] });
        return;
      }
      setItem({ m, viaCamera });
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

  async function start(m: Material, useTimeLimit = false) {
    studyLock.current = true;
    if (await run(() => client.start(m.id, useTimeLimit))) {
      scanBurst(m.title, 'start', (event) => client.animation(event));
      setItem(null);
      await qc.invalidateQueries({ queryKey: ['material-active'] });
    } else {
      studyLock.current = false;
    }
  }

  // Never wait on the server before showing the camera: a sleeping API can take a while to wake.

  return (
    <div className="scan-page">
      <div className="scan-top">
        <h1>{linked ? '스캔' : '자료함 스캔'}</h1>
        {linked ? (EMBED ? null : <a href="/" className="btn btn-sm btn-ghost">사이트</a>) : <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>}
      </div>
      {night ? (
        <NightMove info={night.info} places={night.places} busy={moving}
          onMove={async (place) => {
            setMoving(true);
            const r = await run(() => client.move(night.code, place));
            setMoving(false);
            if (r) { navigator.vibrate?.([30, 50, 30]); scanBurst(`${r.name} → ${place}`, 'done', (event) => client.animation(event)); setNight(null); setScanKey((k) => k + 1); }
          }}
          onSkip={() => { const c = night.code; setNight(null); void onCode(c, true, true); }} />
      ) : supply ? (
        <div className={`scan-card supply-card${packedOk ? ' is-packed' : ''}`}>
          <div className="supply-hero">
            <span className="supply-hero__ic"><Backpack /></span>
            <span className="supply-hero__day">{dayLabel(supply.s.day)} 준비물</span>
            <b className="supply-hero__title">{supply.s.title}</b>
            <span className="supply-hero__meta">{supply.s.total && supply.s.total > 1 ? `${supply.s.supply} · 자료 ${supply.s.done ?? 0}/${supply.s.total} 챙김` : `${supply.s.kind === 'folder' ? 'L자파일' : '자료함'}${supply.s.subject ? ` · ${supply.s.subject}` : ''}`}</span>
          </div>
          <div className="supply-move" aria-label="위치가 바뀌어요">
            <span className="supply-move__from"><small>지금</small><b>{supply.s.location || '자리 미정'}</b></span>
            <span className="supply-move__arrow" aria-hidden><ChevronRight /></span>
            <span className="supply-move__to"><small>챙기면</small><b>가방</b></span>
          </div>
          <button className="btn btn-primary btn-lg btn-block" onClick={async () => {
            if (packedOk) return;
            if (await run(() => client.pack(supply.s.id, supply.s.day))) {
              navigator.vibrate?.([30, 50, 30]);
              scanBurst(supply.s.title, 'pack');
              setPackedOk(true);
              setTimeout(() => { setPackedOk(false); setSupply(null); setScanKey((k) => k + 1); }, 900);
            }
          }}><Backpack /> 챙겼어요</button>
          <button className="btn btn-ghost btn-block supply-alt" onClick={() => { const c = supply.code; setSupply(null); void onCode(c, true, true); }}>준비물 말고 공부 시작하기</button>
        </div>
      ) : visibleActive ? (
        <Running active={visibleActive} onDone={() => { studyLock.current = false; setVisibleActive(null); setScanKey((k) => k + 1); void qc.invalidateQueries({ queryKey: ['material-active'] }); }} />
      ) : folder ? (
        <FolderReady folder={folder} onBack={() => { setFolder(null); setScanKey((k) => k + 1); }} onSelect={(m) => { setFolder(null); setItem({ m, viaCamera: false }); }} />
      ) : item ? (
        <Ready item={item.m} viaCamera={item.viaCamera} onStart={(useTimeLimit) => start(item.m, useTimeLimit)} onBack={() => { setItem(null); setScanKey((k) => k + 1); }} onStatus={async (status) => {
          if (await run(() => client.status(item.m.id, status), '바꿨어요.')) { setItem(null); setScanKey((k) => k + 1); }
        }} />
      ) : pickFrom ? (
        <PickList title={pickFrom.title} items={pickFrom.items}
          onPick={(m) => { setPickFrom(null); setItem({ m, viaCamera: false }); }}
          onBack={() => { setPickFrom(null); setScanKey((k) => k + 1); }} />
      ) : (
        <div className="scan-alt">
          {camOn && !sheetScan && !sheet ? <Scanner key={scanKey} onCode={onCode} onSheet={onSheet} hint="" /> : <div className="scan-cam-idle" aria-hidden />}
          {sheetScan && <SheetCamera title={sheetScan.title} book={{ title: sheetScan.title, code: sheetScan.code }} onClose={() => { setSheetScan(null); setScanKey((k) => k + 1); }} onCapture={(photo) => { setSheet({ id: sheetScan.id, title: sheetScan.title, photo }); setSheetScan(null); }} />}
          {sheet && <Dialog title={`${sheet.title} 채점`} onClose={() => { setSheet(null); setScanKey((k) => k + 1); }}><BookOmr photo={sheet.photo} api={{ keys: (who) => client.answers(sheet.id, who), mark: (key, answers, seconds, who) => client.answerMark(sheet.id, key, answers, seconds, who), clear: (who) => client.answerClear(sheet.id, who), unmark: (m) => client.answerUnmark(m) }} /></Dialog>}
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
      <div className="scan-result-kicker"><span className="scan-result-check"><Check size={13} strokeWidth={3} /></span> L자파일 QR 스캔 완료 <span className="scan-result-code">{folder.code}</span></div>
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

function Ready({ item, viaCamera, onStart, onBack }: { item: Material; viaCamera: boolean; onStart: (useTimeLimit: boolean) => void; onBack: () => void; onStatus: (s: 'done' | 'filed') => void }) {
  const client = useContext(ClientContext);
  const { data: history } = useQuery({ queryKey: ['material-history', item.id], queryFn: () => client.history(item.id) });
  const isBook = item.kind === 'book';
  const last = history?.[0];
  const { data: insight } = useQuery({ queryKey: ['material-insight', item.id], queryFn: () => client.insight(item.id) });
  const pct = item.pages_total ? Math.min(100, Math.round(((item.pages_done ?? 0) / item.pages_total) * 100)) : null;
  return (
    <div className="scan-card scan-result-content">
      <div className="scan-result-kicker"><span className="scan-result-check"><Check size={13} strokeWidth={3} /></span> {viaCamera ? 'QR 스캔 완료' : '자료 미리보기'} <span className="scan-result-code">{item.code}</span></div>
      <div className="scan-result-hero">
        <MatThumb m={item} large />
        <div className="scan-result-heading">
          <span className="scan-result-kind">{item.kind === 'book' ? '책' : item.kind === 'print' ? '프린트' : '자료'}{item.subject ? ` · ${item.subject}` : ''}</span>
          <b>{item.title}</b><small>{[item.location && item.location, statusLabel(item)].filter(Boolean).join(' · ')}</small>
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
      <HomeworkBlock item={item} enabled={viaCamera} />
      <InsightView data={insight} />
      {item.page_text && <details className="scan-result-ocr"><summary>첫 장에서 읽은 내용 보기</summary><p>{item.page_text}</p></details>}
      {item.note && <p className="mat-last-note">메모 · {item.note}</p>}
      {last?.note && <p className="mat-last-note">지난 학습 메모 · {last.note}</p>}
      <p className="small muted">{last ? `지난번 ${new Date(last.started_at).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' })} · ${last.minutes ?? 0}분${isBook && last.page_to != null ? ` · ${span(item, last.page_from ?? 0, last.page_to)}` : ''}` : '처음 시작해요.'}</p>
      {viaCamera
        ? item.time_limit_minutes && item.kind === 'book' ? <div className="stack"><small className="muted">이 책의 기본 제한시간 · {item.time_limit_minutes}분</small><button className="btn btn-primary btn-lg btn-block" onClick={() => onStart(true)}>제한시간 {item.time_limit_minutes}분으로 시작</button><button className="btn btn-block" onClick={() => onStart(false)}>시간 제한 없이 시작</button></div> : <button className="btn btn-primary btn-lg btn-block" onClick={() => onStart(false)}>{isBook ? startLabel(item) : item.kind === 'print' ? '프린트 학습 시작' : '자료 학습 시작'}</button>
        : <button className="btn btn-primary btn-lg btn-block" onClick={onBack}><ScanLine /> 카메라로 찍고 시작</button>}
      <button type="button" className="scan-again" onClick={onBack}><ScanLine size={18} />다시 찍기</button>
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
  // Empty until typed: the field shows where the sitting started as a hint, never a stray 0.
  const [pageText, setPageText] = useState('');
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const { data: hwNow } = useQuery({ queryKey: ['material-homework', active.material_id], queryFn: () => client.homework(active.material_id), refetchInterval: 30000, refetchIntervalInBackground: false });
  const hwLine = homeworkLine(hwNow);
  const paused = Boolean(active.paused_at);
  const sec = elapsedSec(active, now);
  const pausing = false;
  function togglePause() {
    togglePauseNow(qc, active, (p) => client.pause(p));
  }

  const clock = `${Math.floor(sec / 3600) ? `${Math.floor(sec / 3600)}:` : ''}${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  const isBook = active.kind === 'book';
  // Signed-in and token-based scanners both receive this server-authoritative clock.
  const { data: fetchedExam } = useQuery({ queryKey: ['mock-exam-for', active.material_id], queryFn: () => get<{ id: string; material_id: string | null; subject: string; title: string; answer_key: number[]; started_at?: string }[]>('/api/mock-exams').then((l) => l.find((x) => x.material_id === active.material_id) ?? null).catch(() => null), staleTime: 60_000, enabled: !active.mock_exam });
  const exam = active.mock_exam ?? fetchedExam;
  // Face down runs the sitting, lifting it pauses (only after it was laid face down once, so a pad lying on the desk is left alone).
  // Leaving for another app pauses it, and coming back resumes what that pause stopped.
  // Face down to keep going is a choice: turning it on is when the phone asks for motion access.
  const isPhone = useMemo(() => Boolean(window.matchMedia?.('(pointer: coarse) and (max-width: 640px)').matches), []);
  const [flipOn, setFlipOn] = useState(() => { try { return localStorage.getItem('infotype.flip') === '1'; } catch { return false; } });
  const toggleFlip = async () => {
    const v = !flipOn;
    if (v && !(await askMotionNow())) return;
    setFlipOn(v);
    try { localStorage.setItem('infotype.flip', v ? '1' : '0'); } catch { /* private */ }
  };
  useFlipAndAway(!exam, (p) => setPauseNow(qc, active, (x) => client.pause(x), p), () => Boolean((qc.getQueryData<Active | null>(['material-active']) ?? active).paused_at), flipOn && isPhone);
  // The front camera keeps an eye on the sitting (nothing is shown or sent; only the numbers are kept with it).
  // Always on while a sitting runs on the pad (a phone lies face down instead).
  const watchOn = useMemo(() => !window.matchMedia?.('(pointer: coarse) and (max-width: 640px)').matches, []);
  const watch = useStudyWatch(watchOn, {
    autoPause: !exam,
    onPause: (p) => setPauseNow(qc, active, (x) => client.pause(x), p),
    isPaused: () => Boolean((qc.getQueryData<Active | null>(['material-active']) ?? active).paused_at),
  });
  const watchLine = watch.state !== 'off' ? <WatchPanel state={watch.state} stats={watch.stats} live={watch.live} onRetry={watch.retry} /> : null;
  const limit = exam ? ((exam as { duration_minutes?: number }).duration_minutes ?? mockLimit(exam.subject, exam)) : (active.time_limit_minutes ?? 0);
  const examElapsed = exam && 'started_at' in exam && exam.started_at ? Math.max(0, Math.floor((now - Date.parse(exam.started_at)) / 1000)) : sec;
  const left = Math.max(0, limit * 60 - (exam ? examElapsed : sec));
  const fmt = (n: number) => `${Math.floor(n / 3600) ? `${Math.floor(n / 3600)}:` : ''}${String(Math.floor((n % 3600) / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

  const [omr, setOmr] = useState(false);
  const { data: answerData } = useQuery({ queryKey: ['material-answers', active.material_id], queryFn: () => client.answers(active.material_id), staleTime: 30_000, retry: 2 });
  const hasKey = Boolean(answerData?.items.length);
  const { data: units } = useQuery({ queryKey: ['material-units', active.material_id], queryFn: () => client.units(active.material_id) });
  const [focus, setFocus] = useState(autoFocus);
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const handedIn = useRef(false);
  const finishLock = useRef(false);
  const [finishing, setFinishing] = useState(false);
  const [limitNotice, setLimitNotice] = useState(false);
  useEffect(() => {
    if (exam && limit && left === 0 && !handedIn.current) { handedIn.current = true; navigator.vibrate?.([300, 150, 300]); void finish({ done: true }); }
    if (!exam && active.time_limit_minutes && left === 0 && !limitNotice) { setLimitNotice(true); navigator.vibrate?.([300, 150, 300]); }
  }, [exam, limit, left, focus, active.time_limit_minutes, limitNotice]); // eslint-disable-line react-hooks/exhaustive-deps
  async function finish(body: { page_to?: number; done?: boolean }) {
    if (finishLock.current) return;
    finishLock.current = true;
    setFinishing(true);
    const exam = await get<{ id: string; material_id: string | null }[]>('/api/mock-exams')
      .then((l) => l.find((x) => x.material_id === active.material_id)).catch(() => undefined);
    const r = await run(() => client.finish(active.id, { ...body, note: note.trim() || undefined, units: picked.length ? picked : undefined, focus: watchOn ? watch.report() : undefined }));
    if (r) {
      for (const k of ['materials', 'materials-today', 'material-units', 'material-insight', 'material-history', 'material-days', 'material-tasks', 'tasks', 'study', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
      // The server decides homework completion from the task rows it actually
      // completed during this save. Do not infer it from a stale client-side poll.
      const homeworkCompleted = Boolean((r as { homework?: { title: string; count: number } | null }).homework);
      // A mock exam goes straight on to OMR grading.
      const examId = (active as Active & { mock_exam?: { id: string } }).mock_exam?.id ?? exam?.id;
      if (examId) { window.location.assign(`/mock-exams?grade=${encodeURIComponent(examId)}`); return; }
      scanBurst(active.title, homeworkCompleted ? 'homework' : 'submit', (event) => client.animation(event));
      onDone();
    } else {
      finishLock.current = false;
      setFinishing(false);
    }
  }


  const start = (active.page_from ?? active.pages_done ?? 0) + (round ? 1 : 0);
  const shownPage = pageText === '' ? start : Number(pageText);
  const bump = (n: number) => setPageText(String(Math.max(0, shownPage + n)));
  const ring = limit ? left / (limit * 60) : (sec % 3600) / 3600;
  // A book with an answer key asks for its OMR when the sitting is handed in; closing it hands in without one.
  const [handing, setHanding] = useState<{ page_to?: number; done?: boolean } | null>(null);
  function handIn(body: { page_to?: number; done?: boolean }) {
    if (hasKey) { setHanding(body); return; }
    void finish(body);
  }
  const submitOmr = handing && (
    <Dialog title={`${active.title} 채점`} onClose={() => { const b = handing; setHanding(null); void finish(b); }}>
      <BookOmr autoNext want={roundsOf(active, handing.page_to)} api={{ keys: () => client.answers(active.material_id), mark: (key, answers, seconds) => client.answerMark(active.material_id, key, answers, seconds) }} onFinish={() => { const b = handing; setHanding(null); void finish(b); }} />
    </Dialog>
  );
  const finishUI = (isBook ? (
        <form className="run-page" onSubmit={(e) => { e.preventDefault(); handIn({ page_to: shownPage }); }}>
          <span className="run-page__q">{round ? '몇 회까지 했어요?' : '어디까지 했어요?'}</span>
          <div className="run-page__step">
            <button type="button" className="run-page__btn" aria-label="하나 빼기" onClick={() => bump(-1)}><Minus /></button>
            <label className="run-page__field">
              {!round && <span>p.</span>}
              <input type="text" inputMode="numeric" pattern="[0-9]*" placeholder={start ? String(start) : (round ? '회' : '쪽')} value={pageText}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setPageText(e.target.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 4))} aria-label={round ? '회차' : '쪽'} />
              {round && <span>회</span>}
            </label>
            <button type="button" className="run-page__btn" aria-label="하나 더하기" onClick={() => bump(1)}><Plus /></button>
          </div>
          <div className="run-page__chips">{(round ? [1, 2, 3] : [2, 5, 10, 20]).map((n) => <button type="button" key={n} onClick={() => bump(n)}>+{n}</button>)}</div>
          <button className="btn btn-primary btn-lg btn-block" disabled={finishing || (pageText === '' && start === 0)}>{pageText === '' && start === 0 ? (round ? '몇 회까지 했는지 적어 주세요' : '몇 쪽까지 했는지 적어 주세요') : `끝내기 · ${at(active, shownPage)} 저장`}</button>
          {watchLine}
        </form>
      ) : (
        <div className="stack">
          <button className="btn btn-primary btn-lg btn-block" disabled={finishing} onClick={() => handIn({ done: true })}>{finishing ? '저장 중…' : exam && limit ? '제출하기' : '다 풀었어요'}</button>
          {!(exam && limit) && <button className="btn btn-block" disabled={finishing} onClick={() => handIn({})}>아직 남았어요 (끝내기)</button>}
          {watchLine}
        </div>
      )
  );
  return (
    <div className="scan-card run-card">
      <div className="run-head">
        <MatThumb m={{ kind: active.kind, title: active.title, subject: active.subject ?? '', cover_url: active.cover_url ?? '' }} />
        <div className="run-head__txt"><b>{active.title}</b><small>{[active.subject, isBook && active.page_from != null ? (round ? `${active.page_from + 1}회째` : `p.${active.page_from}부터`) : null].filter(Boolean).join(' · ') || active.code}</small></div>
        <span className={`run-live${limit ? ' is-exam' : ''}${paused ? ' is-paused' : ''}`}><i />{limit ? '시험 중' : paused ? '일시정지' : '공부 중'}</span>
      </div>
      <div className={`run-dial${paused ? ' is-paused' : ''}${limit ? ' is-exam' : ''}${limit && left === 0 ? ' over' : ''}`}>
        <svg viewBox="0 0 120 120" aria-hidden><circle className="run-dial__track" cx="60" cy="60" r="54" /><circle className="run-dial__arc" cx="60" cy="60" r="54" style={{ strokeDashoffset: 339.3 * (1 - ring) }} /></svg>
        <div className="run-dial__in"><small>{limit ? '남은 시간' : '공부한 시간'}</small><b>{limit ? fmt(left) : clock}</b>{limit ? <small>제한 {limit}분</small> : null}</div>
      {limitNotice && <div className="notice notice-warn" role="status">설정한 제한시간이 끝났어요. 공부 기록은 유지돼요. 계속하거나 직접 끝내기를 눌러 주세요.</div>}
      </div>
      {hasKey && <button className="btn btn-block" onClick={() => setOmr(true)}>OMR 채점</button>}
      {submitOmr}
      {omr && <Dialog title={`${active.title} 채점`} onClose={() => setOmr(false)}><BookOmr api={{ keys: () => client.answers(active.material_id), mark: (key, answers, seconds) => client.answerMark(active.material_id, key, answers, seconds) }} /></Dialog>}
      {!exam && <button className={`btn btn-block run-pause${paused ? ' is-paused' : ''}`} disabled={pausing} onClick={() => void togglePause()}>{paused ? '다시 시작' : '일시정지'}</button>}
      {isPhone && !exam && (
        <SwitchRow checked={flipOn} onChange={() => void toggleFlip()}>폰 엎어 두면 계속 재기</SwitchRow>
      )}
      {!EMBED && <button className="btn btn-block run-focus" onClick={() => setFocus(true)}>{limit ? '시험 화면으로 보기' : '집중 모드 · 화면 켜 두기'}</button>}
      {focus && !EMBED && <FocusMode title={active.title} startedAt={exam && 'started_at' in exam && exam.started_at ? exam.started_at : active.started_at} onClose={() => setFocus(false)} limit={exam ? (limit || undefined) : undefined} finishLabel={exam ? '제출하기' : undefined} onFinish={exam && limit ? () => { setFocus(false); void finish({ done: true }); } : undefined} finishPanel={exam ? undefined : finishUI} subtitle={hwLine} pausedAt={active.paused_at ?? null} pausedSeconds={active.paused_seconds ?? 0} onPause={exam ? undefined : togglePause} pausing={pausing} timer={exam ? null : active.time_limit_minutes ?? null} below={watchLine} />}
      <HomeworkBlock item={{ ...active, id: active.material_id } as unknown as Material} />
      <FinishExtras units={units} picked={picked} onPick={setPicked} note={note} onNote={setNote} />
      {finishUI}
    </div>
  );
}

/** 반복 숙제: once a book's homework was finished by scanning, scanning it again asks for the next one. */
function HomeworkBlock({ item, enabled = true }: { item: Material; enabled?: boolean }) {
  const client = useContext(ClientContext);
  const qc = useQueryClient();
  const run = useAction();
  const { data: hw, refetch, isLoading } = useQuery({ queryKey: ['material-homework', item.id], queryFn: () => client.homework(item.id), refetchInterval: 30000, refetchIntervalInBackground: false });
  const isBook = item.kind === 'book';
  const start = (hw?.series?.page_to ?? item.pages_done ?? 0) + 1;
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [extra, setExtra] = useState<{ from: number; to: number }[]>([]);
  const [saved, setSaved] = useState(false);
  const [editTask, setEditTask] = useState<HwTask | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: routines } = useQuery({ queryKey: ['scan-routines'], queryFn: () => client.routines(), staleTime: 60_000 });
  // The academy name (not the timetable row ID or study duration) identifies the class.
  // Keep pending homework visible during study even after today's prompt was handled.
  if (isLoading || !hw) return null;
  // Looked up by code (not scanned): nothing to enter, but a class marked "숙제 없음" can still be put back.
  if (!enabled && !(hw.prompt_done && hw.no_homework)) return null;
  // 숙제 입력은 실제 연결된 반복 숙제/회차/학원 일정 또는 미완료 숙제가 있을 때만 노출.
  // 단순히 스캔한 책에는 숙제 지정 UI를 만들지 않는다.
  if (!hw.current && !hw.routine && !hw.series && !hw.fill) return null;
  const fill = hw.fill ?? null;
  const rangeOf = (t: HwTask | null) => t?.material_range ? t.material_range : t && (t.material_page_from != null || t.material_page_to != null)
    ? `${item.progress_unit === 'round' ? '회차' : '쪽'} ${t.material_page_from ?? t.material_page_to}–${t.material_page_to ?? t.material_page_from}`
    : '';
  // Academy-linked book before its class starts: show what is registered (if any).
  // Homework is only entered after the class starts — never show the form early.
  if (hw.academy_name && !hw.academy_started && !open) {
    const task = hw.current ?? hw.registered ?? fill ?? null;
    const range = rangeOf(task);
    return (
      <div className="hw-card is-open">
        <span className="hw-card__tag">{hw.academy_name}</span>
        <b>{task?.title ?? hw.routine?.title ?? '연결된 숙제'}</b>
        {range && <small>숙제 범위 · {range}</small>}
        <small>수업 전{hw.academy_start_time ? ` · ${hw.academy_start_time.slice(0, 5)} 시작` : ''}</small>
      </div>
    );
  }
  // This class's homework has been entered (or kept): show it, continue it — never re-ask.
  if (hw.current && !open && (hw.prompt_done || !hw.ask)) {
    const range = rangeOf(hw.current);
    return (
      <div className="hw-card is-open">
        <span className="hw-card__tag">미완료 숙제{hw.academy_name ? ` · ${hw.academy_name}` : ''}</span>
        <b>{hw.current.title}</b>
        {range && <small>해야 할 범위 · {range}</small>}
      </div>
    );
  }
  // This class's homework is done (or nothing to do): a quiet status, never a new form.
  if (hw.prompt_done && !open) {
    if (hw.no_homework) return (
      <div className="hw-card is-open">
        <span className="hw-card__tag">{hw.academy_name ?? '숙제'}</span>
        <b>이번 수업은 숙제 없음</b>
        <button type="button" className="hw-fix" disabled={busy} onClick={async () => {
          setBusy(true); const h = await run(() => client.reopenHomework(item.id, hw.prompt_key ?? undefined)); setBusy(false);
          if (h) { qc.setQueryData(['material-homework', item.id], h); setSaved(false); }
        }}>숙제 있었어요</button>
      </div>
    );
    if (hw.registered) {
      const range = rangeOf(hw.registered);
      return (
        <div className="hw-card is-open">
          <span className="hw-card__tag">{hw.registered.completed ? '숙제 완료' : '이번 숙제'}{hw.academy_name ? ` · ${hw.academy_name}` : ''}</span>
          <b>{hw.registered.title}</b>
          {range && <small>{hw.registered.completed ? '마친 범위' : '해야 할 범위'} · {range}</small>}
        </div>
      );
    }
    return null;
  }
  // The previous unfinished task must remain visible even when there is no
  // academy prompt key (for example, before today's class begins).
  // A prompt key is only required for entering/closing the next class homework.
  if (!editTask && (!hw.prompt_key || (hw.prompt_done && !hw.current))) return null;
  const isSeries = Boolean(hw.series || hw.routine || fill);
  const promptKey = hw.prompt_key ?? undefined;
  const roundMode = item.progress_unit === 'round';
  const nextStart = extra.length ? extra[extra.length - 1].to + 1 : start;
  const addRange = () => {
    if (!to.trim()) return;
    const f = from.trim() ? Number(from) : nextStart;
    const t = Number(to);
    if (t < f) return;
    setExtra((xs) => [...xs, { from: f, to: t }]);
    setFrom(''); setTo('');
  };
  // Books without a linked routine or an actual homework task stay free of homework UI.
  if (isBook && !isSeries && !open) return null;
  if (!isSeries && !open) return (
    <div className="hw-card is-next">
      <span className="hw-card__tag">숙제</span>
      <b>등록된 숙제가 없어요</b>
      {!!routines?.length && <>
        <div className="chips">{routines.map((r) => <button type="button" key={r.id} className="chip" onClick={async () => { const h = await run(() => client.linkRoutine(item.id, r.id)); if (h) { qc.setQueryData(['material-homework', item.id], h); void qc.invalidateQueries({ queryKey: ['tasks'] }); } }}>{r.title}에 넣기</button>)}</div></>}
      <button type="button" className="btn btn-sm hw-add" onClick={() => setOpen(true)}>숙제 입력하기</button>
    </div>
  );
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const pf = from.trim() ? Number(from) : isBook && to.trim() ? nextStart : null;
    const pt = to.trim() ? Number(to) : null;
    const all = [...extra, ...(pt != null ? [{ from: pf ?? pt, to: pt }] : [])];
    setBusy(true);
    if (editTask) {
      const h = all.length ? await run(() => client.editHomework(item.id, editTask.id, all)) : undefined;
      setBusy(false);
      if (h) {
        navigator.vibrate?.(12);
        qc.setQueryData(['material-homework', item.id], h);
        setEditTask(null); setOpen(false); setExtra([]); setFrom(''); setTo('');
        for (const k of ['tasks', 'dashboard', 'material-tasks', 'planner', 'homework-overview']) void qc.invalidateQueries({ queryKey: [k] });
      }
      return;
    }
    const r = await run(() => client.assign(item.id, all.length > 1
      ? { ranges: all, note: note.trim() || undefined, prompt_key: promptKey }
      : { page_from: all[0]?.from ?? pf, page_to: all[0]?.to ?? pt, note: note.trim() || undefined, prompt_key: promptKey }));
    setBusy(false);
    if (r) {
      navigator.vibrate?.([20, 40, 20, 40, 60]);
      setSaved(true);
      // 패드·폰 동기화: the other device shows the same animation and refreshes its homework card.
      scanBurst(item.title, 'assign', (event) => client.animation(event));
      qc.setQueryData<Homework>(['material-homework', item.id], (current) => current ? { ...current, prompt_done: true, ask: false } : current);
      for (const k of ['tasks', 'dashboard', 'material-tasks']) void qc.invalidateQueries({ queryKey: [k] });
      void refetch();
    }
  }
  return (
    <form className={`hw-card is-next${saved ? ' is-saved' : ''}`} onSubmit={save}>
      
      <div className="hw-head">
        <b>{editTask ? '숙제 범위 고치기' : hw.academy_date && hw.academy_date !== localToday() ? `${Number(hw.academy_date.slice(5, 7))}월 ${Number(hw.academy_date.slice(8, 10))}일 받은 숙제` : fill || isSeries ? '오늘 받은 숙제' : '받은 숙제'}</b>
        {hw.academy_name && <span className="hw-head__academy">{hw.academy_name}</span>}
      </div>
      {!editTask && hw.current && !saved ? (
        <div className="hw-prev">
          <span><small>이전 숙제</small><b>{rangeOf(hw.current) || hw.current.title}</b></span>
        </div>
      ) : !editTask && hw.series?.last_title && <small className="hw-last">지난번 · {hw.series.last_title}</small>}
      {isBook && extra.length > 0 && (
        <div className="hw-ranges">
          {extra.map((r, i) => (
            <button type="button" key={`${r.from}-${r.to}-${i}`} className="hw-range-chip" aria-label={`${r.from}–${r.to} 지우기`} onClick={() => setExtra((xs) => xs.filter((_, j) => j !== i))}>
              {r.from === r.to ? r.to : `${r.from}–${r.to}`}{roundMode ? '회차' : '쪽'}
              <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
            </button>
          ))}
        </div>
      )}
      {isBook && (
        <div className="hw-range">
          <label><span>시작 {roundMode ? '회차' : '쪽'}</span><input inputMode="numeric" pattern="[0-9]*" value={from} placeholder={String(nextStart)} onChange={(e) => setFrom(e.target.value.replace(/\D/g, ''))} /></label>
          <i aria-hidden>–</i>
          <label><span>끝 {roundMode ? '회차' : '쪽'}</span><input inputMode="numeric" pattern="[0-9]*" value={to} placeholder={roundMode ? '회차' : '쪽'} autoFocus={isSeries && !window.matchMedia?.('(pointer: coarse)').matches} onChange={(e) => setTo(e.target.value.replace(/\D/g, ''))} /></label>
        </div>
      )}
      {isBook && <button type="button" className="hw-add-range" disabled={!to.trim()} onClick={addRange}>범위 추가</button>}
      <input className="input" value={note} maxLength={120} placeholder={isBook ? '메모' : '숙제 내용'} onChange={(e) => setNote(e.target.value)} />
      <button className="btn btn-primary btn-block" disabled={busy || saved || (!to.trim() && !note.trim() && !extra.length)}><MorphLabel state={busy ? 'loading' : saved ? 'done' : 'idle'}>{editTask ? '고친 범위 저장' : '숙제 저장'}</MorphLabel></button>
      {editTask && <button type="button" className="btn btn-ghost btn-block" onClick={() => { setEditTask(null); setOpen(false); setExtra([]); setFrom(''); setTo(''); }}>취소</button>}
      {!editTask && hw.routine && hw.prompt_key && hw.ask && !saved && <button type="button" className="btn btn-ghost btn-block" disabled={busy} onClick={async () => {
        const h = await run(() => client.noHomework(item.id, hw.prompt_key ?? undefined));
        if (h) {
          navigator.vibrate?.(20); qc.setQueryData(['material-homework', item.id], h); for (const k of ['tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
          scanBurst(`${item.title} · 숙제 없음`, 'assign', (event) => client.animation(event));
        }
      }}>이번엔 숙제 없음</button>}
    </form>
  );
}

/** 바코드 없이 고르기: 찾기 + 과목으로 좁히고, 고르면 바로 시작할 수 있어요. */
function PickList({ title, items, onPick, onBack }: { title: string; items: Material[]; onPick: (m: Material) => void; onBack: () => void }) {
  const [q, setQ] = useState('');
  const [subj, setSubj] = useState('');
  const subjects = useMemo(() => [...new Set(items.map((m) => m.subject).filter(Boolean))], [items]);
  const key = q.trim().toLowerCase().replace(/\s+/g, '');
  const shown = items.filter((m) => (!subj || m.subject === subj) && (!key || `${m.title}${m.code}${m.subject}`.toLowerCase().replace(/\s+/g, '').includes(key)));
  return (
    <div className="scan-card pick-card">
      <div className="pick-head"><b>{title}</b><span>{shown.length}개</span></div>
      {items.length > 5 && <SearchField className="g-search" value={q} onValueChange={setQ} placeholder="이름이나 코드로 찾기" aria-label="자료 찾기" enterKeyHint="search" />}
      {subjects.length > 1 && (
        <div className="pick-subj">
          <button type="button" className={subj ? '' : 'on'} onClick={() => setSubj('')}>전체</button>
          {subjects.map((x) => <button type="button" key={x} className={subj === x ? 'on' : ''} onClick={() => setSubj(subj === x ? '' : x)}>{x}</button>)}
        </div>
      )}
      {shown.length ? (
        <div className="scan-pick">
          {shown.map((m) => (
            <button key={m.id} type="button" onClick={() => onPick(m)}>
              <MatThumb m={m} />
              <span><b>{m.title}</b><small>{[m.subject, m.kind === 'book' ? (m.pages_done ? at(m, m.pages_done) : '처음') : statusLabel(m), m.location].filter(Boolean).join(' · ')}</small></span>
              <ChevronRight className="pick-go" size={18} />
            </button>
          ))}
        </div>
      ) : <p className="small muted">{items.length ? '맞는 자료가 없어요.' : '남은 자료가 없어요.'}</p>}
      <button className="btn btn-ghost btn-block" onClick={onBack}><ScanLine /> 찍기</button>
    </div>
  );
}

/**
 * iOS lets a page read the phone's tilt only after asking, and only from a tap. Any tap on the scan screens asks once
 * (the scan button, the camera, 시작), so when a sitting starts right after a scan the flip already works.
 */
export async function askMotionNow(): Promise<boolean> {
  const D = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
  if (!D?.requestPermission) return true;
  try { return (await D.requestPermission()) === 'granted'; } catch { return false; }
}

/** The 회차 a sitting covered, for a book counted by 회차 (from where it started to where it was handed in). */
function roundsOf(a: { progress_unit?: string | null; page_from?: number | null }, to?: number) {
  if (a.progress_unit !== 'round' || to == null) return undefined;
  const from = (a.page_from ?? 0) + 1;
  return to >= from && to - from < 40 ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : undefined;
}

/**
 * Face down nobody looks at the screen: it goes black at once (no light from an OLED screen), and the keep-awake lock
 * is let go so the phone can turn its screen off and save battery. Lifting it brings everything back.
 */
function faceDown(on: boolean) {
  let cover = document.getElementById('face-down-cover');
  if (on && !cover) {
    cover = document.createElement('div');
    cover.id = 'face-down-cover';
    cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#000;';
    document.body.appendChild(cover);
  } else if (!on && cover) cover.remove();
  window.dispatchEvent(new CustomEvent('infotype:face-down', { detail: { on } }));
  // Inside the timetable page the page around this frame goes black too.
  if (window.parent !== window) window.parent.postMessage({ type: 'infotype:face-down', on }, window.location.origin);
}

function useFlipAndAway(enabled: boolean, setPaused: (paused: boolean) => void, isPaused: () => boolean, flipOn = false) {
  const set = useRef(setPaused);
  set.current = setPaused;
  const paused = useRef(isPaused);
  paused.current = isPaused;
  useEffect(() => {
    if (!enabled) return;
    let listening = false;
    let down = false;
    let flipped = false;
    let awayPaused = false;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const orient = (e: DeviceOrientationEvent) => {
      if (e.beta == null) return;
      const now = Math.abs(e.beta) > 150 && Math.abs(e.gamma ?? 0) < 30;
      if (now === down) return;
      down = now;
      clearTimeout(wait);
      wait = setTimeout(() => {
        if (down) { flipped = true; navigator.vibrate?.(30); set.current(false); }
        else if (flipped) { navigator.vibrate?.([20, 60, 20]); set.current(true); }
        faceDown(down);
      }, 700);
    };
    const listen = () => { if (listening) return; listening = true; window.addEventListener('deviceorientation', orient); };
    // Allowed before: events come without asking. Otherwise iOS asks on the first touch on this screen.
    const probe = (e: DeviceOrientationEvent) => { if (e.beta != null) { window.removeEventListener('deviceorientation', probe); listen(); } };
    if (flipOn) window.addEventListener('deviceorientation', probe);
    const vis = () => {
      if (document.hidden) {
        // Face down the screen turns off by itself: that is studying, not leaving.
        // Only a running sitting is paused here, so coming back never starts one I had paused myself.
        if (down || paused.current()) return;
        awayPaused = true;
        set.current(true);
      } else if (awayPaused) {
        awayPaused = false;
        set.current(false);
      }
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearTimeout(wait);
      faceDown(false);
      window.removeEventListener('deviceorientation', probe);
      window.removeEventListener('deviceorientation', orient);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [enabled, flipOn]);
}

/** Under 끝내기: what the camera is seeing now and how the sitting has gone so far. */
function WatchPanel({ state, stats: s, live, onRetry }: { state: WatchState; stats: WatchStats; live: WatchLive | null; onRetry: () => void }) {
  const broken = state === 'error' || state === 'denied' || state === 'nocam' || state === 'stuck';
  const t = (sec: number) => { const v = Math.round(sec); return v >= 3600 ? `${Math.floor(v / 3600)}시간 ${Math.floor((v % 3600) / 60)}분` : v >= 60 ? `${Math.floor(v / 60)}분 ${v % 60}초` : `${v}초`; };
  const ready = state !== 'loading' && state !== 'calibrating' && !broken;
  const bad = (x: boolean) => (x ? ' is-bad' : '');
  return (
    <div className={`watch-panel is-${state}`} aria-live="polite">
      <FaceGlyph state={state} live={live} />
      <div className="watch-now">
        <span className="watch-dot" />
        <b>{watchLabel[state]}</b>
        {ready && live && <span className="num">{t(live.inState)}째</span>}
        {live?.autoPaused && <span className="watch-tag">자동 정지</span>}
        {broken && <button type="button" className="btn btn-sm watch-retry" onClick={onRetry}>다시 켜기</button>}
      </div>
      {ready && live && (
        <div className="watch-sense">
          <span className={bad(!live.face)}>얼굴 {live.face ? (live.faces > 1 ? `${live.faces}명` : '보임') : live.person ? '숙임' : '없음'}</span>
          <span className={bad(live.eyes != null && live.eyes < 50)}>눈 {live.eyes == null ? '-' : `${live.eyes}%`}</span>
          <span className={bad(live.dir === '왼쪽' || live.dir === '오른쪽' || live.dir === '위')}>고개 {live.dir || '-'}</span>
          <span className={bad(live.phone)}>폰 {live.phone ? '보임' : '없음'}</span>
        </div>
      )}
      {ready && (
        <div className="watch-score">
          <b className="num">{s.score == null ? '-' : `${s.score}%`}</b>
          <span>집중 {t(s.focused)} / {t(s.seconds)}{s.longestFocus >= 60 ? ` · 최장 ${t(s.longestFocus)}` : ''}</span>
        </div>
      )}
      {ready && (
        <div className="watch-counts">
          <span className={bad(s.awayTimes > 0)}>자리 비움 {s.awayTimes}번{s.away >= 1 ? ` ${t(s.away)}` : ''}</span>
          <span className={bad(s.drowsyTimes > 0)}>졸음 {s.drowsyTimes}번{s.drowsy >= 1 ? ` ${t(s.drowsy)}` : ''}</span>
          <span className={bad(s.phoneTimes > 0)}>폰 {s.phoneTimes}번{s.phone >= 1 ? ` ${t(s.phone)}` : ''}</span>
          <span className={bad(s.lookingTimes > 0)}>딴 곳 {s.lookingTimes}번{s.looking >= 1 ? ` ${t(s.looking)}` : ''}</span>
          <span>하품 {s.yawns}번</span>
          <span>깜빡임 {s.blinksPerMin}/분</span>
          {s.autoPauses > 0 && <span>자동 정지 {s.autoPauses}번</span>}
        </div>
      )}
    </div>
  );
}

/** Face ID style mark that follows the face: scanning while it sets up, eyes that shut, a head that turns. Never the camera picture. */
function FaceGlyph({ state, live }: { state: WatchState; live: WatchLive | null }) {
  const scanning = state === 'loading' || state === 'calibrating';
  const broken = state === 'error' || state === 'denied' || state === 'nocam' || state === 'stuck';
  const tone = broken || state === 'away' || state === 'drowsy' || state === 'asleep' ? 'bad' : state === 'phone' || state === 'looking' ? 'warn' : scanning ? 'scan' : 'ok';
  const seen = Boolean(live?.face);
  // which way the head points (shown like a mirror)
  const dir = live?.dir ?? '';
  const dx = dir === '왼쪽' ? -9 : dir === '오른쪽' ? 9 : 0, dy = dir === '위' ? -8 : dir === '아래' ? 8 : 0;
  const open = state === 'drowsy' || state === 'asleep' ? 0.15 : live?.eyes == null ? 1 : Math.max(0.15, Math.min(1, live.eyes / 70));
  const mouth = state === 'drowsy' || state === 'asleep' || state === 'away' ? 'M39 68 Q50 62 61 68' : state === 'phone' || state === 'looking' ? 'M40 66 L60 66' : 'M38 63 Q50 72 62 63';
  return (
    <svg className={`faceid is-${tone}${scanning ? ' is-scanning' : ''}${state === 'drowsy' || state === 'asleep' ? ' is-shake' : ''}${!seen && !scanning ? ' is-empty' : ''}`} viewBox="0 0 100 100" aria-hidden>
      <g className="faceid-frame">
        <path d="M8 30 V18 Q8 8 18 8 H30" /><path d="M70 8 H82 Q92 8 92 18 V30" />
        <path d="M92 70 V82 Q92 92 82 92 H70" /><path d="M30 92 H18 Q8 92 8 82 V70" />
      </g>
      {scanning && <circle className="faceid-ring" cx="50" cy="50" r="30" />}
      {broken ? (
        <g className="faceid-face"><path d="M40 40 L60 60" /><path d="M60 40 L40 60" /></g>
      ) : !scanning && (
        <g className="faceid-face" style={{ transform: `translate(${dx}px, ${dy}px)` }}>
          <line className="faceid-eye" x1="38" y1="36" x2="38" y2="46" style={{ transform: `scaleY(${open})` }} />
          <line className="faceid-eye" x1="62" y1="36" x2="62" y2="46" style={{ transform: `scaleY(${open})` }} />
          <path d="M50 38 V54 H46" />
          <path d={mouth} />
        </g>
      )}
      {live?.phone && <rect className="faceid-phone" x="74" y="66" width="12" height="20" rx="3" />}
    </svg>
  );
}
