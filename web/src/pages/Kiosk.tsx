import { askFocus } from '../components/FocusAsk';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, ArrowUp, Plus, AudioLines, Check, Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, Eye, Maximize, MessageCircle, Minimize, Play, Sun, X } from 'lucide-react';
import { useNoise } from '../lib/noise';
import { makeDrowsy, pitchOf } from '../lib/drowsy';
import { startHeadControl } from '../lib/headControl';
import { startKioskKeys } from '../lib/kioskKeys';
import { CoverFan } from '../components/CoverFan';
import { WayOut } from '../components/WayOut';
import { RouteMap, useRoute } from '../components/RouteMap';
import { api, get, patch, post, primePasskey, readKioskToken, saveKioskToken, setKioskToken } from '../lib/api';
import { describeFace, enrolledFaces, faceScore, learnFace, loadFaceId, syncAccountFaces } from '../lib/faceId';
import { AppStatus } from '../components/AppStatus';
import { useAskPermissions } from '../lib/askPermissions';
import { addDays, nowMinutesKST, todayKST } from '../lib/format';
import { useTaskChecks } from '../components/tasks';
import { useAction } from '../components/ui';
const Scanner = lazy(() => import('./Materials').then((m) => ({ default: m.Scanner })));
const ScanStudy = lazy(() => import('./ScanStudy'));
import { detectFace, loadPresenceFaceModel, openCamera, releaseCameraIfIdle } from '../lib/studyWatch';
import type { Active, Material } from './Materials';
import { useSession } from '../lib/session';
import type { Block, Day } from '../lib/types';

const ChatPage = lazy(() => import('./ChatPage'));
const BookOmr = lazy(() => import('../components/BookOmr').then((m) => ({ default: m.BookOmr })));
const VocabRun = lazy(() => import('./Vocab').then((m) => ({ default: m.VocabRun })));

type MP = { n: number; no?: number; start: string; end: string; s: number; e: number; status: string };
const NO_SOUND = true;
// the kiosk makes no sound at all and never takes the iPad's audio: the student's music keeps playing
if (typeof window !== 'undefined') {
  (window as unknown as { __silent?: boolean }).__silent = true;
  try { const a = (navigator as unknown as { audioSession?: { type: string } }).audioSession; if (a) a.type = 'ambient'; } catch { /* older Safari */ }
}

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const SHOWN = new Set<Block['kind']>(['task', 'lesson', 'recurring', 'change', 'session']);
const hm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const left = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`);

/** A soft two-note chime (after the first tap, browsers allow sound). */
function chime(ctx: AudioContext | null) {
  // no sounds anywhere (the phone's own notifications are enough)
  if (NO_SOUND) return;
  if (!ctx) return;
  const t = ctx.currentTime;
  for (const [i, f] of [880, 1318.5].entries()) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = f;
    g.gain.setValueAtTime(0, t + i * 0.18);
    g.gain.linearRampToValueAtTime(0.18, t + i * 0.18 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 1.1);
    o.connect(g).connect(ctx.destination);
    o.start(t + i * 0.18);
    o.stop(t + i * 0.18 + 1.2);
  }
}

/**
 * 키오스크: the iPad left on the study café desk. A big clock all the time; what is on now and what comes next;
 * when something's time comes it opens over everything at once (with a chime). No navigation.
 */
export default function Kiosk() {
  const qc = useQueryClient();
  const run = useAction();
  const { settings } = useSession();
  const cut = Number(settings.dayResetHour ?? 0) * 60;
  const [now, setNow] = useState(() => new Date());
  const [date, setDate] = useState(todayKST);
  const audio = useRef<AudioContext | null>(null);
  const [armed, setArmed] = useState(false);
  const [full, setFull] = useState(false);
  const [pop, setPop] = useState<Block | null>(null);
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    // The display changes once per second; do not wake React four times for the same second.
    let sec = -1;
    const tickNow = () => { const d = new Date(); const s2 = Math.floor(d.getTime() / 1000); if (s2 !== sec) { sec = s2; setNow(d); setDate(todayKST()); } };
    const t = setInterval(tickNow, 1000);
    const vis = () => { if (document.visibilityState === 'visible') tickNow(); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('pageshow', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); window.removeEventListener('pageshow', vis); };
  }, []);
  // left at 독서실 for days: a new version of the site is picked up by itself when nothing is going on
  const idleRef = useRef(true);
  useEffect(() => {
    const mine = [...document.scripts].map((x) => x.src).find((x) => /\/assets\/index-/.test(x)) ?? '';
    if (!mine) return;
    const t = setInterval(() => {
      if (!idleRef.current || document.activeElement?.tagName === 'INPUT') return;
      void fetch('/', { cache: 'no-store' }).then((r) => r.text()).then((html) => {
        const now = html.match(/\/assets\/index-[^"']+\.js/)?.[0];
        if (now && !mine.endsWith(now)) window.location.reload();
      }).catch(() => undefined);
    }, 10 * 60_000);
    return () => clearInterval(t);
  }, []);
  useAskPermissions(() => get<{ key: string }>('/api/push/key').then((r) => r.key), (sub) => post('/api/push/subscribe', { ...sub, app: 'kiosk', home: window.location.pathname }), true);
  // set up once with the passkey; after that the kiosk saves with its own token and never asks
  const [paired, setPaired] = useState(() => Boolean(readKioskToken()));
  useEffect(() => {
    setKioskToken(readKioskToken());
    if (!paired) { primePasskey(); }
    return () => setKioskToken(null);
  }, [paired]);
  async function pair() {
    const r = await run(() => post<{ token: string }>('/api/kiosk/pair', {}));
    if (r) { saveKioskToken(r.token); setKioskToken(r.token); setPaired(true); }
  }

  const day = useQuery({
    queryKey: ['week', date, 1, false],
    queryFn: () => get<{ days: Day[] }>(`/api/schedule/week?from=${date}&days=1&external=0`),
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    staleTime: 30_000,
  });

  // Today's tasks that have a date but no assigned time are offered before free study.
  type UnassignedTask = { id: string; title: string; description?: string; task_kind?: string; status: string; priority: string; planned_date: string | null; start_time: string | null; duration_minutes: number | null; deadline: string | null; all_day?: boolean };
  const plannerOverview = useQuery({
    queryKey: ['kiosk-unassigned', date],
    queryFn: () => get<{ tasks: UnassignedTask[] }>(`/api/planning-v2/overview?from=${date}&to=${date}`),
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    staleTime: 15_000,
    enabled: paired,
  });
  const unassignedTasks = (plannerOverview.data?.tasks ?? [])
    .filter((t) => t.status === 'todo' || t.status === 'in_progress')
    .filter((t) => t.planned_date === date && !t.start_time)
    .sort((a, b) => {
      const da = a.deadline ? Date.parse(a.deadline) : Number.POSITIVE_INFINITY;
      const db = b.deadline ? Date.parse(b.deadline) : Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
      const p = (x: string) => x === 'high' ? 0 : x === 'normal' ? 1 : 2;
      return p(a.priority) - p(b.priority);
    });
  const [unassignedPrompt, setUnassignedPrompt] = useState(false);
  const firstUnassigned = unassignedTasks[0] ?? null;
  const checks = useTaskChecks();
  const missed = useMemo(() => new Set((checks.data ?? []).filter((c) => c.date === date && c.result === 'missed').map((c) => c.task_id)), [checks.data, date]);

  // the screen stays on, but only while someone is there: dark (nobody at the desk), it is let go, so the iPad's own
  // auto-lock turns it fully off (the 독서실 staff saw a lit iPad with nobody there); coming back, a touch wakes it and
  // the kiosk starts afresh
  const keepOn = useRef(true);
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    // Safari does not always keep the wake lock (the home-screen app, older iPadOS): a tiny silent video playing on
    // a loop keeps the iPad from dimming too. It starts on a touch (Safari plays only then) and again when it stops.
    const keep = document.createElement('video');
    // muted, with no sound track: the student listens to music on the iPad, and a playing sound would stop it
    keep.src = '/keep-awake.mp4'; keep.muted = true; keep.loop = true; keep.playsInline = true;
    keep.setAttribute('muted', '');
    keep.setAttribute('playsinline', '');
    Object.assign(keep.style, { position: 'fixed', width: '1px', height: '1px', opacity: '0.01', pointerEvents: 'none', left: '0', top: '0' });
    document.body.appendChild(keep);
    const play = () => { if (keepOn.current && keep.paused) void keep.play().catch(() => undefined); };
    const requestLock = () => {
      if (document.visibilityState !== 'visible' || lock || !keepOn.current) return;
      void nav.wakeLock?.request('screen').then((l) => {
        lock = l;
        (l as unknown as EventTarget).addEventListener?.('release', () => { lock = null; });
      }).catch(() => undefined);
    };
    const take = () => {
      if (document.visibilityState !== 'visible') return;
      requestLock();
      play();
    };
    // Safari requires a user gesture for reliable media playback and often for wake-lock acquisition.
    // Acquire both immediately on the first touch, not just on the next 30-second retry.
    take();
    document.addEventListener('visibilitychange', take);
    document.addEventListener('pointerdown', take);
    document.addEventListener('touchstart', take, { passive: true });
    const again = setInterval(() => { play(); requestLock(); }, 15_000);
    const letGo = () => { keep.pause(); void lock?.release().catch(() => undefined); lock = null; };
    window.addEventListener('kiosk-let-go', letGo);
    return () => {
      document.removeEventListener('visibilitychange', take); document.removeEventListener('pointerdown', take); document.removeEventListener('touchstart', take); clearInterval(again);
      window.removeEventListener('kiosk-let-go', letGo);
      keep.remove(); void lock?.release().catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    const f = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);

  const nowMin = nowMinutesKST();
  const blocks = useMemo(() => (day.data?.days[0]?.blocks ?? [])
    // a task ticked off before its time came is not shown; one done at or after its time still is
    .filter((b) => SHOWN.has(b.kind) && !b.cancelled && b.category !== '휴강' && b.start != null && b.end != null && !(b.kind === 'task' && (b as { doneEarly?: boolean }).doneEarly))
    // after midnight, before the day turns: those times belong to tonight
    .map((b) => (b.start! < cut ? { ...b, start: b.start! + 1440, end: b.end! + 1440 } : b))
    .sort((a, b) => (a.start! - b.start!) || (a.kind === 'task' ? -1 : 1)), [day.data]);
  const current = blocks.filter((b) => b.start! <= nowMin && nowMin < b.end!);
  const currentTask = current.find((b) => b.kind === 'task' && !b.completed) ?? current.find((b) => b.kind !== 'task') ?? current[0];
  const next = blocks.filter((b) => b.start! > nowMin).slice(0, 4);
  const openTasks = blocks.filter((b) => b.kind === 'task');
  const doneCount = openTasks.filter((b) => b.completed).length;

  // the moment something starts: open it at once
  const popped = useRef(new Set<string>());
  const popLate = useRef(new Map<string, number>());
  useEffect(() => {
    if (!day.data) return;
    for (const b of blocks) {
      const key = `${date}|${b.kind}|${b.id}|${b.start}`;
      if (seen.current.has(key)) continue;
      if (b.start! <= nowMin) {
        seen.current.add(key);
        // only things starting right now (not everything already past when the page opened)
        if (nowMin - b.start! <= 2 && nowMin < b.end! && !(b.kind === 'task' && b.completed)) { popped.current.add(key); popLate.current.set(key, Math.max(0, nowMin - b.start!)); setPop(b); chime(audio.current); }
      }
    }
  }, [nowMin, blocks, date, day.data]);


  const completingTasks = useRef(new Set<string>());
  async function done(b: Block, startedAt?: string | null, askRating = true): Promise<boolean> {
    if (completingTasks.current.has(b.id)) return false;
    completingTasks.current.add(b.id);
    try {
      const saved = await run(() => patch<{ id: string; completed: boolean }>(`/api/tasks/${b.id}`, { completed: true }), '완료');
      if (!saved) return false;
      // Reflect completion from the successful PATCH response immediately; don't refetch three whole lists.
      qc.setQueriesData<{ days: Day[] }>({ queryKey: ['week'] }, (old) => old ? ({
        ...old,
        days: old.days.map((d) => ({ ...d, blocks: d.blocks.map((x) => x.id === b.id ? { ...x, completed: true } : x) })),
      }) : old);
      qc.setQueryData<{ task_id: string | null; result: 'done' | 'missed' | 'moved' | 'late' }[]>(['task-checks'], (old) => old?.map((c) => c.task_id === b.id ? { ...c, result: 'done' } : c));
      // Refresh both task stores in the background so the task tab and the
      // v2 planner immediately agree with the kiosk completion.
      void Promise.all([
        qc.invalidateQueries({ queryKey: ['tasks'] }),
        qc.invalidateQueries({ queryKey: ['planning-v2'] }),
      ]);
      setPop(null);
      if (askRating) askFocus({ taskId: b.id, title: b.title, startedAt: startedAt ?? null });
      return true;
    } finally {
      completingTasks.current.delete(b.id);
    }
  }
  // the sitting (the phone is handed in at the study café: the iPad starts and ends it)
  type Sitting = { task_id: string | null; subject: string; title: string; started_at: string; until: string | null };
  const sit = useQuery({ queryKey: ['kiosk-sitting'], queryFn: () => get<{ sitting: Sitting | null }>('/api/kiosk/sitting').then((r) => r.sitting), refetchInterval: 15_000, refetchIntervalInBackground: true });
  const periods = useQuery({ queryKey: ['managed-day', date], queryFn: () => get<MP[]>(`/api/managed/day?date=${date}`), refetchInterval: 60_000, staleTime: 15_000 });
  const allP = [...(periods.data ?? [])].sort((a, b) => a.s - b.s);
  // 학원 전에는 교시를 중간에 끊지 않고, 학원 시작 전 마지막 쉬는 시간에 안내한다.
  // 나갈 일: a 학원, or a 밥 약속 (밥·식사·약속 in a plan's name)
  const academyNext = blocks.filter((b) => b.kind !== 'task' && (b.category === '학원' || ((b.kind === 'change' || b.kind === 'recurring') && /밥|식사|약속/.test(b.title))) && !b.cancelled && b.start != null && b.start - (nowMin % 1440) > 0 && b.start - (nowMin % 1440) <= 180).sort((a, b) => a.start! - b.start!)[0];
  const outingIsMeal = Boolean(academyNext && academyNext.category !== '학원');
  // waiting for 복귀 (a face, no 그린램프 seat yet): asked every 5 seconds, each time with a fresh look at 그린램프
  const [waitBack, setWaitBack] = useState(false);
  const whereK = useQuery({ queryKey: ['kiosk-where', waitBack], queryFn: () => get<{ place: string; seat: string; home: string; zone?: string; assigned?: boolean } | null>(`/api/kiosk/where${waitBack ? '?fresh=1' : ''}`), refetchInterval: waitBack ? 5_000 : 15_000, staleTime: waitBack ? 0 : 10_000 });
  // a seat given by 그린램프 is needed for anything: without it the screen stays dark and nothing is 착석
  const glIn = import.meta.env.VITE_DEMO === '1' || Boolean(whereK.data?.assigned ?? whereK.data?.seat);
  const meAtRef2 = useRef(0);
  useEffect(() => { setWaitBack(!glIn && Date.now() - meAtRef2.current < 60_000); }, [glIn, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const glInRef = useRef(glIn);
  glInRef.current = glIn;
  // the seat taken back (퇴실): dark once nobody has been in front for a minute (never on a passing glitch while the face is there)
  useEffect(() => { if (!glIn && whereK.data?.assigned === false && Date.now() - meAtRef2.current > 10_000) setAsleep(true); }, [glIn, whereK.data, now]); // eslint-disable-line react-hooks/exhaustive-deps
  // at the desk (the face) but 그린램프 has no seat (복귀 not scanned after going out): told to scan it, and the notice
  // stays until the student gets up to do it (or the seat comes through)
  const [askReturn, setAskReturn] = useState(false);
  useEffect(() => {
    if (import.meta.env.VITE_DEMO === '1') return;
    const here = meAtRef2.current > 0 && Date.now() - meAtRef2.current < 10_000;
    if (glIn) { if (askReturn) setAskReturn(false); return; }
    if (!askReturn && here && whereK.data?.assigned === false) setAskReturn(true);
    else if (askReturn && Date.now() - meAtRef2.current > 30_000) setAskReturn(false);
  }, [glIn, whereK.data, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const homeSeat = whereK.data?.home || '';
  // when to go out and when the way begins, from the server (the same as the notices): the latest break before the way
  const outings = useQuery({ queryKey: ['kiosk-outings', date], queryFn: () => get<{ id: string; start: number; go: number; leave: number; lead: number; walk: number | null }[]>(`/api/kiosk/outings?date=${date}`), enabled: Boolean(academyNext), refetchInterval: 5 * 60_000, staleTime: 60_000 });
  const outPlan = academyNext ? (outings.data ?? []).find((o) => o.id === academyNext.id && o.start === academyNext.start) ?? null : null;
  const leaveAt = academyNext ? (() => {
    const nowDay = nowMin % 1440;
    const exits = allP.map((p) => p.e)
      .filter((e) => e > nowDay - 10 && e <= academyNext.start!);
    return exits.length ? Math.max(...exits) : null;
  })() : null;
  const period = (periods.data ?? []).find((p) => p.s <= nowMin % 1440 && nowMin % 1440 < p.e && p.status !== 'free');
  // what the top line shows: the 교시 now (ticked or not), else the break between two of them
  const nowP = (periods.data ?? []).find((p) => p.s <= nowMin % 1440 && nowMin % 1440 < p.e);
  const brk = nowP ? null : (() => {
    const ps = [...(periods.data ?? [])].sort((a, b) => a.s - b.s);
    const i = ps.findIndex((p) => p.s > nowMin % 1440);
    return i > 0 ? { start: ps[i - 1].end, end: ps[i].start } : null;
  })();
  const instant = (mins: number) => new Date(Date.parse(`${date}T00:00:00+09:00`) + mins * 60_000).toISOString();
  const [etc, setEtc] = useState<string | null>(null);
  const [skipWhy, setSkipWhy] = useState<string | null>(null);
  async function startUnassignedTask(task: UnassignedTask) {
    const minutes = Math.max(5, task.duration_minutes ?? 30);
    const until = new Date(Date.now() + minutes * 60_000).toISOString();
    const ok = await run(() => post('/api/kiosk/sitting', {
      task_id: task.id, subject: task.task_kind ?? '', title: task.title, until,
    }));
    if (ok) {
      setUnassignedPrompt(false);
      void sit.refetch();
    }
  }
  function beginStudy() {
    if (firstUnassigned) { setUnassignedPrompt(true); return; }
    setScanMsg(''); setScanning(true);
  }
  async function startSitting(b?: Block | null, late = 0, what = '') {
    const target = what ? null : b && b.kind === 'task' ? b : null;
    const until = target ? instant(target.end!) : period ? instant(period.e) : null;
    if (target && late > 2) void post('/api/kiosk/late', { task_id: target.id, minutes: late }).catch(() => undefined);
    const ok = await run(() => post('/api/kiosk/sitting', { task_id: target?.id ?? null, subject: target?.category ?? '', title: target ? target.title : what || (period ? `${period.no ?? period.n}교시 자습` : '자습'), until }));
    if (ok) { setPop(null); void sit.refetch(); }
  }
  async function endSitting(complete = false) {
    const s = sit.data;
    await post('/api/kiosk/sitting/end', {}).catch(() => undefined);
    void sit.refetch();
    void qc.invalidateQueries({ queryKey: ['managed-day'] });
    if (complete && s?.task_id) {
      const b = blocks.find((x) => x.kind === 'task' && x.id === s.task_id);
      if (b) await done(b, s.started_at);
      else {
        const saved = await run(() => patch(`/api/tasks/${s.task_id}`, { completed: true }), '완료');
        if (saved) {
          void qc.invalidateQueries({ queryKey: ['kiosk-unassigned'] });
          void qc.invalidateQueries({ queryKey: ['tasks'] });
          void qc.invalidateQueries({ queryKey: ['planning-v2'] });
        }
      }
    }
  }
  // a book's sitting (scanned with the front camera), the same as anywhere on the site
  const active = useQuery({ queryKey: ['material-active'], queryFn: () => get<Active | null>('/api/materials/active'), refetchInterval: 15_000, refetchIntervalInBackground: true });
  const [scanning, setScanning] = useState(false);
  // 숙제 of the book being studied: from where to where, what is left, for which 학원 and when
  type Hw = { id: string; material_id: string; material_page_from: number | null; material_page_to: number; due_date: string; academy: string | null; left: number; progress_unit: string | null };
  const hwAll = useQuery({ queryKey: ['kiosk-hw-overview'], queryFn: () => get<Hw[]>('/api/materials/homework-overview'), enabled: Boolean(active.data), refetchInterval: 60_000, staleTime: 30_000 });
  const bookHw = active.data ? (hwAll.data ?? []).find((h) => h.material_id === active.data!.material_id) ?? null : null;
  // 책 없이 시작: the books listed to pick from (the ones being used first), 기타 last
  const [picking, setPicking] = useState(false);
  type KioskMaterial = Pick<Material, 'id' | 'title' | 'subject' | 'kind' | 'status' | 'time_limit_minutes' | 'created_at' | 'updated_at'> & { cover_url?: string | null; pages_done?: number | null; pages_total?: number | null; progress_unit?: string | null };
  const books = useQuery({
    queryKey: ['kiosk-material-picker'], enabled: picking, staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: true, retry: 2,
    queryFn: () => get<KioskMaterial[]>('/api/materials/picker'),
  });
  async function pickBook(m: KioskMaterial) {
    if (await run(() => post(`/api/materials/${m.id}/start`, { use_time_limit: Boolean(m.time_limit_minutes) }))) {
      if (sit.data) await post('/api/kiosk/sitting/end', {}).catch(() => undefined);
      setPicking(false); setPop(null);
      void active.refetch(); void sit.refetch();
    }
  }
  // how much was studied today, always in sight
  const weather = useQuery({ queryKey: ['kiosk-weather'], queryFn: () => get<{ temp: number; code: number; rain: number; sky?: string; pm10?: string | null; pm25?: string | null } | null>('/api/kiosk/weather'), refetchInterval: 15 * 60_000, staleTime: 10 * 60_000 });
  // no microphone: listening would stop the student's music on the iPad
  const noise = useNoise(false);
  const todayStudy = useQuery({ queryKey: ['study-stats-kiosk', date], queryFn: () => get<{ todayMinutes: number; weekMinutes: number }>('/api/study/stats?days=7'), refetchInterval: 60_000, staleTime: 30_000 });
  // OMR 채점 for a book with an answer key (the sheet photographed with the back camera)
  const [omrOpen, setOmrOpen] = useState(false);
  useEffect(() => {
    if (!omrOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOmrOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [omrOpen]);
  // 단어 homework: its round opens right here
  const [vocabOpen, setVocabOpen] = useState<string | null>(null);
  // 단어장 to study any time (공부하기 → 단어 학습)
  const vocabBooks = useQuery({ queryKey: ['vocab-books'], queryFn: () => get<{ id: string; title: string }[]>('/api/vocab/books'), enabled: picking, staleTime: 5 * 60_000 });
  const omrRef = useRef(false);
  omrRef.current = omrOpen;
  const answerKeys = useQuery({ queryKey: ['material-answers', active.data?.material_id], queryFn: () => get<{ items: unknown[] }>(`/api/materials/${active.data!.material_id}/answers`), enabled: Boolean(active.data?.material_id), staleTime: 60_000, retry: 1 });
  const hasKey = (answerKeys.data?.items.length ?? 0) > 0;
  // 채팅 with the parents, answered right here
  const [chatOpen, setChatOpen] = useState(false);
  const unread = useQuery({ queryKey: ['chat-unread'], queryFn: () => get<{ n: number }>('/api/chat/unread'), refetchInterval: 30_000 });
  // 아침 8:55: today at a glance (shown when the student's face turns the screen on, until the first popup is closed)
  const morningTime = (() => { const k = new Date(now.getTime() + 9 * 3600e3); const m = k.getUTCHours() * 60 + k.getUTCMinutes(); return m >= 8 * 60 + 55 && m < 23 * 60 + 45; })();
  const [morningSeen, setMorningSeen] = useState(() => { try { return localStorage.getItem('infotype.kiosk-morning') || ''; } catch { return ''; } });
  const showMorning = morningTime && morningSeen !== todayKST();
  const closeMorning = () => { const d = todayKST(); setMorningSeen(d); try { localStorage.setItem('infotype.kiosk-morning', d); } catch { /* storage off */ } };
  // 23:45: the day's report, then the next school day's 준비물, then what is left today
  type SupplyItem = { id: string; title: string; subject?: string; academy?: string; packed?: boolean; skipped?: boolean; items?: { name: string; packed: boolean; location?: string; cover?: string; subject?: string }[]; group?: 'school' | 'academy' | 'other'; takeOut?: boolean; at?: string | null };
  type StudyPrepItem = { id: string; title: string; taskTitle: string; subject?: string; time?: string; location: '라운지' | '그린스퀘어' };
  const [supplyAsked, setSupplyAskedState] = useState(() => { try { return localStorage.getItem('infotype.kiosk-supply') || ''; } catch { return ''; } });
  const setSupplyAsked = (d: string) => { setSupplyAskedState(d); try { localStorage.setItem('infotype.kiosk-supply', d); } catch { /* storage off */ } };
  // the day's report and getting ready to leave: 2 minutes before the last 교시 ends (23:48), not earlier
  const lastEnd = allP.length ? allP[allP.length - 1].e : 23 * 60 + 50;
  const lateNight = (() => { const k = new Date(now.getTime() + 9 * 3600e3); const m = k.getUTCHours() * 60 + k.getUTCMinutes(); return m >= Math.min(lastEnd, 1439) - 2 || m < 4 * 60; })();
  const supplyTime = lateNight;
  // (shown the moment the student is in front; sitting down later, after midnight too, shows it then)
  const supplies = useQuery({
    queryKey: ['supplies'], enabled: supplyTime && supplyAsked !== date, staleTime: 30_000,
    queryFn: () => get<{ day: string; next: SupplyItem[]; square?: { id: string; title: string }[]; studyPrep?: StudyPrepItem[] }>('/api/supplies'),
  });
  // kept on the iPad, so a reload (the kiosk restarts itself) does not show it again
  const [supplyLater, setSupplyLater] = useState(0);
  // tomorrow's 라운지·스퀘어 books taken out tonight: ticked on this iPad (for this night)
  const [sqPacked, setSqPacked] = useState<string[]>(() => { try { const v = JSON.parse(localStorage.getItem('infotype.kiosk-sq') || '{}') as { d?: string; ids?: string[] }; return v.d === date ? v.ids ?? [] : []; } catch { return []; } });
  const toggleSq = (id: string) => setSqPacked((l) => { const n = l.includes(id) ? l.filter((x) => x !== id) : [...l, id]; try { localStorage.setItem('infotype.kiosk-sq', JSON.stringify({ d: date, ids: n })); } catch { /* storage off */ } return n; });
  const [reportSeen, setReportSeenState] = useState(() => { try { return localStorage.getItem('infotype.kiosk-report') || ''; } catch { return ''; } });
  const setReportSeen = (d: string) => { setReportSeenState(d); try { localStorage.setItem('infotype.kiosk-report', d); } catch { /* storage off */ } };
  const showReport = supplyTime && reportSeen !== date;
  const showSupplies = supplyTime && !showReport && supplyAsked !== date && Date.now() > supplyLater && ((supplies.data?.next.length ?? 0) + ((supplies.data?.studyPrep?.length || supplies.data?.square?.length) ?? 0)) > 0;
  // 학원 that ended today without its homework entered: asked here at the 독서실, with steppers (no keyboard)
  type HwDue = { material_id: string; title: string; academy: string; prompt_key: string; from: number; total: number | null; unit: string };
  const hwDue = useQuery({ queryKey: ['kiosk-homework-due'], queryFn: () => get<HwDue[]>('/api/kiosk/homework-due'), refetchInterval: 30_000, staleTime: 10_000 });
  const [hwLater, setHwLater] = useState(0);
  // saved ones hide at once (the save runs behind); the one on screen stays until it is answered
  const [hwDone, setHwDone] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('infotype.kiosk-hw-done') || '[]'); } catch { return []; } });
  const markHw = (key: string, on: boolean) => setHwDone((d) => {
    const next = on ? [...d.filter((k) => k !== key), key].slice(-40) : d.filter((k) => k !== key);
    try { localStorage.setItem('infotype.kiosk-hw-done', JSON.stringify(next)); } catch { /* storage off */ }
    return next;
  });
  const hwOpen = (hwDue.data ?? []).filter((h) => !hwDone.includes(`${h.material_id}|${h.prompt_key}`));
  const [hwPin, setHwPin] = useState('');
  const hwNow = hwOpen.find((h) => `${h.material_id}|${h.prompt_key}` === hwPin) ?? hwOpen[0] ?? null;
  const hwId = hwNow ? `${hwNow.material_id}|${hwNow.prompt_key}` : '';
  useEffect(() => { if (hwId && hwId !== hwPin) setHwPin(hwId); }, [hwId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [hwRange, setHwRange] = useState<{ key: string; from: number; to: number } | null>(null);
  const range = hwNow ? (hwRange?.key === hwId ? hwRange : { key: hwId, from: hwNow.from, to: hwNow.from }) : null;
  const clampHw = (n: number) => Math.max(0, Math.min(hwNow?.total || 5000, n));
  function saveHw(none = false) {
    if (!hwNow || !range) return;
    const h = hwNow, id = hwId, from = Math.min(range.from, range.to), to = Math.max(range.from, range.to);
    markHw(id, true); setHwRange(null); setHwPin('');
    void run(() => none
      ? post(`/api/materials/${h.material_id}/homework/none`, { prompt_key: h.prompt_key })
      : post(`/api/materials/${h.material_id}/homework`, { prompt_key: h.prompt_key, ranges: [{ from, to }] }), none ? '숙제 없음으로 했어요.' : '숙제를 적었어요.')
      .then((ok) => {
        if (!ok) { markHw(id, false); return; }
        qc.setQueryData<HwDue[]>(['kiosk-homework-due'], (d) => d?.filter((x) => `${x.material_id}|${x.prompt_key}` !== id));
        void qc.invalidateQueries({ queryKey: ['week'] });
      });
  }
  // 23:50, after the 준비물: what is left today, moved to tomorrow or left (then it counts as not done)
  const [moveAsked, setMoveAskedState] = useState(() => { try { return localStorage.getItem('infotype.kiosk-move') || ''; } catch { return ''; } });
  const setMoveAsked = (d: string) => { setMoveAskedState(d); try { localStorage.setItem('infotype.kiosk-move', d); } catch { /* storage off */ } };
  const leftToday = blocks.filter((b) => b.kind === 'task' && !b.completed);
  const showMove = supplyTime && !showReport && !showSupplies && moveAsked !== date && leftToday.length > 0;
  async function moveTomorrow(ids: string[]) {
    if (await run(() => post('/api/tasks/postpone', { ids, to: addDays(date, 1) }), '내일로 미뤘어요.')) {
      void qc.invalidateQueries({ queryKey: ['week'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
    }
  }
  // 자료가 든 준비물: its labels read with the back camera, one after another
  const [supplyScan, setSupplyScan] = useState(false);
  const [scanMsg, setScanMsg] = useState('');
  const [scanKey, setScanKey] = useState(0);
  if (supplyScan) omrRef.current = true; // the back camera is in use: the face camera waits
  async function packByScan(code: string, dayIn?: string, listIn?: SupplyItem[]) {
    const day = dayIn ?? supplies.data?.day;
    if (!day) return;
    for (const it of (listIn ?? supplies.data?.next ?? []).filter((x) => !x.packed && !x.skipped && x.items?.length)) {
      try {
        const r = await post<{ name?: string }>(`/api/supplies/${it.id}/pack-scan`, { day, code });
        setScanMsg(`${r.name ?? '자료'} 챙겼어요`); setScanKey((k) => k + 1); void supplies.refetch(); return;
      } catch { /* not this one: try the next */ }
    }
    setScanMsg('챙길 준비물의 라벨이 아니에요'); setScanKey((k) => k + 1);
  }
  // going out to the 학원 (at the break told on the screen): its 준비물 asked right then
  const departAt = outPlan?.leave ?? leaveAt;
  const leaveSoon = academyNext != null && departAt != null && (nowMin % 1440) >= departAt && (nowMin % 1440) < departAt + 10;
  const todaySupplies = useQuery({
    queryKey: ['supplies-today', date], enabled: leaveSoon || (academyNext != null && academyNext.start! - (nowMin % 1440) <= 60), staleTime: 30_000, refetchInterval: 30_000,
    queryFn: () => get<{ today: { day: string; items: SupplyItem[] } }>('/api/supplies').then((r) => r.today),
  });
  const leaveKey = academyNext ? `${date}|${academyNext.id}` : '';
  const [goAsked, setGoAsked] = useState('');
  const [academyMoveAsked, setAcademyMoveAsked] = useState('');
  const norm = (t: string) => t.replace(/\s+/g, '').toLowerCase();
  const forAcademy = (todaySupplies.data?.items ?? []).filter((x) => x.academy && academyNext && (norm(academyNext.title).includes(norm(x.academy)) || norm(x.academy).includes(norm(academyNext.title))));
  // A preparation row may contain several linked books. Count and resolve every linked book, not just the row title.
  const academyBookTotal = forAcademy.reduce((n, x) => n + (x.skipped ? 0 : Math.max(1, x.items?.length ?? 0)), 0);
  const academyBookPacked = forAcademy.reduce((n, x) => n + (x.skipped ? 0 : x.items?.length ? x.items.filter((m) => m.packed).length : Number(Boolean(x.packed))), 0);
  const academySupplyResolved = forAcademy.every((x) => x.skipped || x.packed);
  async function packToday(it: SupplyItem, skip = false) {
    const day = todaySupplies.data?.day;
    if (!day) return;
    if (skip) { if (await run(() => post(`/api/supplies/${it.id}/skip`, { day, skip: !it.skipped }))) void todaySupplies.refetch(); return; }
    if (it.items?.length) { setScanMsg(''); setSupplyScan(true); return; }
    if (await run(() => post(`/api/supplies/${it.id}/pack`, { day, packed: !it.packed }))) void todaySupplies.refetch();
  }
  async function skipSupply(it: SupplyItem) {
    if (!supplies.data) return;
    if (await run(() => post(`/api/supplies/${it.id}/skip`, { day: supplies.data!.day, skip: !it.skipped }))) void supplies.refetch();
  }
  async function packSupply(it: SupplyItem) {
    if (it.items?.length || !supplies.data) return;
    if (await run(() => post(`/api/supplies/${it.id}/pack`, { day: supplies.data!.day, packed: !it.packed }))) void supplies.refetch();
  }
  // 제출: a book asks the page reached (its last page, or a homework's last page, finishes it); anything else is done
  const [pageAsk, setPageAsk] = useState<string | null>(null);
  async function endBook(pageTo?: number) {
    const a = active.data;
    if (!a) return;
    const body = pageTo != null ? { page_to: pageTo } : { done: true };
    if (await run(() => post(`/api/materials/sessions/${a.id}/finish`, body), '기록했어요.')) {
      setPageAsk(null);
      askFocus({ taskId: (a as { task_id?: string | null }).task_id ?? null, title: a.title, startedAt: a.started_at, minutes: activeSec != null ? activeSec / 60 : null });
      void active.refetch();
      void qc.invalidateQueries({ queryKey: ['managed-day'] });
      void qc.invalidateQueries({ queryKey: ['week'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
    }
  }
  function submitBook() {
    const a = active.data;
    if (!a) return;
    if (a.kind === 'book') setPageAsk(String(a.pages_done ?? 0));
    else void endBook();
  }

  // the camera is always on. The student's face wakes the screen (when not studying, a minute without it darkens it);
  // only the student's own face (kept in settings) counts for 자리 착석 / 자리 비움, 독서실 time and the 학원 question.
  const [, setStream] = useState<MediaStream | null>(null);
  // dark until the student is seen: the screen never lights up for an empty seat
  const [asleep, setAsleep] = useState(() => import.meta.env.VITE_DEMO !== '1');
  // asleep for 2 minutes: the keep-awake is let go and auto-lock takes over; awake again: held on at once
  useEffect(() => {
    if (!asleep) { keepOn.current = true; return; }
    const t = window.setTimeout(() => { keepOn.current = false; window.dispatchEvent(new Event('kiosk-let-go')); }, 120_000);
    return () => window.clearTimeout(t);
  }, [asleep]);
  // in the iPad app: the backlight itself goes off when the screen sleeps and back on when it wakes
  useEffect(() => {
    try { (window as unknown as { webkit?: { messageHandlers?: { infotypeScreen?: { postMessage: (m: unknown) => void } } } }).webkit?.messageHandlers?.infotypeScreen?.postMessage({ off: asleep }); } catch { /* not in the app */ }
  }, [asleep]);
  // the screen back on: the clock and what is open are fresh at once
  useEffect(() => { if (!asleep) { setNow(new Date()); void qc.invalidateQueries({ queryKey: ['material-active'] }); void qc.invalidateQueries({ queryKey: ['kiosk-sitting'] }); } }, [asleep]); // eslint-disable-line react-hooks/exhaustive-deps
  // 졸음: asked to rest five minutes; resting keeps the seat and pauses the book's timer
  const demoQ = import.meta.env.VITE_DEMO === '1' ? new URLSearchParams(window.location.search) : null;
  const [sleepy, setSleepy] = useState(() => Boolean(demoQ?.has('sleepy')));
  const [restUntil, setRestUntil] = useState(() => (demoQ?.has('rest') ? Date.now() + 3 * 60_000 : 0));
  const studyingRef = useRef(false);
  const periodRef = useRef(false);
  const restRef = useRef(false);
  restRef.current = restUntil > Date.now();
  // other screens open over the kiosk, and the last touch anywhere (portals too)
  const holdRef = useRef(false);
  const vocabRef = useRef(Boolean(vocabOpen));
  // the last touch anywhere (the 단어 screen is drawn outside the kiosk's own element)
  const touchedAt = useRef(Date.now());
  useEffect(() => { const on = () => { touchedAt.current = Date.now(); }; window.addEventListener('pointerdown', on, true); window.addEventListener('keydown', on, true); return () => { window.removeEventListener('pointerdown', on, true); window.removeEventListener('keydown', on, true); }; }, []);
  vocabRef.current = Boolean(vocabOpen);
  // 단어 학습 open: 착석 held on the server too (whatever the camera sees) until it closes
  useEffect(() => {
    if (vocabOpen) void post('/api/kiosk/hold', { on: true }).catch(() => undefined);
    else if (document.visibilityState === 'visible') void post('/api/kiosk/hold', { on: false }).catch(() => undefined);
  }, [Boolean(vocabOpen)]); // eslint-disable-line react-hooks/exhaustive-deps
  const touchRef = useRef(Date.now());
  // 단어 학습은 화면을 계속 보고 생각하는 동안 터치가 없어도 착석 상태를 유지한다.
  useEffect(() => {
    if (!vocabOpen) return;
    holdRef.current = true;
    touchRef.current = Date.now();
    void post('/api/kiosk/hold', { on: true }).catch(() => undefined);
    return () => {
      holdRef.current = false;
      void post('/api/kiosk/hold', { on: false }).catch(() => undefined);
    };
  }, [vocabOpen]);
  useEffect(() => {
    const on = () => { touchRef.current = Date.now(); };
    document.addEventListener('pointerdown', on, true);
    document.addEventListener('keydown', on, true);
    return () => { document.removeEventListener('pointerdown', on, true); document.removeEventListener('keydown', on, true); };
  }, []);
  // nobody in front (a minute without the student's face): the screen goes dark, studying or not
  const sleepRef = useRef(true);
  const camVideo = useRef<HTMLVideoElement | null>(null);
  // 고개로 누르기 (설정): while a popup is up and the student faces it (lib/headControl)
  const gazeOk = useRef(false);
  const headOn = Boolean((settings as { kioskHead?: boolean }).kioskHead);
  useEffect(() => (headOn ? startHeadControl(() => camVideo.current, () => gazeOk.current) : undefined), [headOn]);
  // 리모컨으로 누르기: a Bluetooth clicker or keyboard (lib/kioskKeys)
  useEffect(() => startKioskKeys(), []);
  // 엄마가 카메라로 보기: asked from the parents' page; the student sees that it is on, not the picture
  const watch = useQuery({ queryKey: ['kiosk-watch'], queryFn: () => get<{ watching: boolean; by?: string }>('/api/kiosk/watch'), refetchInterval: (q) => (q.state.data?.watching ? 1000 : 3000), refetchIntervalInBackground: true, enabled: paired });
  const watching = Boolean(watch.data?.watching);
  useEffect(() => {
    if (!watching) return;
    const c = document.createElement('canvas');
    let stopped = false;
    let timer = 0;
    const send = async () => {
      const v = camVideo.current;
      if (v?.videoWidth) {
        const scale = Math.min(1, 420 / v.videoWidth);
        c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
        c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
        const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/jpeg', 0.42));
        if (blob && !stopped) {
          const fd = new FormData();
          fd.append('frame', blob, 'f.jpg');
          try {
            const r = await post<{ watching: boolean }>('/api/kiosk/frame', fd);
            if (!r.watching) void watch.refetch();
          } catch { /* the next frame retries */ }
        }
      }
      if (!stopped) timer = window.setTimeout(() => void send(), 1800);
    };
    void send();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [watching]); // eslint-disable-line react-hooks/exhaustive-deps
  const [meAt, setMeAt] = useState(0);
  const [seat, setSeat] = useState<'seated' | 'away' | null>(null);
  const nowDayForAcademy = nowMin % 1440;
  const academyWay = useRoute(academyNext ? (academyNext.location || (outingIsMeal ? null : academyNext.title)) : null);
  const lead = outPlan?.lead ?? (academyWay.data?.found ? academyWay.data.lead : outingIsMeal ? 5 : 15);
  const minutesToAcademy = academyNext ? academyNext.start! - nowDayForAcademy : Infinity;
  const goAt = outPlan?.go ?? (academyNext ? academyNext.start! - lead : 0);
  // going out early because the next 교시 holds the time the way begins: the rest in the 라운지 or 스퀘어
  const goesEarly = departAt != null && goAt - departAt > 10;
  const showAcademyDeparture = leaveSoon && goesEarly && seat === 'seated' && goAsked !== leaveKey;
  // going home at the end of the night: the way out and the walk home, like going to the 학원
  const [homeAsked, setHomeAskedState] = useState(() => { try { return localStorage.getItem('infotype.kiosk-home') || ''; } catch { return ''; } });
  const setHomeAsked = (d: string) => { setHomeAskedState(d); try { localStorage.setItem('infotype.kiosk-home', d); } catch { /* storage off */ } };
  const homeTo = String((settings as { homeAddress?: string }).homeAddress || '대구 수성구 범어천로 126');
  const homeWay = useRoute(supplyTime ? homeTo : null);
  // 집 가는 길: at the last 교시's end (23:50), after the report (23:48)
  const homeTime = (() => { const k = new Date(now.getTime() + 9 * 3600e3); const m = k.getUTCHours() * 60 + k.getUTCMinutes(); return m >= Math.min(lastEnd, 1439) || m < 4 * 60; })();
  const showHome = supplyTime && homeTime && !showReport && !showSupplies && !showMove && homeAsked !== date && seat === 'seated';
  // the move notice: the start of the last break that comes before the time to go (not one after it)
  const moveAt = outPlan?.leave ?? (() => { const ends = allP.map((p) => p.e).filter((e) => e <= goAt); return ends.length ? Math.max(...ends) : goAt; })();
  // shown to the student at the desk: seated, or the face seen in the last 2 minutes (a 그린램프 seat late to come
  // through must not hold it back)
  const hereNow = seat === 'seated' || (meAt > 0 && Date.now() - meAt < 120_000);
  gazeOk.current = hereNow && !asleep;
  const showAcademyMove = Boolean(academyNext) && hereNow && minutesToAcademy > 0 && academyMoveAsked !== leaveKey
    && nowDayForAcademy >= moveAt;
  // back at the desk while a 학원 class is still on the timetable: did it let out early?
  const classNow = blocks.find((b) => b.kind === 'recurring' && b.category === '학원' && !b.cancelled && b.start != null && b.end != null && b.start <= nowMin % 1440 && nowMin % 1440 < b.end);
  const earlyKey = classNow ? `${date}|${classNow.id}` : '';
  const [earlyAsked, setEarlyAsked] = useState('');
  const showEarly = Boolean(classNow) && seat === 'seated' && earlyAsked !== earlyKey;
  async function academyEnded(yes: boolean) {
    const k = earlyKey;
    setEarlyAsked(k);
    if (!yes || !classNow) return;
    if (await run(() => post('/api/kiosk/academy-early', { event_id: classNow.id }))) {
      void day.refetch();
      void qc.invalidateQueries({ queryKey: ['week'] });
      void qc.invalidateQueries({ queryKey: ['managed-day'] });
      void hwDue.refetch();
    }
  }
  // back at the desk (a 학원 that let out early too): its homework is asked at once
  useEffect(() => { if (seat === 'seated') { const t = setTimeout(() => void hwDue.refetch(), 1500); return () => clearTimeout(t); } }, [seat]); // eslint-disable-line react-hooks/exhaustive-deps
  // a task whose time has begun and the student sits down late (or it began unseen): asked then whether to start,
  // with how late it is (a task without a book too)
  // just handed in (a book, a sitting): its task is ticked on the server a moment later, so it is not asked as "late"
  const studyingNow = Boolean(sit.data || active.data);
  const wasStudying = useRef(false);
  const quietUntil = useRef(0);
  useEffect(() => {
    if (wasStudying.current && !studyingNow) {
      quietUntil.current = Date.now() + 3 * 60_000;
      if (currentTask) popped.current.add(`${date}|${currentTask.kind}|${currentTask.id}|${currentTask.start}`);
      void day.refetch();
    }
    wasStudying.current = studyingNow;
  }, [studyingNow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (seat !== 'seated' || pop || sit.data || active.data || scanning || picking || Date.now() < quietUntil.current) return;
    const b = currentTask;
    if (!b || b.kind !== 'task' || b.completed || b.start == null || b.end == null || nowMin < b.start || nowMin >= b.end) return;
    const key = `${date}|${b.kind}|${b.id}|${b.start}`;
    if (popped.current.has(key)) return;
    popped.current.add(key);
    popLate.current.set(key, Math.max(0, nowMin - b.start!));
    setPop(b);
  }, [seat, nowMin, currentTask?.id, sit.data, active.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const seatRef = useRef(seat);
  seatRef.current = seat;
  // 착석·자리 비움 as it happens: a ring opens over the screen for a moment
  const [hello, setHello] = useState<{ kind: 'seated' | 'away' | 'in'; text: string; at: number } | null>(null);
  // 쉬는 시간 at the end of a 교시: whatever was started is handed in as it is (a book keeps the pages it had; the time
  // studied is kept) and the break is announced, once per 교시
  const [breakNote, setBreakNote] = useState<{ at: number; title: string; text: string } | null>(null);
  const brokeRef = useRef(new Set<string>());
  useEffect(() => {
    const nowDay = nowMin % 1440;
    const ended = allP.find((p) => nowDay >= p.e && nowDay < p.e + 2);
    if (!ended) return;
    const key = `${date}|${ended.n}`;
    if (brokeRef.current.has(key)) return;
    const next = allP.find((p) => p.s >= ended.e);
    const gap = next ? next.s - ended.e : 0;
    const here = seat === 'seated' || Boolean(sit.data || active.data);
    if (!here) return;
    brokeRef.current.add(key);
    // told at once, the moment the 교시 ends; handing in what was open follows (it can take a moment on the network)
    {
      const mealB0 = next ? (day.data?.days[0]?.blocks ?? []).find((b) => b.kind === 'meal' && b.start != null && b.start >= ended.e && b.start < next.s) : undefined;
      const meal0 = mealB0 ? mealB0.title : null;
      setBreakNote({
        at: Date.now(),
        title: next ? (meal0 ? `${meal0} 시간 · 밥 먹으러 나가요` : `쉬는 시간 ${gap}분`) : `${ended.no ?? ended.n}교시 끝`,
        text: next ? (meal0 ? `${hm(next.s)}까지 돌아와요` : `다음 ${next.no ?? next.n}교시 ${hm(next.s)}`) : '',
      });
    }
    void (async () => {
      let handed = false;
      if (sit.data) { await endSitting(false); handed = true; }
      const a = active.data;
      if (a) {
        const body = a.kind === 'book' ? { page_to: a.pages_done ?? 0 } : { done: true };
        if (await post(`/api/materials/sessions/${a.id}/finish`, body).then(() => true).catch(() => false)) {
          handed = true; setPageAsk(null);
          void active.refetch(); void qc.invalidateQueries({ queryKey: ['managed-day'] }); void qc.invalidateQueries({ queryKey: ['week'] });
        }
      }
      // 식사 시간 (a long break around noon or in the evening): go eat, be back by the next 교시
      if (handed) setBreakNote((b) => (b ? { ...b, text: ['공부 제출했어요', b.text].filter(Boolean).join(' · ') } : b));
    })();
  }, [nowMin, date, allP.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!breakNote) return; const t = window.setTimeout(() => setBreakNote(null), 12_000); return () => window.clearTimeout(t); }, [breakNote]);

  const lastSeat = useRef<string | null>(null);
  useEffect(() => {
    const was = lastSeat.current;
    lastSeat.current = seat;
    if (!seat || was === seat || was === null) return;
    const d = new Date();
    setHello({ kind: seat === 'seated' ? 'seated' : 'away', text: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, at: d.getTime() });
    const t = window.setTimeout(() => setHello(null), 2200);
    return () => window.clearTimeout(t);
  }, [seat]);
  // a build for filming the screens only (VITE_DEMO): ?seated keeps the student there, ?back=N shows coming back
  const demo = import.meta.env.VITE_DEMO === '1' ? new URLSearchParams(window.location.search) : null;
  const [back, setBack] = useState<{ id: string; away: number; sec?: number; autoBreak?: boolean } | null>(() => (demo?.get('back') ? { id: '00000000-0000-0000-0000-000000000000', away: Number(demo.get('back')) } : null));
  useEffect(() => {
    let stop = false;
    let last = Date.now();
    let told = 0;
    let lastId = 0;
    let me = 0;
    // Verify the student's identity on arrival, then use face visibility for presence.
    // A new identity check is required only after the face has been absent for 90 seconds.
    let identityVerified = false;
    let lastFaceAt = 0;
    let kept = enrolledFaces();
    const cleanups: (() => void)[] = [];
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true;
    camVideo.current = video;
    void (async () => {
      // Camera, face model and enrolled account descriptors load concurrently; recognition
      // begins only after all three are ready, without serial startup delays.
      const sync = async () => {
        try {
          const l = await syncAccountFaces((p) => get(p));
          kept = l;
          if (l.length) await loadFaceId();
        } catch { kept = []; }
      };
      const [st, face] = await Promise.all([openCamera(true), loadPresenceFaceModel(), sync()]).then(([stream, model]) => [stream, model] as const);
      if (stop) { st.getTracks().forEach((t) => t.stop()); return; }
      setStream(st);
      video.srcObject = st;
      await video.play().catch(() => undefined);
      // Never start face-based presence until the account's enrolled descriptors have loaded.
      const resync = window.setInterval(() => void sync(), 10 * 60_000);
      cleanups.push(() => window.clearInterval(resync));
      let lostAt = 0, keepThrough = false;
      let matchAt = 0, matchN = 0, otherN = 0, notMe = 0;
      // Camera checks can run twice a second; publish presence to React only when it materially changes.
      let publishedMeAt = 0;
      const publishMeAt = (value: number) => {
        if (Math.abs(value - publishedMeAt) >= 1500) { publishedMeAt = value; setMeAt(value); }
      };
      const drowsy = makeDrowsy();
      let askedSleepy = 0;
      // 머리를 숙이고 읽거나 필기할 때 얼굴이 가려져도 손·팔·상체의 움직임으로 착석을 이어간다.
      // 화면 전체의 조명·복도 움직임은 자리 점유 신호로 쓰지 않고, 학생이 앉아 있는 하단 중앙만 본다.
      // 이 신호는 최근 본인 얼굴이 확인된 착석을 짧게 이어주는 보조 수단이며 단독으로 착석을 만들지 않는다.
      const mc = document.createElement('canvas'); mc.width = 40; mc.height = 30;
      const mctx = mc.getContext('2d', { willReadFrequently: true });
      let prevPx: Uint8ClampedArray | null = null;
      let movedAt = 0;
      const moving = () => {
        if (!mctx || video.readyState < 2) return false;
        const vw = video.videoWidth || 640, vh = video.videoHeight || 480;
        // 하단 중앙의 책·손·팔 영역. 가장자리/복도/창문 변화는 제외한다.
        mctx.drawImage(video, vw * 0.2, vh * 0.3, vw * 0.6, vh * 0.65, 0, 0, 40, 30);
        const px = mctx.getImageData(0, 0, 40, 30).data;
        let changed = 0;
        if (prevPx) for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] + px[i + 1] + px[i + 2] - prevPx[i] - prevPx[i + 1] - prevPx[i + 2]) / 3 > 14) changed++;
        const was = prevPx;
        prevPx = new Uint8ClampedArray(px);
        if (!was) return false;
        // 필기·페이지 넘김 같은 국소 움직임은 인정하되 몇 픽셀의 노이즈는 무시한다.
        return changed >= 8 && changed < 40 * 30 * 0.32;
      };
      const tick = async () => {
        if (stop) return;
        if (demo?.has('seated')) { me = Date.now(); last = Date.now(); publishMeAt(me); setAsleep(false); window.setTimeout(() => void tick(), 1000); return; }
        // 단어·휴식·화면 잠금 중에도 자리에 있는지는 계속 확인한다.
        // 화면을 사용 중이라는 이유만으로 me를 갱신하면 자리를 떠나도 영원히 착석으로 남는다.
        // the back camera took the picture (a book scan, the OMR): the front one is opened again once it is done
        const live = (video.srcObject as MediaStream | null)?.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted);
        if (!live && !scanningRef.current && !omrRef.current) {
          // the camera taken away (another app beside or over the kiosk, Flipedu …): the student was here, so the seat
          // stays as it is, for up to three hours, until the camera sees again
          if (!lostAt) { lostAt = Date.now(); keepThrough = Boolean(me && lostAt - me < 120_000); if (keepThrough) void post('/api/kiosk/hold', { on: true }).catch(() => undefined); }
          if (keepThrough && Date.now() - lostAt < 3 * 3600e3) { me = Date.now(); publishMeAt(me); }
          const st = await openCamera(true).catch(() => null);
          if (st && !stop) { video.srcObject = st; setStream(st); await video.play().catch(() => undefined); }
          window.setTimeout(() => void tick(), 1500);
          return;
        }
        if (lostAt) { lostAt = 0; if (keepThrough) { keepThrough = false; void post('/api/kiosk/hold', { on: false }).catch(() => undefined); } }
        // 단어 학습 중: the student is at the iPad tapping answers, so seated, whatever the camera makes of the face
        // (any tap within 10 minutes; the face may be bent over the words or out of the camera)
        if (vocabRef.current && Date.now() - touchedAt.current < 10 * 60_000 && (identityVerified || Date.now() - me < 30 * 60_000)) { me = Date.now(); last = Date.now(); publishMeAt(me); }
        let eyes = -1, jaw = 0, down = 0, pitch: number | null = null;
        const seen = (() => { try { const r = detectFace(face, video); const c = r.faceBlendshapes?.[0]?.categories ?? []; const l = c.find((x) => x.categoryName === 'eyeBlinkLeft')?.score, rr = c.find((x) => x.categoryName === 'eyeBlinkRight')?.score; if (l != null && rr != null) eyes = (l + rr) / 2; jaw = c.find((x) => x.categoryName === 'jawOpen')?.score ?? 0; down = ((c.find((x) => x.categoryName === 'eyeLookDownLeft')?.score ?? 0) + (c.find((x) => x.categoryName === 'eyeLookDownRight')?.score ?? 0)) / 2; pitch = pitchOf(r.facialTransformationMatrixes?.[0] as { data?: ArrayLike<number> } | undefined); return r.faceLandmarks.length > 0; } catch { return false; } })();
        // 졸음 (lib/drowsy): while studying or in a 교시 at the seat, not while resting; asks again 10 minutes after 괜찮아요
        const mv = moving();
        // moving at the desk counts only as the student still there (seen or moving within three minutes), never someone passing
        if (mv && identityVerified && Date.now() - Math.max(me, movedAt) < 180_000) movedAt = Date.now();
        if ((studyingRef.current || periodRef.current) && identityVerified && !restRef.current && !vocabRef.current) {
          const at = Date.now();
          if (drowsy.update({ t: at, seen, eyes, jaw, pitch, moving: mv, down }) === 'sleepy' && at - askedSleepy > 10 * 60_000) { askedSleepy = at; setSleepy(true); }
        } else drowsy.reset();
        // Verify identity once when arriving. During the same seat session, a visible face
        // is enough to confirm presence; do not repeatedly compare face descriptors every frame.
        // head down over the book (no face, the hands and the page moving at the desk): still the verified student,
        // for up to three minutes since the face was last seen (an empty chair is never kept longer by light or a corridor)
        const headDown = !seen && identityVerified && lastFaceAt > 0 && Date.now() - lastFaceAt < 3 * 60_000 && Date.now() - movedAt < 20_000 && Date.now() - notMe > 120_000;
        if (headDown) { me = Date.now(); last = Date.now(); publishMeAt(me); }
        if (!seen && !headDown && lastFaceAt && Date.now() - lastFaceAt > 120_000) {
          identityVerified = false;
          matchAt = 0; matchN = 0; otherN = 0;
         
        }
        // Desk/paper/light changes keep the display awake, but never count as proof that the student is seated.
        // Only a verified face renews meAt; ambient motion cannot keep an empty chair marked as occupied.
        if (seen) {
          if (identityVerified && Date.now() - lastFaceAt <= 90_000) {
            // The arrival was already verified: visible face = present.
            me = Date.now(); lastFaceAt = me; notMe = 0;
          } else if (!kept.length) {
            // No enrolled face means the kiosk cannot safely establish who arrived.
            identityVerified = false; me = 0; matchAt = 0; matchN = 0; otherN = 0;
          } else if (Date.now() - lastId > 600) {
            lastId = Date.now();
            const d = await describeFace(video).catch(() => null);
            const sc = d ? faceScore(d, kept) : null;
            // sitting down: three clearly matching looks within six seconds, closer than anyone who only looks alike
            const clear = Boolean(sc && sc.nearest <= 0.5 && sc.near5 <= 0.55);
            if (d && clear) {
              otherN = 0;
              // the first clear look at the student's own face turns the screen on (the seat waits for three)
              last = Date.now(); setAsleep(false);
              if (!matchAt || Date.now() - matchAt > 6000) { matchAt = Date.now(); matchN = 1; } else matchN++;
              if (matchN >= 3) {
                identityVerified = true;
                me = Date.now(); lastFaceAt = me; notMe = 0;
                kept = learnFace(d, kept);
                matchAt = 0; matchN = 0;
              }
            } else {
              matchAt = 0; matchN = 0; otherN++;
              if (otherN >= 2) {
                notMe = Date.now(); movedAt = 0;
                me = Math.min(me, Date.now() - 31_000);
              }
            }
          }
          // Only a verified arrival wakes the display and renews the seat presence.
          if (identityVerified && Date.now() - lastFaceAt < 3000) { last = Date.now(); setAsleep(false); }
          else if (identityVerified && Date.now() - lastFaceAt < 120_000) last = Date.now();
          publishMeAt(me);
          if (identityVerified && me && Date.now() - me < 5000 && me - told > 60_000) { told = me; void post('/api/kiosk/seen', {}).catch(() => undefined); }
        } else if (sleepRef.current && Date.now() - last > 60_000 && Date.now() - me > 60_000 && Date.now() - movedAt > 60_000 && Date.now() - touchedAt.current > 60_000) setAsleep(true); // not at the seat: dark, whatever is open
        // at the desk without the face in view (typing words with the head down, reading over the book): still told as
        // being there, so 착석 does not break into 라운지
        if (me && Date.now() - me < 5000 && me - told > 60_000 && (identityVerified || vocabRef.current)) { told = me; void post('/api/kiosk/seen', {}).catch(() => undefined); }
        // dark, or the student not known to be here yet: looked at often so sitting down turns it on at once
        window.setTimeout(() => void tick(), Date.now() - me > 5000 ? 700 : studyingRef.current ? 1200 : 1500);
      };
      void tick();
    })().catch(() => undefined);
    return () => { stop = true; cleanups.forEach((f) => f()); releaseCameraIfIdle(true); };
  }, []);
  // 자리 착석 as soon as the student's face is there; tolerate only a brief 45-second face-detection gap.
  // Ambient movement or changing light must not keep an empty seat marked as occupied.
  // the kiosk not on screen (the iPad used for something else, studying on it) is not 자리 비움: nothing changes
  // while it is hidden, and coming back gives the camera time to see the face again
  const graceUntil = useRef(Date.now() + 20_000);
  useEffect(() => {
    let hiddenAt = 0;
    // open again (or reloaded): the camera sees for itself
    if (document.visibilityState === 'visible' && vocabRef.current) void post('/api/kiosk/hold', { on: true }).catch(() => undefined);
    else if (document.visibilityState === 'visible') void post('/api/kiosk/hold', { on: false }).catch(() => undefined);
    const vis = () => {
      // 단어 학습 중에는 화면 전환/복귀와 관계없이 착석 유지 잠금을 해제하지 않는다.
      if (vocabRef.current) {
        if (document.visibilityState === 'visible') {
          void post('/api/kiosk/hold', { on: true }).catch(() => undefined);
          graceUntil.current = Date.now() + 20_000;
        }
        return;
      }
      // put away for another app (Flipedu, …) or the kiosk closed: the student stays 착석 (studying on the iPad) while
      // 그린램프 has the seat (the server checks), until the kiosk is back; sent so it outlives the page going away
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); void api('/api/kiosk/hold', { method: 'POST', body: { on: true }, keepalive: true }).catch(() => undefined); return; }
      void post('/api/kiosk/hold', { on: false }).catch(() => undefined);
      // away for long, the camera may have been taken back: start the kiosk afresh
      if (hiddenAt && Date.now() - hiddenAt > 60_000) { window.location.reload(); return; }
      graceUntil.current = Date.now() + 45_000;
    };
    const gone = () => { if (!vocabRef.current) void api('/api/kiosk/hold', { method: 'POST', body: { on: true }, keepalive: true }).catch(() => undefined); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('pagehide', gone);
    return () => { document.removeEventListener('visibilitychange', vis); window.removeEventListener('pagehide', gone); };
  }, []);
  useEffect(() => {
    if (document.visibilityState !== 'visible') return;
    const gap = Date.now() - meAt;
    // A brief face-detection gap is tolerated, but desk/ambient motion cannot extend seated status.
    // The 15-minute return rule is handled separately when they come back.
    // in a break (:50 to the hour) gone 10 seconds is 자리 비움 (and asked about on return); inside a 교시 a minute and a half
    const breakNow = new Date(Date.now() + 9 * 3600e3).getUTCMinutes() >= 50;
    const away = (!meAt || gap > (breakNow ? 10_000 : 90_000)) && Date.now() > graceUntil.current;
    const next = meAt && gap < 3_000 && glIn ? 'seated' : away || (seat === 'seated' && !glIn) ? 'away' : seat;
    if (!next || next === seat) return;
    // 자리비움도 첫 감지부터 서버에 기록한다. 저장 실패 시 seat=null로 돌아와 다음 tick에서 재시도한다.
    setSeat(next);
    void post<{ away: number | null; awaySec?: number | null; awayId: string | null; ignored?: boolean; autoBreak?: boolean }>('/api/kiosk/seat', { state: next }).then((r) => {
      if (r.ignored) { setSeat(null); return; }
      if (next === 'seated' && r.awayId && r.away != null) {
        setBack({ id: r.awayId, away: r.away, sec: r.awaySec ?? undefined, autoBreak: Boolean(r.autoBreak) });
        setBackWhy(r.autoBreak ? '쉬는 시간' : '');
      }
    }).catch(() => setSeat(null)); // not saved: retry from the next camera tick
  }, [meAt, now, seat]); // eslint-disable-line react-hooks/exhaustive-deps
  // while sitting, the state is said again every half minute (the server keeps one record; a 퇴실 in between makes it new)
  const meAtRef = useRef(0);
  meAtRef.current = meAt;
  meAtRef2.current = meAt;
  useEffect(() => {
    if (seat !== 'seated') return;
    const t = setInterval(() => { if (document.visibilityState === 'visible' && Date.now() - meAtRef.current < 10_000) void post('/api/kiosk/seat', { state: 'seated' }).catch(() => undefined); }, 30_000);
    return () => clearInterval(t);
  }, [seat]);
  const [backWhy, setBackWhy] = useState('');
  async function sendBack(reason: string) {
    if (!back || !reason.trim()) return;
    if (await run(() => post('/api/kiosk/seat/reason', { id: back.id, reason: reason.trim() }), '보냈어요.')) { setBack(null); setBackWhy(''); }
  }
  // 학원 time, yet the student is here: did the class end early?
  const [academyAsked, setAcademyAsked] = useState<Set<string>>(() => new Set());
  const academyNow = useMemo(() => {
    const nm = nowMinutesKST();
    return (day.data?.days?.[0]?.blocks ?? []).find((b) => !b.cancelled && b.start != null && b.end != null && b.start <= nm && nm < b.end - 5
      && (b.category === '학원' || /학원/.test(String(b.category ?? ''))) && (b.kind === 'recurring' || b.kind === 'external' || b.kind === 'change')) ?? null;
  }, [day.data, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const academyKey = academyNow ? `${date}-${academyNow.id}` : '';
  const askAcademy = Boolean(academyNow) && seat === 'seated' && !academyAsked.has(academyKey) && !asleep;
  async function answerAcademy(answer: 'early' | 'cancelled' | null) {
    const b = academyNow;
    setAcademyAsked((s) => new Set(s).add(academyKey));
    if (!b || !answer) return;
    const end = `${String(Math.floor((b.end! % 1440) / 60)).padStart(2, '0')}:${String(b.end! % 60).padStart(2, '0')}`;
    await run(() => post('/api/kiosk/academy', { title: b.title, end, answer }), '엄마한테 알렸어요.');
  }
  // when a task's time ends: was it done? when a period starts with nothing planned: study time. when the day's last period ends: the day.
  const [ask, setAsk] = useState<Block | null>(null);
  const [askWhy, setAskWhy] = useState('');
  const [askResult, setAskResult] = useState<'done' | 'late' | 'missed' | null>(null);
  // a 관리 교시 that went by away from 독서실: the kiosk asks why (the parents read it)
  const absent = useQuery({ queryKey: ['managed-pending'], queryFn: () => get<{ date: string; n: number; no?: number; start: string; end: string }[]>('/api/managed/pending'), refetchInterval: 60_000, staleTime: 30_000 });
  const miss = absent.data?.[0] ?? null;
  const missKey = miss ? `${miss.date}-${miss.n}` : '';
  const [laterKey, setLaterKey] = useState<{ key: string; until: number } | null>(null);
  const [missWhy, setMissWhy] = useState('');
  const showMiss = Boolean(miss) && !(laterKey && laterKey.key === missKey && Date.now() < laterKey.until);
  // a dark screen stays dark: the popup (and its chime) comes when a face turns the screen back on
  const chimed = useRef('');
  useEffect(() => { setMissWhy(''); }, [missKey]);
  useEffect(() => { if (missKey && !asleep && chimed.current !== missKey) { chimed.current = missKey; chime(audio.current); } }, [missKey, asleep]);
  async function sendMiss() {
    if (!miss || !missWhy.trim()) return;
    if (await run(() => post('/api/managed/reason', { date: miss.date, n: miss.n, reason: missWhy.trim() }), '보냈어요.')) { setMissWhy(''); void absent.refetch(); void qc.invalidateQueries({ queryKey: ['managed-day'] }); }
  }
  const [periodPop, setPeriodPop] = useState<MP | null>(null);
  const [dayPop, setDayPop] = useState(false);
  const seenEnd = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!day.data) return;
    for (const b of blocks) {
      if (b.kind !== 'task' || b.completed) continue;
      const key = `${date}|end|${b.id}|${b.end}`;
      if (seenEnd.current.has(key) || nowMin < b.end!) continue;
      seenEnd.current.add(key);
      if (nowMin - b.end! <= 2) { setAsk(b); setAskWhy(''); setAskResult(null); chime(audio.current); }
    }
    const mine = (periods.data ?? []).filter((p) => !['free', 'school', 'away'].includes(p.status));
    const m1 = nowMin % 1440;
    for (const p of mine) {
      const key = `${date}|p|${p.n}`;
      if (seenEnd.current.has(key) || m1 < p.s) continue;
      seenEnd.current.add(key);
      // a period starting is not asked about (the day's tasks already say what to do)
    }
    const last = mine[mine.length - 1];
    if (last) {
      const key = `${date}|day`;
      if (!seenEnd.current.has(key) && m1 >= last.e) { seenEnd.current.add(key); if (m1 - last.e <= 2) setDayPop(true); }
    }
  }, [nowMin, blocks, periods.data, date, day.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // a book is scanned with the back camera (held up to the iPad's back); the face camera comes back after
  const scanningRef = useRef(false);
  scanningRef.current = scanning;
  studyingRef.current = Boolean(sit.data || active.data);
  periodRef.current = Boolean(period) && seat === 'seated';
  async function rest(min: number) {
    setSleepy(false);
    if (active.data) await post('/api/materials/active/pause', { paused: true }).catch(() => undefined);
    setRestUntil(Date.now() + min * 60_000);
  }
  async function endRest() {
    setRestUntil(0);
    if (active.data) { await post('/api/materials/active/pause', { paused: false }).catch(() => undefined); void active.refetch(); }
  }
  useEffect(() => { if (restUntil && now.getTime() >= restUntil) void endRest(); }, [now, restUntil]); // eslint-disable-line react-hooks/exhaustive-deps
  holdRef.current = scanning || omrOpen || supplyScan || Boolean(vocabOpen) || chatOpen || picking;
  async function askAnswer() {
    const b = ask;
    if (!b || !askResult || !askWhy.trim()) return;
    const saved = await run(() => post('/api/tasks/checks/answer', {
      task_id: b.id, result: askResult, reason: askWhy.trim(),
    }), '사유를 저장했어요.');
    if (!saved) return;
    setAsk(null); setAskWhy(''); setAskResult(null);
    void qc.invalidateQueries({ queryKey: ['task-checks'] });
  }

  // its time is up: it ends by itself
  useEffect(() => {
    const s = sit.data;
    if (s?.until && now.getTime() >= Date.parse(s.until)) void endSitting();
  }, [now, sit.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const sitSec = sit.data ? Math.max(0, Math.floor((now.getTime() - Date.parse(sit.data.started_at)) / 1000)) : 0;
  const activeSec = active.data ? Math.max(0, Math.floor(((active.data.paused_at ? Date.parse(active.data.paused_at) : now.getTime()) - Date.parse(active.data.started_at)) / 1000) - (active.data.paused_seconds ?? 0)) : null;
  // studying: the study timer takes the clock's place
  const studySec = activeSec ?? (sit.data ? sitSec : null);
  const limitSec = active.data?.time_limit_minutes && activeSec != null ? active.data.time_limit_minutes * 60 - activeSec : null;
  const clock = (x: number) => `${Math.floor(x / 3600) ? `${Math.floor(x / 3600)}:` : ''}${String(Math.floor((x % 3600) / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;

  function arm() {
    if (armed) return;
    // no sound at all on the kiosk (the student's music plays on the iPad): nothing to unlock
    (window as unknown as { __silent?: boolean }).__silent = true;
    setArmed(true);
  }
  function toggleFull() {
    arm();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }

  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  const [, mo, dd] = date.split('-').map(Number);
  const progress = currentTask ? Math.min(1, Math.max(0, (nowMin - currentTask.start!) / Math.max(1, currentTask.end! - currentTask.start!))) : 0;

  // a homework shows its range (쪽) too, unless the name already has it
  const label = (b: Block) => `${b.kind === 'lesson' && b.period ? `${b.period}교시 ` : ''}${b.title}${b.range && !b.title.includes(b.range.replace(/(쪽|회).*$/, '')) ? ` ${b.range}` : ''}`;
  const wd = WD[new Date(`${date}T12:00:00Z`).getUTCDay()];
  // Exclusive kiosk prompt queue: unresolved prompts wait here in priority order.
  const popLateMinutes = pop ? (popLate.current.get(`${date}|task|${pop.id}|${pop.start}`) ?? 0) : 0;
  const dialogKey =
    !paired ? 'pair' :
    askReturn ? 'gl-return' :
    // time to leave for the 학원 comes before anything else
    showAcademyMove ? 'academy-move' :
    back ? 'seat-reason' :
    restUntil > 0 ? 'rest' :
    showMiss && miss && !asleep ? 'managed-reason' :
    ask ? 'task-check' :
    pop ? 'task-start' :
    pageAsk != null && active.data ? 'page-submit' :
    showEarly && classNow && !asleep ? 'academy-early' :
    askAcademy && academyNow && !asleep ? 'academy-confirm' :
    showAcademyDeparture ? 'academy-departure' :
    periodPop ? 'period-start' :
    dayPop ? 'day-report' :
    sleepy && !restUntil ? 'sleepy' :
    showSupplies && supplies.data ? 'supplies' :
    hwNow && range && !showReport && Date.now() > hwLater ? 'homework' :
    showMove ? 'move-tasks' :
    showHome ? 'go-home' :
    picking ? 'pick-book' :
    showReport && !asleep ? 'night-report' :
    showMorning && !asleep ? 'morning' : null;

  useEffect(() => {
    if (!pop || dialogKey !== 'task-start') return;
    const t = setTimeout(() => setPop(null), 90_000);
    return () => clearTimeout(t);
  }, [pop, dialogKey]);

  idleRef.current = !active.data && !sit.data && !pop && !ask && !periodPop && !scanning && !(showMiss && !asleep);
  return (
    <div className="focus-mode kio" onPointerDown={arm}>
      {breakNote && <button type="button" key={breakNote.at} className="gl-break" role="status" onClick={() => setBreakNote(null)}><b>{breakNote.title}</b>{breakNote.text && <span className="num">{breakNote.text}</span>}<i className="gl-break__bar" /></button>}
      {hello && <div key={hello.at} className={`gl-toast is-${hello.kind}`} role="status"><i className="gl-toast__dot" /><b>{hello.kind === 'seated' ? '착석' : hello.kind === 'in' ? '입실' : '자리 비움'}</b><span className="num">{hello.text}</span></div>}
      <AppStatus update={false} />
      <div className="kio-tools">
        <button className="focus-close kio-icon kio-chat-btn" onClick={() => setChatOpen(true)} aria-label={`채팅${(unread.data?.n ?? 0) > 0 ? ` 새 메시지 ${unread.data!.n}개` : ''}`}>
          <MessageCircle />{(unread.data?.n ?? 0) > 0 && <span className="kio-badge num">{unread.data!.n}</span>}
        </button>
        {typeof document.documentElement.requestFullscreen === 'function' && (
          <button className="focus-close kio-icon" onClick={toggleFull} aria-label={full ? '전체 화면 끄기' : '전체 화면'}>{full ? <Minimize /> : <Maximize />}</button>
        )}
        {/* the kiosk address (/k/…) is the iPad's only screen: no way out to the site (that would ask to sign in) */}
        {!/^\/k\//.test(window.location.pathname) && <a className="focus-close kio-icon" href="/" aria-label="나가기"><X /></a>}
      </div>

      <div className="gl-status" aria-label="날씨와 소음">
        {whereK.data && (homeSeat || whereK.data.seat) && (
          <span className="gl-status__item is-seat"><Armchair size={18} aria-hidden /><b className="num">{whereK.data.place === 'other' || whereK.data.place === 'square' ? whereK.data.seat : homeSeat}</b>{whereK.data.place === 'square' ? <em>스퀘어</em> : whereK.data.place === 'other' ? <em>다른 자리</em> : null}</span>
        )}
        {weather.data && (() => {
          const c = weather.data.code;
          const [Icon, word] = c === 0 ? [Sun, '맑음'] : c <= 3 ? [Cloud, '구름'] : c <= 48 ? [CloudFog, '안개'] : c <= 67 || (c >= 80 && c <= 82) ? [CloudRain, '비'] : c <= 77 || (c >= 85 && c <= 86) ? [CloudSnow, '눈'] : [CloudLightning, '뇌우'];
          const dust = [weather.data.pm10, weather.data.pm25].includes('매우나쁨') ? '미세먼지 매우나쁨' : [weather.data.pm10, weather.data.pm25].includes('나쁨') ? '미세먼지 나쁨' : '';
          return <span className="gl-status__item"><Icon size={18} aria-hidden /><b className="num">{weather.data.temp}°</b><em>{weather.data.sky || word}{weather.data.rain >= 50 && c < 51 ? ` · 강수 ${weather.data.rain}%` : ''}{dust ? ` · ${dust}` : ''}</em></span>;
        })()}
        {noise != null && <span className={`gl-status__item${noise >= 60 ? ' is-loud' : ''}`}><AudioLines size={18} aria-hidden /><b className="num">{noise}</b><em>dB</em><i className="gl-status__bar" style={{ ['--v' as string]: Math.max(0, Math.min(1, (noise - 25) / 55)) }} /></span>}
      </div>
      <div className="focus-hw num">{nowP ? (currentTask && !active.data && !sit.data ? `${nowP.no ?? nowP.n}교시` : `${nowP.no ?? nowP.n}교시 · ${nowP.e - (nowMin % 1440)}분 남음`) : brk ? `쉬는 시간 · ${Math.max(0, Number(brk.end.slice(0, 2)) * 60 + Number(brk.end.slice(3, 5)) - (nowMin % 1440))}분 남음` : `${mo}월 ${dd}일 ${wd}요일`}{openTasks.length ? <span className="kio-count"> · 할 일 {doneCount}/{openTasks.length}</span> : null}</div>
      <div key={active.data?.id ?? sit.data?.title ?? currentTask?.id ?? 'idle'} className="focus-title kio-title kio-swap">{active.data ? active.data.title : sit.data ? sit.data.title : currentTask ? `${label(currentTask)} · ${left(currentTask.end! - nowMin)} 남음` : next[0] ? `다음 ${hm(next[0].start!)} ${label(next[0])}${academyNext && next[0].id === academyNext.id && next[0].start === academyNext.start ? ` · ${hm(goesEarly ? goAt : departAt ?? goAt)} 나가기` : ''}` : day.isLoading ? '' : '오늘 일정 끝'}</div>
      {studySec != null ? (
        <>
          {limitSec != null ? (
            // a book with a time limit counts down (and past the limit, counts over in red)
            <div key="limit" className={`focus-clock num kio-timer kio-swap is-limit${limitSec < 0 ? ' is-over' : limitSec <= 300 ? ' is-near' : ''}${Math.abs(limitSec) >= 3600 ? ' is-long' : ''}`} aria-label={limitSec >= 0 ? '남은 시간' : '시간 초과'}>{limitSec < 0 ? '+' : ''}{clock(Math.abs(limitSec))}</div>
          ) : (
            <div key="study" className={`focus-clock num kio-timer kio-swap${active.data?.paused_at ? ' is-paused' : ''}${studySec >= 3600 ? ' is-long' : ''}`} aria-label="공부한 시간">{clock(studySec)}</div>
          )}
          <div className="kio-now num" aria-label={`지금 ${h}시 ${m}분`}>{h}:{m}</div>
        </>
      ) : (
        <div key="clock" className="focus-clock num kio-swap" aria-label={`${h}시 ${m}분`}><span key={`h${h}`} className="kio-flip">{h}</span><span className="kio-colon">:</span><span key={`m${m}`} className="kio-flip">{m}</span></div>
      )}
      {(() => {
        // what helps while studying, at a glance: the book's progress, how long this 교시 (or break) still runs, the day's study
        const chips: { k: string; v: string; p?: number }[] = [];
        const book = active.data;
        if (bookHw) {
          const u = bookHw.progress_unit === 'round' ? '회' : '쪽';
          const from = bookHw.material_page_from ?? bookHw.material_page_to;
          const span = Math.max(1, bookHw.material_page_to - from + 1);
          const dd = bookHw.due_date === date ? '오늘' : `${Number(bookHw.due_date.slice(5, 7))}/${Number(bookHw.due_date.slice(8, 10))}`;
          chips.push({ k: `숙제${bookHw.academy ? ` · ${bookHw.academy}` : ''} ${dd}`, v: `${from === bookHw.material_page_to ? '' : `${from}–`}${bookHw.material_page_to}${u}${bookHw.left > 0 ? ` · ${bookHw.left}${u} 남음` : ' · 다 했어요'}`, p: (span - bookHw.left) / span });
        } else if (book?.pages_total) chips.push({ k: book.progress_unit === 'round' ? '회차' : '진도', v: `${book.pages_done ?? 0}/${book.pages_total}${book.progress_unit === 'round' ? '회' : '쪽'}`, p: (book.pages_done ?? 0) / book.pages_total });
        const goal = Number((settings as { dailyStudyGoal?: number }).dailyStudyGoal ?? 0);
        const done = todayStudy.data?.todayMinutes ?? 0;
        if (goal > 0) chips.push({ k: '오늘 공부', v: `${minutesWord(done)} / ${minutesWord(goal)}` });
        else if (done > 0) chips.push({ k: '오늘 공부', v: minutesWord(done) });
        const titleIsOuting = !active.data && !sit.data && !currentTask && next[0] && academyNext && next[0].id === academyNext.id;
        if (academyNext && !titleIsOuting) chips.push({ k: `${academyNext.title} 나가기`, v: hm(goesEarly ? goAt : departAt ?? goAt) });
        if (!chips.length) return null;
        return (
          <div className="gl-info" aria-label="공부 정보">
            {chips.map((c) => (
              <div key={c.k} className="gl-info__chip">
                <span>{c.k}</span><b className="num">{c.v}</b>
                {c.p != null && <i style={{ ['--p' as string]: Math.max(0, Math.min(1, c.p)) }} />}
              </div>
            ))}
          </div>
        );
      })()}
      {currentTask && <div className="focus-bar"><i style={{ width: `${progress * 100}%` }} /></div>}
      <div className="kio-actions">
        {active.data ? (
          <>
            {hasKey && <button className="focus-done kio-done" onClick={() => setOmrOpen(true)}>OMR 채점</button>}
            <button className="focus-done kio-done is-primary" onClick={submitBook}><Check /> 제출</button>
          </>
        ) : sit.data ? (
          <>
            <button className="focus-done kio-done is-primary" onClick={() => void endSitting(true)}><Check /> {sit.data.task_id ? '완료' : '끝내기'}</button>
          </>
        ) : (
          <>
            {currentTask?.kind === 'task' && !currentTask.completed && currentTask.vocab_book_id
              ? <button className="focus-done kio-done is-primary" onClick={() => setVocabOpen(currentTask.vocab_book_id!)}><Play /> 단어 학습</button>
              : !(currentTask?.kind === 'task' && currentTask.completed) && <button className="focus-done kio-done is-primary" onClick={beginStudy}><Play /> 공부 시작</button>}
            {currentTask?.kind === 'task' && !currentTask.completed && <button className="focus-done kio-done" onClick={() => void done(currentTask)}><Check /> 완료</button>}
            {currentTask?.kind === 'task' && currentTask.completed && (
              // done before its time is up: the rest of the time can go to other study
              <div className="kio-after">
                <span className="kio-ok"><Check /> 완료함</span>
                <button className="focus-done kio-done" onClick={beginStudy}><Play /> 공부하기</button>
              </div>
            )}
          </>
        )}
      </div>

      {(() => {
        // studying something else (a book, 기타): the tasks still to do (now and later, not the ones let go) stay in sight below;
        // otherwise what comes next (the title already shows the first one when nothing is on)
        const other = Boolean(active.data || sit.data);
        // the one the title showed before studying began comes down here first
        const head = other ? next.find((b) => !(b.kind === 'task' && b.material_id && b.material_id === active.data?.material_id)) : undefined;
        const rest = other ? blocks.filter((b) => (b.kind === 'task' ? !b.completed && !missed.has(b.id) && b.end! > nowMin && (!b.material_id || b.material_id !== active.data?.material_id) : b.start! > nowMin)) : [];
        const list = other
          ? [...(head ? [head] : []), ...rest.filter((b) => !head || `${b.kind}-${b.id}-${b.start}` !== `${head.kind}-${head.id}-${head.start}`)].slice(0, 4)
          : next.slice(currentTask ? 0 : 1);
        if (!list.length) return null;
        return (
          <ul className="kio-next">
            {list.map((b) => (
              <li key={`${b.kind}-${b.id}-${b.start}`} className={b.kind === 'task' ? 'is-task' : ''}>
                <span className="num">{hm(b.start!)}</span>
                <b>{label(b)}</b>
                {b.start! > nowMin && b.start! - nowMin < 60 && <small className="num">{b.start! - nowMin}분 뒤</small>}
              </li>
            ))}
          </ul>
        );
      })()}

      {unassignedPrompt && firstUnassigned && !active.data && !sit.data && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label="미배정 할 일">
          <div className="kio-pop__card">
            <span className="kio-pop__time">먼저 할 미배정 할 일</span>
            <h2>{firstUnassigned.title}</h2>
            {firstUnassigned.description && <p className="kio-pop__q">{firstUnassigned.description}</p>}
            <p className="kio-pop__q">이 할 일을 먼저 진행할까요?</p>
            <div className="kio-pop__go">
              <button className="kio-pop__btn" onClick={() => void startUnassignedTask(firstUnassigned)}>이 할 일 먼저 하기</button>
              <button className="kio-pop__btn is-quiet" onClick={() => { setUnassignedPrompt(false); setScanMsg(''); setScanning(true); }}>다른 공부 시작</button>
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'task-check' && ask && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label={ask.title}>
          <div className="kio-pop__card">
            <span className="kio-pop__time num">{hm(ask.start!)} – {hm(ask.end!)} 끝</span>
            <h2>{label(ask)}</h2>
            <p className="kio-pop__q">어떻게 됐어요?</p>
            <div className="kio-pop__go">
              <button className={`kio-pop__btn${askResult === 'late' ? '' : ' is-quiet'}`} onClick={() => { setAskResult('late'); setAskWhy(''); }}>덜 했어요</button>
              <button className={`kio-pop__btn${askResult === 'missed' ? '' : ' is-quiet'}`} onClick={() => { setAskResult('missed'); setAskWhy(''); }}>못 했어요</button>
              <button className="kio-pop__btn is-quiet" onClick={() => { setAsk(null); setAskResult(null); setAskWhy(''); }}>나중에</button>
            </div>
            {askResult && (
              <>
                <div className="kio-chips" role="group" aria-label="사유 선택">
                  {['시간 부족', '어려웠어요', '다른 일 먼저', '몸이 안 좋아요', '기타'].map((r) => (
                    <button key={r} type="button" className={`kio-chip${askWhy === r ? ' is-on' : ''}`} aria-pressed={askWhy === r} onClick={() => setAskWhy(askWhy === r ? '' : r)}>{r}</button>
                  ))}
                </div>
                <form className="kio-pop__why" onSubmit={(e) => { e.preventDefault(); void askAnswer(); }}>
                  <input className="input" value={askWhy} onChange={(e) => setAskWhy(e.target.value)} maxLength={200} placeholder="사유" aria-label="사유" />
                  <button className="round-send" disabled={!askWhy.trim()} aria-label="보내기"><ArrowUp size={24} strokeWidth={2.6} /></button>
                </form>
              </>
            )}
          </div>
        </div>
      )}
      {dialogKey === 'page-submit' && pageAsk != null && active.data && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label={active.data.title}>
          <div className="kio-pop__card">
            <h2>{active.data.title}</h2>
            {(() => {
              const round = active.data.progress_unit === 'round';
              const u = round ? '회' : '쪽';
              const max = active.data.pages_total || 9999;
              const steps = round ? [-1, 1] : [-10, -1, 1, 10];
              const set = (d: number) => setPageAsk(String(Math.max(0, Math.min(max, Number(pageAsk || 0) + d))));
              return <>
                <p className="kio-pop__q">{round ? '몇 회차까지 했어요?' : '몇 쪽까지 했어요?'}</p>
                {bookHw && <p className="kio-pop__why num">숙제 {(bookHw.material_page_from ?? bookHw.material_page_to) === bookHw.material_page_to ? '' : `${bookHw.material_page_from}–`}{bookHw.material_page_to}{u}{bookHw.academy ? ` · ${bookHw.academy}` : ''}</p>}
                <div className="kio-page" role="group" aria-label={u}>
                  {steps.filter((d) => d < 0).map((d) => <button key={d} type="button" className="kio-step" onClick={() => set(d)} aria-label={`${-d}${u} 빼기`}>{d}</button>)}
                  <b className="kio-page__n num" aria-live="polite">{pageAsk || 0}<small>{u}</small>{active.data.pages_total ? <small> / {active.data.pages_total}</small> : null}</b>
                  {steps.filter((d) => d > 0).map((d) => <button key={d} type="button" className="kio-step" onClick={() => set(d)} aria-label={`${d}${u} 더하기`}>+{d}</button>)}
                </div>
                {round && active.data.pages_total ? (
                  <div className="kio-rounds" role="group" aria-label="회차">
                    {Array.from({ length: Math.min(active.data.pages_total, 30) }, (_, k) => k + 1).map((n) => (
                      <button key={n} type="button" className={`kio-round num${Number(pageAsk || 0) >= n ? ' is-on' : ''}${Number(pageAsk || 0) === n ? ' is-cur' : ''}`} onClick={() => setPageAsk(String(n))}>{n}</button>
                    ))}
                  </div>
                ) : null}
              </>;
            })()}
            <div className="kio-pop__go">
              <button className="kio-pop__btn is-quiet" onClick={() => setPageAsk(null)}>취소</button>
              <button className="kio-pop__btn" onClick={() => void endBook(Math.max(0, Math.round(Number(pageAsk || 0))))}>제출</button>
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'period-start' && periodPop && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label={`${periodPop.no ?? periodPop.n}교시`}>
          <div className="kio-pop__card">
            <span className="kio-pop__time num">{periodPop.start} – {periodPop.end}</span>
            <h2>{periodPop.no ?? periodPop.n}교시</h2>
            <div className="kio-pop__go">
              <button className="kio-pop__btn is-quiet" onClick={() => setPeriodPop(null)}>닫기</button>
              <button className="kio-pop__btn" onClick={() => { setPeriodPop(null); setScanMsg(''); setScanning(true); }}>공부 시작</button>
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'day-report' && dayPop && (() => {
        const mine = (periods.data ?? []).filter((p) => p.status === 'done' || p.status === 'missed' || p.status === 'pending');
        return (
          <div className="kio-pop" role="dialog" aria-modal="true" aria-label="오늘 끝">
            <div className="kio-pop__card">
              <span className="kio-pop__time num">{mo}월 {dd}일</span>
              <h2>오늘 끝</h2>
              <div className="kio-day">
                <div><b className="num">{doneCount}/{openTasks.length}</b><span>할 일</span></div>
                <div><b className="num">{mine.filter((p) => p.status === 'done').length}/{mine.length}</b><span>독서실 교시</span></div>
              </div>
              <div className="kio-pop__go"><button className="kio-pop__btn" onClick={() => setDayPop(false)}>확인</button></div>
            </div>
          </div>
        );
      })()}

      {dialogKey === 'sleepy' && sleepy && !restUntil && !scanning && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label="졸음">
          <div className="kio-pop__card">
            <div className="gl-moon" aria-hidden><i /><b>z</b><b>z</b><b>z</b></div>
            <h2>많이 졸려요?</h2>
            <p className="kio-pop__q">5분 쉬고 다시 해요</p>
            <div className="kio-pop__go">
              <button className="kio-pop__btn is-quiet" onClick={() => setSleepy(false)}>괜찮아요</button>
              <button className="kio-pop__btn" onClick={() => void rest(5)}>5분 쉬기</button>
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'rest' && restUntil > 0 && (
        <div className="kio-pop kio-rest" role="dialog" aria-modal="true" aria-label="쉬는 중">
          <div className="kio-pop__card">
            <span className="kio-pop__time">쉬는 중</span>
            <div className="gl-ring-wrap">
            <div className="gl-ring" style={{ ['--p' as string]: Math.max(0, Math.min(1, (restUntil - now.getTime()) / (5 * 60_000))) }} aria-hidden><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" className="gl-ring__bg" /><circle cx="60" cy="60" r="52" className="gl-ring__fg" pathLength={1} /></svg></div>
            <b className="kio-rest__t num">{clock(Math.max(0, Math.round((restUntil - now.getTime()) / 1000)))}</b>
            </div>
            <div className="kio-pop__go"><button className="kio-pop__btn" onClick={() => void endRest()}>다시 공부</button></div>
          </div>
        </div>
      )}
      {dialogKey === 'academy-early' && showEarly && classNow && !asleep && !scanning && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label="학원">
          <div className="kio-pop__card">
            <span className="kio-pop__time num">{classNow.title} {hm(classNow.start!)} – {hm(classNow.end!)}</span>
            <h2>학원이 일찍 끝났어요?</h2>
            <div className="kio-pop__go">
              <button className="kio-pop__btn is-quiet" onClick={() => void academyEnded(false)}>아니요</button>
              <button className="kio-pop__btn" onClick={() => void academyEnded(true)}>네, 끝났어요</button>
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'task-start' && pop && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label={pop.title}>
          <div className="kio-pop__card">
            <span className="kio-pop__time num">{hm(pop.start!)} – {hm(pop.end!)}</span>
            <h2>{label(pop)}</h2>
            {pop.kind === 'task' && popLateMinutes > 2 && <p className="kio-pop__q is-late">{popLateMinutes}분 늦었어요</p>}
            <div className="kio-pop__go">
              <button className="kio-pop__btn" onClick={() => {
                const late = pop.kind === 'task' ? popLateMinutes : 0;
                if (pop.kind === 'task' && pop.vocab_book_id) { setPop(null); setVocabOpen(pop.vocab_book_id); if (late > 2) void post('/api/kiosk/late', { task_id: pop.id, minutes: late }).catch(() => undefined); }
                else if (pop.kind === 'task' && !pop.material_id) void startSitting(pop, late);
                else {
                  // The prompt has been answered: don't leave it queued over the scanner or show stale lateness after submission.
                  setPop(null); setSkipWhy(null);
                  if (late > 2 && pop.kind === 'task') void post('/api/kiosk/late', { task_id: pop.id, minutes: late }).catch(() => undefined);
                  setScanMsg(''); setScanning(true);
                }
              }}>시작</button>
              {pop.kind === 'task' && <button className="kio-pop__btn is-quiet" onClick={() => void done(pop)}>이미 함</button>}
              <button className={`kio-pop__btn is-quiet${skipWhy != null ? ' is-on' : ''}`} onClick={() => { if (pop.kind !== 'task') { setPop(null); setSkipWhy(null); } else setSkipWhy(skipWhy == null ? '' : null); }}>나중에</button>
            </div>
            {pop.kind === 'task' && skipWhy != null && (() => {
              // later: why (the parents are told; the task stays)
              const LATER = ['시간 부족', '집중이 안 됨', '다른 일 먼저', '급한 일', '기타'];
              const send = (why: string) => { const b = pop; if (!why.trim()) return; setPop(null); setSkipWhy(null); void post('/api/tasks/checks/later', { task_id: b.id, reason: why.trim() }).catch(() => undefined); };
              const typing = skipWhy === '기타' || (skipWhy !== '' && !LATER.includes(skipWhy));
              return (
                <>
                  <div className="kio-chips" role="group" aria-label="사유">
                    {LATER.map((r) => (
                      <button key={r} type="button" className={`kio-chip${(r === '기타' ? typing : skipWhy === r) ? ' is-on' : ''}`} onClick={() => (r === '기타' ? setSkipWhy('기타') : send(r))}>{r}</button>
                    ))}
                  </div>
                  {typing && (
                    <form className="kio-pop__why" onSubmit={(e) => { e.preventDefault(); if (skipWhy !== '기타') send(skipWhy); }}>
                      <input className="input" autoFocus value={skipWhy === '기타' ? '' : skipWhy} onChange={(e) => setSkipWhy(e.target.value || '기타')} maxLength={200} placeholder="사유" aria-label="사유" />
                      <button type="submit" className="round-send" disabled={skipWhy === '기타' || !skipWhy.trim()} aria-label="보내기"><ArrowUp size={24} strokeWidth={2.6} /></button>
                    </form>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      )}
      {scanning && (
        <div className="kio-pop kio-scan" role="dialog" aria-modal="true" aria-label="책 스캔">
          <div className="kio-scan__card">
            <h2 className="kio-scan__title">책 스캔</h2>
            <div className="kio-scan__cam">
              <Suspense fallback={<p className="kio-scan__msg">스캐너를 준비하고 있어요…</p>}>
                <ScanStudy bare instant onStarted={() => { setScanning(false); void active.refetch(); void post('/api/kiosk/sitting/end', {}).then(() => { void sit.refetch(); void qc.invalidateQueries({ queryKey: ['managed-day'] }); }).catch(() => { void sit.refetch(); }); }} />
              </Suspense>
            </div>
            <div className="kio-pop__go">
              <button className="kio-pop__btn is-quiet" onClick={() => setScanning(false)}>닫기</button>
              <button className="kio-pop__btn" onClick={() => { setScanning(false); setPicking(true); }}>선택</button>
            </div>
          </div>
        </div>
      )}
      {vocabOpen && <Suspense fallback={null}><VocabRun bookId={vocabOpen} onClose={() => { setVocabOpen(null); void day.refetch(); }} /></Suspense>}
      {omrOpen && active.data && (
        <div className="kio-chat kio-omr" role="dialog" aria-modal="true" aria-label="OMR 채점">
          <button type="button" className="focus-close kio-icon kio-chat__close" onClick={(event) => { event.preventDefault(); event.stopPropagation(); setOmrOpen(false); }} aria-label="닫기"><X /></button>
          <div className="kio-omr__body">
            <h1>{active.data.title}</h1>
            <Suspense fallback={null}>
              <BookOmr api={{ keys: () => get(`/api/materials/${active.data!.material_id}/answers`), mark: (key, answers, seconds) => post(`/api/materials/${active.data!.material_id}/answers/${key}/mark`, { answers, seconds }) }} onChange={() => void answerKeys.refetch()} />
            </Suspense>
          </div>
        </div>
      )}
      {chatOpen && (
        <div className="kio-chat" role="dialog" aria-modal="true" aria-label="채팅">
          <button className="focus-close kio-icon kio-chat__close" onClick={() => setChatOpen(false)} aria-label="닫기"><X /></button>
          <Suspense fallback={null}><ChatPage /></Suspense>
        </div>
      )}
      {dialogKey === 'morning' && <MorningBrief onClose={closeMorning} />}
      {dialogKey === 'night-report' && showReport && (
        <DayReport date={date} blocks={blocks} missedIds={missed} periods={periods.data ?? []} onClose={() => setReportSeen(date)} />
      )}
      {(dialogKey === 'academy-departure' || dialogKey === 'academy-move') && (showAcademyDeparture || showAcademyMove) && academyNext && (
        <div className="kio-pop kio-pick" role="dialog" aria-modal="true" aria-label="쉬는 시간 이동 안내 및 학원 준비물">
          <div className={`kio-pick__card${showAcademyMove && !academySupplyResolved && forAcademy.length > 0 ? ' is-split' : ''}`}>
            <span className="kio-pop__time">{showAcademyMove ? (outingIsMeal ? '나갈 시간' : '학원 이동 시간') : `쉬는 시간 · ${hm(departAt!)}부터`}</span>
            <h2>{showAcademyMove ? (outingIsMeal ? `${academyNext.title} · 지금 나가요` : '바로 학원으로 가요') : '라운지 또는 스퀘어로 가요'}</h2>
            <div className="kio-move__map">
            {showAcademyMove ? (
              <>
                <WayOut seat={homeSeat} to="door" toLabel="출입구로" outside={academyWay.data?.found ? <RouteMap route={academyWay.data} start={academyNext.start!} title={academyNext.title} /> : undefined} />
                <p className="kio-pop__q num">{academyNext.location || academyNext.title} · {hm(academyNext.start!)}</p>
              </>
            ) : (
              <>
                <WayOut seat={homeSeat} to="square" toLabel="라운지 또는 스퀘어로" />
                <p className="kio-pop__q num">라운지 또는 스퀘어 · {hm(goAt)} {outingIsMeal ? '출발' : '학원 출발'}{academyWay.data?.found ? ` · 걸어서 ${academyWay.data.walk}분` : ''}</p>
              </>
            )}
            </div>
            <div className="kio-move__sup">
            {(!showAcademyMove || !academySupplyResolved) && forAcademy.length > 0 && <>
              <h3 className="num">{academyNext.title} 준비물 {academyBookPacked}/{academyBookTotal}</h3>
            </>}
            {(!showAcademyMove || !academySupplyResolved) && <CoverFan books={forAcademy.flatMap((it) => (it.skipped ? [] : it.items?.length ? it.items.map((x) => ({ name: x.name, cover: x.cover, location: x.location, packed: x.packed, subject: x.subject ?? it.subject })) : [{ name: it.title, packed: Boolean(it.packed), subject: it.subject }]))} />}
            {(!showAcademyMove || !academySupplyResolved) && <ul className="kio-pick__list">
              {forAcademy.map((it) => (
                <li key={it.id} className={`${it.packed ? 'is-packed' : ''}${it.skipped ? ' is-skipped' : ''}`}>
                  <div className="kio-supply-row">
                    <button onClick={() => void packToday(it)} disabled={it.skipped || Boolean(it.packed)}>
                      <i className="kio-tick">{it.packed && !it.skipped ? <Check size={18} strokeWidth={3} /> : null}</i>
                      <b>{it.title}{it.items?.length ? <small className="kio-supply-sub">{it.items.map((book) => `${book.name}${book.location ? ` (${book.location})` : ''}`).join(' · ')}</small> : null}</b>
                      <span>{it.skipped ? '안 챙김' : it.items?.length ? `${it.items.filter((x) => x.packed).length}/${it.items.length}권` : it.packed ? '챙김' : '챙겨야 함'}</span>
                    </button>
                    <button className={`kio-skip${it.skipped ? ' is-on' : ''}`} onClick={() => void packToday(it, true)}>{it.skipped ? '챙길래요' : '안 챙겨요'}</button>
                  </div>
                </li>
              ))}
            </ul>}
            </div>
            <div className="kio-pop__go">
              <button className="kio-pop__btn" onClick={() => {
                setSupplyScan(false);
                if (showAcademyMove) setAcademyMoveAsked(leaveKey);
                else setGoAsked(leaveKey);
              }}>{showAcademyMove ? (outingIsMeal ? '나갈게요' : '학원으로 이동할게요') : (forAcademy.length && !academySupplyResolved ? `확인 · 미챙김 ${Math.max(0, academyBookTotal - academyBookPacked)}권` : '확인')}</button>
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'supplies' && showSupplies && supplies.data && (
        <div className="kio-pop kio-pick" role="dialog" aria-modal="true" aria-label="준비물">
          <div className="kio-pick__card">
            <h2>준비물 챙겼어요?</h2>
            <CoverFan books={supplies.data.next.flatMap((it) => (it.skipped ? [] : (it.items ?? []).map((x) => ({ name: x.name, cover: x.cover, location: x.location, packed: x.packed, subject: x.subject ?? it.subject }))))} />
            <ul className="kio-pick__list">
              {([['school', '학교'], ['academy', '학원'], ['other', '그 밖에']] as const).map(([g, name]) => {
                const list = supplies.data!.next.filter((x) => (x.group ?? 'other') === g);
                if (!list.length) return null;
                return [
                  <li key={`h-${g}`} className="kio-supply-head">{name}</li>,
                  ...list.map((it) => (
                    <li key={it.id} className={`${it.packed ? 'is-packed' : ''}${it.skipped ? ' is-skipped' : ''}${it.takeOut === false ? ' is-later' : ''}`}>
                      <div className="kio-supply-row">
                        <button onClick={() => void packSupply(it)} disabled={it.skipped}>
                          <i className="kio-tick">{it.packed && !it.skipped ? <Check size={18} strokeWidth={3} /> : null}</i>
                          <b>{it.title}{it.items?.length && !it.skipped ? <small className="kio-supply-sub">{it.items.map((x) => `${x.name}${x.location ? ` (${x.location})` : ''}`).join(' · ')}</small> : null}</b>
                          <span>{it.skipped ? '안 챙김' : it.group === 'academy' ? (it.takeOut ? `지금 꺼내기${it.at ? ` · ${it.at}` : ''}` : it.at ? `${it.at} 가기 전 쉬는 시간에` : (it.academy || '')) : (it.subject || '')}{!it.skipped && it.items?.length ? ` ${it.items.filter((x) => x.packed).length}/${it.items.length}` : ''}</span>
                        </button>
                        <button className={`kio-skip${it.skipped ? ' is-on' : ''}`} onClick={() => void skipSupply(it)}>{it.skipped ? '챙길래요' : '안 챙겨요'}</button>
                      </div>
                    </li>
                  )),
                ];
              })}
              {(supplies.data.studyPrep?.length ?? 0) > 0 ? [
                <li key="h-study-prep" className="kio-supply-head">라운지·그린스퀘어에서 할 공부</li>,
                ...(supplies.data.studyPrep ?? []).map((m) => {
                  const on = sqPacked.includes(m.id);
                  return (
                    <li key={`study-prep-${m.id}`} className={on ? 'is-packed' : ''}>
                      <div className="kio-supply-row">
                        <button onClick={() => toggleSq(m.id)}>
                          <i className="kio-tick">{on ? <Check size={18} strokeWidth={3} /> : null}</i>
                          <b>{m.title}<small className="kio-supply-sub">{m.taskTitle}{m.subject ? ` · ${m.subject}` : ''}</small></b>
                          <span>{m.location}{m.time ? ` · ${String(m.time).slice(0, 5)}` : ''} · 지금 꺼내기</span>
                        </button>
                      </div>
                    </li>
                  );
                }),
              ] : (supplies.data.square ?? []).length > 0 ? [
                <li key="h-square" className="kio-supply-head">라운지·스퀘어에서 할 것</li>,
                ...(supplies.data.square ?? []).map((m) => {
                  const on = sqPacked.includes(m.id);
                  return (
                    <li key={`sq-${m.id}`} className={on ? 'is-packed' : ''}>
                      <div className="kio-supply-row">
                        <button onClick={() => toggleSq(m.id)}>
                          <i className="kio-tick">{on ? <Check size={18} strokeWidth={3} /> : null}</i>
                          <b>{m.title}</b>
                          <span>지금 꺼내기</span>
                        </button>
                      </div>
                    </li>
                  );
                }),
              ] : []}
            </ul>
            {supplyScan && <div className="kio-scan__cam kio-supply-cam"><Scanner key={scanKey} manualEntry={false} hint="" onCode={(code) => { void packByScan(code); }} /></div>}
            {scanMsg && supplyScan && <p className="kio-scan__msg">{scanMsg}</p>}
            <div className="kio-pop__go">
              {supplies.data.next.some((x) => !x.packed && !x.skipped && x.items?.length) && <button className="kio-pop__btn is-quiet" onClick={() => { setScanMsg(''); setSupplyScan((v) => !v); }}>{supplyScan ? '카메라 닫기' : '라벨 찍기'}</button>}
              {supplies.data.next.every((x) => x.packed || x.takeOut === false) && (supplies.data.studyPrep?.length ? supplies.data.studyPrep.every((m) => sqPacked.includes(m.id)) : (supplies.data.square ?? []).every((m) => sqPacked.includes(m.id)))
                ? <button className="kio-pop__btn" onClick={() => { setSupplyScan(false); setSupplyAsked(date); }}>다 챙겼어요</button>
                : <>
                    <button className="kio-pop__btn is-quiet" onClick={() => { setSupplyScan(false); setSupplyLater(Date.now() + 10 * 60_000); }}>10분 뒤에</button>
                    <button className="kio-pop__btn" onClick={() => { setSupplyScan(false); setSupplyAsked(date); }}>아침에 챙길게요</button>
                  </>}
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'homework' && hwNow && range && Date.now() > hwLater && (
        <div className="kio-pop" role="dialog" aria-modal="true" aria-label="학원 숙제">
          <div className="kio-pop__card">
            <span className="kio-pop__time">{hwNow.academy}</span>
            <h2>{hwNow.title}</h2>
            <p className="kio-pop__q">{/회/.test(hwNow.unit) ? '숙제가 몇 회차부터 몇 회차까지예요?' : '숙제가 어디부터 어디까지예요?'}</p>
            {(['from', 'to'] as const).map((k) => (
              <div key={k} className="kio-page" role="group" aria-label={k === 'from' ? '시작' : '끝'}>
                {(/회/.test(hwNow.unit) ? [-1] : [-10, -1]).map((d) => <button key={d} type="button" className="kio-step" onClick={() => setHwRange({ ...range, [k]: clampHw(range[k] + d) })}>{d}</button>)}
                <b className="kio-page__n num">{range[k]}<small>{hwNow.unit}{k === 'from' ? '부터' : '까지'}</small></b>
                {(/회/.test(hwNow.unit) ? [1] : [1, 10]).map((d) => <button key={d} type="button" className="kio-step" onClick={() => setHwRange({ ...range, [k]: clampHw(range[k] + d) })}>+{d}</button>)}
              </div>
            ))}
            <div className="kio-pop__go">
              <button className="kio-pop__btn is-quiet" onClick={() => setHwLater(Date.now() + 10 * 60_000)}>나중에</button>
              <button className="kio-pop__btn is-quiet" onClick={() => void saveHw(true)}>숙제 없음</button>
              <button className="kio-pop__btn" onClick={() => void saveHw(false)}>저장</button>
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'move-tasks' && showMove && (
        <div className="kio-pop kio-pick" role="dialog" aria-modal="true" aria-label="남은 할 일">
          <div className="kio-pick__card">
            <h2>남은 할 일, 내일로 미룰까요?</h2>
            <ul className="kio-pick__list">
              {leftToday.map((b) => (
                <li key={b.id}>
                  <button onClick={() => void moveTomorrow([b.id])}>
                    <b>{b.title}</b>
                    <span>내일로</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="kio-pop__go">
              <button className="kio-pop__btn is-quiet" onClick={() => setMoveAsked(date)}>안 미룰게요</button>
              <button className="kio-pop__btn" onClick={() => void moveTomorrow(leftToday.map((b) => b.id)).then(() => setMoveAsked(date))}>모두 내일로</button>
            </div>
          </div>
        </div>
      )}
      {dialogKey === 'gl-return' && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label="복귀">
          <span className="kio-pop__time num">{hm(nowMin % 1440)}</span>
          <h2>복귀 찍고 와요</h2>
          <p className="kio-pop__q">그린램프 키오스크</p>
        </div>
      )}
      {dialogKey === 'go-home' && showHome && (
        <div className="kio-pop kio-pick" role="dialog" aria-modal="true" aria-label="집으로">
          <div className="kio-pick__card">
            <span className="kio-pop__time num">{hm(nowMin % 1440)}</span>
            <h2>이제 집으로 가요</h2>
            <div className="kio-move__map">
              <WayOut seat={homeSeat} to="door" toLabel="출입구로" outside={homeWay.data?.found ? <RouteMap route={homeWay.data} start={(nowMin % 1440) + homeWay.data.lead} title="집" /> : undefined} />
              <p className="kio-pop__q num">{homeTo.replace(/^대구\s*수성구\s*/, '')}{homeWay.data?.found ? ` · 걸어서 ${homeWay.data.walk}분` : ''}</p>
            </div>
            <div className="kio-pop__go"><button className="kio-pop__btn" onClick={() => setHomeAsked(date)}>집에 갈게요</button></div>
          </div>
        </div>
      )}
      {dialogKey === 'pick-book' && picking && (
        <div className="kio-pop kio-pick" role="dialog" aria-modal="true" aria-label="책 고르기">
          <div className="kio-pick__card">
            <h2>무엇을 공부해요?</h2>
            {books.isLoading && !books.data && <p className="kio-pop__q">자료함을 불러오고 있어요</p>}
            {books.isError && <button className="kio-pop__btn is-quiet" onClick={() => void books.refetch()}>다시 불러오기</button>}
            <div className="kio-books" role="list">
              {(vocabBooks.data ?? []).map((v, i) => (
                <button key={`v-${v.id}`} role="listitem" className="kio-book is-vocab" style={{ ['--i' as string]: i }} onClick={() => { setPicking(false); setVocabOpen(v.id); }}>
                  <span className="kio-book__cover"><b>단어</b></span>
                  <span className="kio-book__title">{v.title}</span>
                  <span className="kio-book__sub">단어 학습</span>
                </button>
              ))}
              {(books.data ?? []).filter((m) => m.status !== 'done' && m.status !== 'filed').map((m, i) => {
                const p = m.pages_total ? Math.min(1, (m.pages_done ?? 0) / m.pages_total) : null;
                return (
                  <button key={m.id} role="listitem" className="kio-book" style={{ ['--i' as string]: i + (vocabBooks.data?.length ?? 0) }} onClick={() => void pickBook(m)}>
                    <span className="kio-book__cover">{m.cover_url ? <img src={m.cover_url} alt="" loading="lazy" /> : <b>{m.title}</b>}</span>
                    <span className="kio-book__title">{m.title}</span>
                    <span className="kio-book__sub num">{[m.subject, m.pages_total ? `${m.pages_done ?? 0}/${m.pages_total}${m.progress_unit === 'round' ? '회' : '쪽'}` : ''].filter(Boolean).join(' · ')}</span>
                    {p != null && <i className="kio-book__bar" style={{ ['--p' as string]: p }} />}
                  </button>
                );
              })}
              <button role="listitem" className={`kio-book is-etc${etc != null ? ' is-on' : ''}`} onClick={() => setEtc('')}>
                <span className="kio-book__cover"><Plus size={34} aria-hidden /></span>
                <span className="kio-book__title">기타</span>
                <span className="kio-book__sub">직접 쓰기</span>
              </button>
            </div>
            {etc != null && (
              <form className="kio-pop__why" onSubmit={(e) => { e.preventDefault(); if (etc.trim()) { setPicking(false); void startSitting(null, 0, etc.trim()); setEtc(null); } }}>
                <input className="input" autoFocus value={etc} onChange={(e) => setEtc(e.target.value)} maxLength={60} placeholder="무엇을 공부해요" aria-label="무엇을 공부해요" />
                <button type="submit" className="round-send" disabled={!etc.trim()} aria-label="시작"><ArrowUp size={24} strokeWidth={2.6} /></button>
              </form>
            )}
            <div className="kio-pop__go"><button className="kio-pop__btn is-quiet" onClick={() => { setPicking(false); setEtc(null); }}>닫기</button></div>
          </div>
        </div>
      )}
      {asleep && <button className="kio-sleep" aria-label="화면 켜기" onClick={() => setAsleep(false)} />}
      {dialogKey === 'managed-reason' && showMiss && miss && !asleep && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label={`${miss.no ?? miss.n}교시 사유`}>
          <div className="kio-pop__card">
            <span className="kio-pop__time num">{Number(miss.date.slice(5, 7))}/{Number(miss.date.slice(8, 10))} {miss.start} – {miss.end}</span>
            <h2>{miss.no ?? miss.n}교시 사유</h2>
            <div className="kio-chips" role="group" aria-label="사유">
              {['학원', '학교', '병원', '집에서 공부', '이동 중', '다른 좌석 이용', '기타'].map((r) => (
                <button key={r} type="button" className={`kio-chip${missWhy === r ? ' is-on' : ''}`} aria-pressed={missWhy === r} onClick={() => setMissWhy(r)}>{r}</button>
              ))}
            </div>
            <form className="kio-pop__why" onSubmit={(e) => { e.preventDefault(); void sendMiss(); }}>
              <input className="input" value={missWhy} onChange={(e) => setMissWhy(e.target.value)} maxLength={200} placeholder="사유" aria-label="사유" />
              <button className="round-send" disabled={!missWhy.trim()} aria-label="보내기"><ArrowUp size={24} strokeWidth={2.6} /></button>
            </form>
            <div className="kio-pop__go">
              <button className="kio-pop__btn is-quiet" onClick={() => setLaterKey({ key: missKey, until: Date.now() + 10 * 60_000 })}>나중에</button>
            </div>
          </div>
        </div>
      )}

      {dialogKey === 'seat-reason' && back && !asleep && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label="자리 비움 사유">
          <div className="kio-pop__card">
            <span className="kio-pop__time num">{back.sec != null && back.sec < 60 ? `${back.sec}초` : `${back.away}분`} 자리 비움</span>
            <h2>어디 다녀왔어요?</h2>
            <div className="kio-chips">
              {['쉬는 시간', '화장실', '전화', '리셉션', '라운지', '스퀘어', '물', '기타'].map((r) => (
                <button key={r} className="kio-chip" onClick={() => void sendBack(r)}>{r}</button>
              ))}
            </div>
            <form className="kio-pop__why" onSubmit={(e) => { e.preventDefault(); if (backWhy.trim()) void sendBack(backWhy); }}>
              <input className="input" value={backWhy} onChange={(e) => setBackWhy(e.target.value)} maxLength={100} placeholder="사유" aria-label="사유" />
              <button className="round-send" disabled={!backWhy.trim()} aria-label="보내기"><ArrowUp size={24} strokeWidth={2.6} /></button>
            </form>
          </div>
        </div>
      )}

      {dialogKey === 'academy-confirm' && askAcademy && academyNow && (
        <div className="kio-pop" role="alertdialog" aria-modal="true" aria-label="학원">
          <div className="kio-pop__card">
            <span className="kio-pop__time num">{academyNow.title} · {clockOf(academyNow.start!)} – {clockOf(academyNow.end!)}</span>
            <h2>학원 일찍 끝났어요?</h2>
            <div className="kio-pop__go is-three">
              <button className="kio-pop__btn is-quiet" onClick={() => void answerAcademy(null)}>닫기</button>
              <button className="kio-pop__btn is-quiet" onClick={() => void answerAcademy('cancelled')}>휴강이에요</button>
              <button className="kio-pop__btn" onClick={() => void answerAcademy('early')}>일찍 끝났어요</button>
            </div>
          </div>
        </div>
      )}

      {watching && (
        <div className="kio-watch" role="status"><Eye size={18} /> {watch.data?.by || '엄마'}가 카메라로 보고 있어요</div>
      )}

      {dialogKey === 'pair' && !paired && (
        <div className="kio-pop kio-pair" role="dialog" aria-modal="true" aria-label="키오스크 시작">
          <div className="kio-pop__card">
            <h2>이 아이패드를 키오스크로 쓸까요?</h2>
            <div className="kio-pop__go">
              <button className="kio-pop__btn" onClick={() => void pair()}>시작</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const clockOf = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

type SeatEntry = { kind: 'seated' | 'away' | 'academy' | 'left' | 'outing'; at: string; reason: string; detail: string };
const minutesWord = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);

/** 23:45 일일 리포트: the day at a glance before going home. */
function DayReport({ date, blocks, missedIds, periods, onClose }: { date: string; blocks: Block[]; missedIds: Set<string | null>; periods: MP[]; onClose: () => void }) {
  const stats = useQuery({ queryKey: ['study-stats-report', date], queryFn: () => get<{ todayMinutes: number; goalMinutes: number; todaySubjects: { subject: string; minutes: number }[] }>('/api/study/stats?days=7'), staleTime: 60_000 });
  const seat = useQuery({ queryKey: ['seat-log-report', date], queryFn: () => get<SeatEntry[]>('/api/kiosk/seat-log'), staleTime: 60_000 });
  const changed = useQuery({ queryKey: ['kiosk-changes', date], queryFn: () => get<{ kind: 'time' | 'moved' | 'missed'; text: string }[]>('/api/kiosk/changes'), staleTime: 60_000 });
  const sessions = useQuery({ queryKey: ['kiosk-day-log', date], queryFn: () => get<{ at: string; minutes: number; subject: string; title: string }[]>('/api/kiosk/day-log'), staleTime: 60_000 });
  const tomorrow = useQuery({ queryKey: ['week', addDays(date, 1), 1, false], queryFn: () => get<{ days: Day[] }>(`/api/schedule/week?from=${addDays(date, 1)}&days=1&external=0`), staleTime: 60_000 });
  const tasks = blocks.filter((b) => b.kind === 'task');
  const done = tasks.filter((b) => b.completed);
  const notDone = tasks.filter((b) => !b.completed);
  const ticked = periods.filter((p) => p.status === 'done' || p.status === 'missed' || p.status === 'pending');
  const kept = ticked.filter((p) => p.status === 'done').length;
  const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  const log = seat.data ?? [];
  let awayCount = 0; let awayMin = 0;
  log.forEach((x, i) => {
    if (x.kind !== 'away' || x.reason === '쉬는 시간') return;
    const back = log.slice(i + 1).find((y) => y.kind === 'seated');
    awayCount++; if (back) awayMin += Math.max(0, toMin(back.at) - toMin(x.at));
  });
  const study = stats.data?.todayMinutes ?? 0;
  const goal = stats.data?.goalMinutes ?? 0;
  const first = (tomorrow.data?.days?.[0]?.blocks ?? []).filter((b) => b.start != null && !b.cancelled && ['task', 'lesson', 'recurring', 'change'].includes(b.kind)).sort((a, b) => a.start! - b.start!).slice(0, 3);
  return (
    <div className="kio-pop" role="dialog" aria-modal="true" aria-label="오늘 리포트">
      <div className="kio-pop__card kio-report">
        <span className="kio-pop__time">오늘 리포트</span>
        <div className="kio-report__big num">{minutesWord(study)}</div>
        {goal > 0 && <div className="kio-report__bar"><i style={{ width: `${Math.min(100, Math.round((study / goal) * 100))}%` }} /></div>}
        {goal > 0 && <small className="kio-report__goal num">목표 {minutesWord(goal)}</small>}
        <div className="kio-report__stats">
          <div><b className="num">{done.length}/{tasks.length}</b><span>할 일</span></div>
          {ticked.length > 0 && <div><b className="num">{kept}/{ticked.length}</b><span>관리 교시</span></div>}
          <div><b className="num">{awayCount ? minutesWord(awayMin) : '0분'}</b><span>자리 비움{awayCount ? ` ${awayCount}번` : ''}</span></div>
        </div>
        {(stats.data?.todaySubjects?.length ?? 0) > 0 && (
          <div className="kio-report__subjects">{stats.data!.todaySubjects.slice(0, 4).map((x) => <span key={x.subject}>{x.subject} <b className="num">{minutesWord(x.minutes)}</b></span>)}</div>
        )}
        {ticked.length > 0 && (
          <div className="kio-report__periods" aria-label="관리 교시">
            {ticked.map((p) => <span key={p.n} className={`is-${p.status}`}><b className="num">{p.n}</b></span>)}
          </div>
        )}
        {(sessions.data?.length ?? 0) > 0 && (
          <ul className="kio-report__log" aria-label="공부 기록">
            {sessions.data!.map((x, i) => <li key={i}><b className="num">{x.at}</b><span>{x.title || x.subject || '공부'}</span><em className="num">{minutesWord(x.minutes)}</em></li>)}
          </ul>
        )}
        {done.length > 0 && (
          <ul className="kio-report__list is-done">
            {done.map((b) => <li key={b.id}><Check size={16} strokeWidth={3} /><span>{b.title}</span></li>)}
          </ul>
        )}
        {notDone.length > 0 && (
          <ul className="kio-report__list">
            {notDone.map((b) => <li key={b.id} className={missedIds.has(b.id) ? 'is-x' : ''}><X size={16} strokeWidth={3} /><span>{b.title}</span></li>)}
          </ul>
        )}
        {(changed.data?.length ?? 0) > 0 && (
          <div className="kio-report__coach" aria-label="변경사항">
            <h3>변경사항</h3>
            <ul className="kio-report__changes">{changed.data!.map((c, i) => <li key={i} className={`is-${c.kind}`}>{c.text}</li>)}</ul>
          </div>
        )}
        {first.length > 0 && (
          <div className="kio-report__next"><small>내일</small>{first.map((b) => <span key={`${b.kind}${b.id}`}><b className="num">{String(Math.floor(b.start! / 60)).padStart(2, '0')}:{String(b.start! % 60).padStart(2, '0')}</b> {b.title}</span>)}</div>
        )}
        <div className="kio-pop__go"><button className="kio-pop__btn" onClick={onClose}>확인</button></div>
      </div>
    </div>
  );
}

type Morning = { supplies: { title: string; items: string[] }[]; goal: number; minutes: number; yesterday: number; missedYesterday: number; tasks: { title: string; at: string | null; m: number; range: string | null }[]; academies: { title: string; at: string; until: string }[] };

/** 아침 8:55: what today holds, and how yesterday went. */
function MorningBrief({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['kiosk-morning', todayKST()], queryFn: () => get<Morning>('/api/kiosk/morning'), staleTime: 5 * 60_000 });
  const coach = useQuery({ queryKey: ['kiosk-advice-morning', todayKST()], queryFn: () => get<{ lines: { text: string }[] }>('/api/kiosk/advice?mode=morning'), staleTime: 5 * 60_000 });
  const m = q.data;
  if (!m) return null;
  // one line of the day: 학원 and 할 일 in time order (untimed ones last)
  const line = [
    ...m.academies.map((a) => ({ at: a.at, title: a.title, tail: `${a.until}까지`, academy: true })),
    ...m.tasks.map((t) => ({ at: t.at, title: `${t.title}${t.range && !t.title.includes(t.range.replace(/(쪽|회).*$/, '')) ? ` ${t.range}` : ''}`, tail: minutesWord(t.m || 0), academy: false })),
  ].sort((x, y) => (x.at ?? '99') .localeCompare(y.at ?? '99'));
  return (
    <div className="kio-pop" role="dialog" aria-modal="true" aria-label="오늘 일정">
      <div className="gl-brief">
        <div className="gl-brief__side">
          <span className="gl-brief__kicker">오늘 일정</span>
          <div className="gl-brief__big num">{m.tasks.length}<small>개</small></div>
          <span className="gl-brief__sub num">할 일 {minutesWord(m.minutes)} · 목표 {minutesWord(m.goal)}</span>
          <div className="gl-brief__stats">
            <div><b className="num">{minutesWord(m.yesterday)}</b><span>어제 공부</span></div>
            <div><b className="num">{m.missedYesterday}</b><span>어제 못 한 일</span></div>
            <div><b className="num">{m.academies.length}</b><span>오늘 학원</span></div>
          </div>
        </div>
        <div className="gl-brief__main">
          {line.length > 0 && (
            <ul className="gl-line" aria-label="오늘">
              {line.map((x, i) => <li key={i} className={x.academy ? 'is-academy' : ''} style={{ ['--i' as string]: i }}><b className="num">{x.at ?? '--:--'}</b><span>{x.title}</span><em className="num">{x.tail}</em></li>)}
            </ul>
          )}
          {m.supplies.length > 0 && (
            <div className="gl-box" aria-label="챙길 준비물">
              <h3>챙길 준비물</h3>
              <ul>{m.supplies.map((x, i) => <li key={i}>{x.title}{x.items.length ? ` · ${x.items.join(', ')}` : ''}</li>)}</ul>
            </div>
          )}
          {(coach.data?.lines.length ?? 0) > 0 && (
            <div className="gl-box" aria-label="학습 조언">
              <h3>학습 조언</h3>
              <p>{coach.data!.lines.slice(0, 3).map((l) => l.text).join(' ')}</p>
            </div>
          )}
        </div>
        <div className="gl-brief__go"><button className="kio-pop__btn" onClick={onClose}>확인</button></div>
      </div>
    </div>
  );
}
