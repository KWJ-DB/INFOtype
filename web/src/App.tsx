import { showWelcome } from './components/WelcomeHost';
import { lazy, Suspense, useEffect, useState } from 'react';
import { SkeletonSuspense } from 'skullet/react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { get, readKioskToken, saveKioskToken, saveStudentToken, setCsrf, setKioskToken } from './lib/api';
import { useQueryClient } from '@tanstack/react-query';
import { SessionProvider, useMeQuery } from './lib/session';
import { isNativeApp } from './lib/native';
import { reloadIfStale } from './lib/stale';

/** A screen loaded when first opened; if its file is from a version replaced since, reload to the new one. */
const PRELOAD: (() => Promise<unknown>)[] = [];
function skipBackgroundWarmup() {
  const p = window.location.pathname;
  return p === '/kiosk' || p.startsWith('/k/') || p === '/s' || p.startsWith('/s/')
    || p === '/home-station' || p === '/home-camera' || p === '/scan';
}
function lazyPage<T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>, preload = false) {
  if (preload) PRELOAD.push(() => load().catch(() => undefined));
  return lazy(() => load().catch((e) => { if (reloadIfStale(e)) return new Promise<{ default: T }>(() => {}); throw e; }));
}
// the QR step-up sheet loads after the first screen (it is only shown when a passkey is asked on another device)
const QrStepUpLazy = lazy(() => import('./components/QrStepUp').then((m) => ({ default: m.QrStepUpHost })));
import { FocusAskHost } from './components/FocusAsk';
import { PlanWatch } from './components/PlanWatch';
const QrStepUpHost = () => <Suspense fallback={null}><QrStepUpLazy /></Suspense>;
const ActiveSittingBar = lazy(() => import('./pages/materials-common').then((m) => ({ default: m.ActiveSittingBar })));
const PadTimerHost = lazy(() => import('./components/PadTimer').then((m) => ({ default: m.PadTimerHost })));
const ScanBurstHost = lazy(() => import('./components/ScanBurst').then((m) => ({ default: m.ScanBurstHost })));
import { post } from './lib/api';
// after sign-in only: the sign-in screen loads without the whole app behind it
const Shell = lazy(() => import('./components/Shell').then((m) => ({ default: m.Shell })));
// sign-in is fetched only when it is needed (most opens are already signed in)
const AuthPage = lazy(() => import('./pages/Auth').then((m) => ({ default: m.AuthPage })));
import { Skeleton } from './components/ui';
const OpenInBrowser = lazy(() => import('./pages/OpenInBrowser'));
const NativeStepUp = lazy(() => import('./pages/NativeStepUp'));
const SharedProject = lazy(() => import('./pages/SharedProject'));
const SharedTimetable = lazy(() => import('./pages/SharedTimetable'));

const Today = lazyPage(() => import('./pages/Today'));
const Planner = lazyPage(() => import('./pages/Planner'));
const PlanningV2 = lazyPage(() => import('./pages/PlanningV2'));
const ChatPage = lazyPage(() => import('./pages/ChatPage'));
const QrApprove = lazyPage(() => import('./pages/QrApprove'));
const Supplies = lazyPage(() => import('./pages/Supplies'));
const Habits = lazyPage(() => import('./pages/Habits'));
const Materials = lazyPage(() => import('./pages/Materials'));
const HomeStation = lazyPage(() => import('./pages/HomeStation'), false);
const HomeCamera = lazyPage(() => import('./pages/HomeCamera'), false);
const Kiosk = lazyPage(() => import('./pages/Kiosk'), false);
const StudentApp = lazyPage(() => import('./pages/StudentApp'), false);
const ScanStudy = lazyPage(() => import('./pages/ScanStudy'));
const OmrPrint = lazyPage(() => import('./pages/OmrPrint'), false);
const Schedule = lazyPage(() => import('./pages/Schedule'));
const Tasks = lazyPage(() => import('./pages/Tasks'));
const MockExams = lazyPage(() => import('./pages/MockExams'));
const Assessments = lazyPage(() => import('./pages/Assessments'));
const AssessmentDetail = lazyPage(() => import('./pages/AssessmentDetail'));
const Projects = lazyPage(() => import('./pages/Projects'));
const ProjectDetail = lazyPage(() => import('./pages/ProjectDetail'));
const LogPage = lazyPage(() => import('./pages/LogPage'));
const Lectures = lazyPage(() => import('./pages/Lectures'));
const Grades = lazyPage(() => import('./pages/Grades'));
const GradebookPage = lazyPage(() => import('./pages/Gradebook'));
const Memos = lazyPage(() => import('./pages/Memos'));
const Curriculum = lazyPage(() => import('./pages/Curriculum'));
const Vocab = lazyPage(() => import('./pages/Vocab'));
const Parent = lazyPage(() => import('./pages/Parent'), false);
const Files = lazyPage(() => import('./pages/Files'));
const Mail = lazyPage(() => import('./pages/Mail'));
const School = lazyPage(() => import('./pages/School'));
const SettingsPage = lazyPage(() => import('./pages/Settings'));
const Study = lazyPage(() => import('./pages/Study'));

/** Each visit (new tab, reopened home-screen app) starts signed out; a reload in the same tab does not. */
const UNLOCK_KEY = 'infotype.unlocked';
// The native iOS shell uses its own explicit passkey flow. It must not run the
// browser-tab auto-lock effect, because WKWebView has a separate sessionStorage.

/** Back within half an hour (the app was closed for a moment, the iPad slept, a new version loaded): still signed in. */
const SEEN_KEY = 'infotype.seen-at';
const BACK_WITHIN = 30 * 60 * 1000;
const isUnlocked = () => {
  try {
    if (sessionStorage.getItem(UNLOCK_KEY) === '1') return true;
    const seen = Number(localStorage.getItem(SEEN_KEY) || 0);
    return seen > 0 && Date.now() - seen < BACK_WITHIN;
  } catch {
    return false;
  }
};
const markSeen = () => { try { localStorage.setItem(SEEN_KEY, String(Date.now())); } catch { /* private mode */ } };
const markUnlocked = () => {
  try {
    sessionStorage.setItem(UNLOCK_KEY, '1');
  } catch {
    /* private mode: sign-in still works, it is just asked again on reload */
  }
  markSeen();
};
if (typeof window !== 'undefined') {
  // while signed in and using it, the time is kept fresh
  const keep = () => { try { if (sessionStorage.getItem(UNLOCK_KEY) === '1') markSeen(); } catch { /* ignore */ } };
  document.addEventListener('visibilitychange', keep);
  window.addEventListener('pagehide', keep);
  window.setInterval(keep, 60_000);
}

/**
 * Keep the first screen light: only the six core screens are prefetched after sign-in; less-used tools load on demand.
 */
function Warmup() {
  const qc = useQueryClient();
  useEffect(() => {
    if (skipBackgroundWarmup()) return;
    let stop = false;
    const idle = (fn: () => void) => ('requestIdleCallback' in window ? (window as unknown as { requestIdleCallback: (f: () => void, o?: object) => void }).requestIdleCallback(fn, { timeout: 2500 }) : setTimeout(fn, 800));
    idle(async () => {
      for (const load of PRELOAD) { if (stop) return; await load(); }
    });
    const t = setTimeout(() => {
      if (stop) return;
      void qc.prefetchQuery({ queryKey: ['tasks', 'all'], queryFn: () => get('/api/tasks') });
      void qc.prefetchQuery({ queryKey: ['supplies'], queryFn: () => get('/api/supplies') });
      void qc.prefetchQuery({ queryKey: ['materials'], queryFn: () => get('/api/materials') });
    }, 1800);
    return () => { stop = true; clearTimeout(t); };
  }, [qc]);
  return null;
}

/** While a screen's code arrives: the shape that screen had last time (skullet), or a plain outline the first time. */
function RouteSuspense({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const id = 'route:' + pathname.split('/').slice(0, 2).join('/');
  return <SkeletonSuspense id={id} skeleton={<PageFallback />} label="불러오는 중">{children}</SkeletonSuspense>;
}

function PageFallback() {
  // The API sleeps when idle and takes up to a minute to wake: say so after a few seconds instead of leaving a blank page.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="page" aria-busy="true">
      <Skeleton h={34} w={220} />
      <Skeleton h={220} />
      {slow && <p className="muted small" role="status">서버를 깨우는 중이에요. 처음에는 최대 1분쯤 걸려요.</p>}
    </div>
  );
}

export function App() {
  const { data: me, isLoading, error, refetch } = useMeQuery();
  const qc = useQueryClient();
  const [reveal, setReveal] = useState<{ x: number; y: number } | null>(null);
  // The dedicated, physically controlled home station keeps its signed-in kiosk
  // session across browser restarts; all normal browser visits retain the usual lock.
  // the kiosk iPad (set up once with the passkey) opens straight to the kiosk, and the 학생 app (/s) opens without it too
  const [locking, setLocking] = useState(() => !isNativeApp && !['/home-station', '/home-camera'].includes(window.location.pathname)
    && !(window.location.pathname === '/kiosk' && readKioskToken()) && !/^\/(s|k)(\/|$)/.test(window.location.pathname) && !(isUnlocked() && (markUnlocked(), true)));

  useEffect(() => {
    if (isNativeApp || !locking || isLoading) return;
    if (!me || me.passkeyCount === 0) return setLocking(false);
    // Signed in from an earlier visit: sign out so this visit asks again.
    post('/api/auth/logout')
      .catch(() => undefined)
      .finally(() => {
        qc.setQueryData(['me'], null);
        setLocking(false);
      });
  }, [locking, isLoading, me, qc]);

  // Once signed in, fetch the main screens' code in the background so moving between them is instant.
  useEffect(() => {
    if (!me || skipBackgroundWarmup()) return;
    const load = () => { for (const f of [() => import('./pages/Today'), () => import('./pages/Schedule'), () => import('./pages/Tasks'), () => import('./pages/Study'), () => import('./pages/Materials'), () => import('./pages/Assessments')]) void f().catch(() => undefined); };
    const w = window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(load, { timeout: 2500 }); else setTimeout(load, 1200);
  }, [me]);

  const [studentLink, setStudentLink] = useState<'checking' | 'in' | 'scan'>('checking');
  useEffect(() => {
    const m = /^\/[sk]\/([A-Za-z0-9_-]{20,})$/.exec(window.location.pathname);
    if (!m) return;
    const kiosk = window.location.pathname.startsWith('/k/');
    // this device already opened this address: no new sign-in round trip, straight in
    try {
      if (localStorage.getItem('infotype.student-token') === m[1]) {
        setKioskToken(m[1]);
        if (kiosk) saveKioskToken(m[1]);
        markUnlocked();
        setStudentLink('in');
        if (me) return;
      }
    } catch { /* storage off */ }
    // the first open on this device: the app shows as soon as its data comes (requests carry the address's token),
    // the sign-in happens alongside; only an unknown address turns into the old quick-scan page
    setKioskToken(m[1]);
    setStudentLink('in');
    void fetch('/api/auth/student-link', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: m[1] }) })
      .then(async (r) => {
        // only an unknown address is the old quick-scan link; a busy server or a hiccup keeps the app (its token signs requests in)
        if (r.status === 404) { setStudentLink('scan'); return; }
        if (!r.ok) { setKioskToken(m[1]); if (kiosk) saveKioskToken(m[1]); markUnlocked(); await refetch(); setStudentLink('in'); return; }
        const d = await r.json();
        setCsrf(d.csrfToken);
        saveStudentToken(m[1]);
        setKioskToken(m[1]);
        // the kiosk address: this iPad is the kiosk from now on (no passkey for its saves)
        if (kiosk) saveKioskToken(m[1]);
        markUnlocked();
        await refetch();
        setStudentLink('in');
      })
      .catch(() => { setKioskToken(m[1]); void refetch().then(() => setStudentLink('in')); });
  }, [refetch]);

  useEffect(() => {
    const onOut = () => { try { localStorage.removeItem('infotype.me-last'); } catch { /* storage off */ } qc.setQueryData(['me'], null); };
    window.addEventListener('infotype:signed-out', onOut);
    return () => window.removeEventListener('infotype:signed-out', onOut);
  }, [qc]);

  // A one-use app ticket authorizes passkey confirmation in Apple's system browser session.
  if (window.location.pathname === '/native-step-up') return <Suspense fallback={<PageFallback />}><NativeStepUp /></Suspense>;

  // Opened from a KakaoTalk message: no sign-in needed to get there.
  if (window.location.pathname === '/open') return <Suspense fallback={<PageFallback />}><OpenInBrowser /></Suspense>;
  // Answer card printing (opened in Safari from the home-screen app): no sign-in, nothing private on it.
  if (window.location.pathname === '/omr-print') return <Suspense fallback={<PageFallback />}><OmrPrint /></Suspense>;
  // 학부모 확인 by link: read only, no sign-in.
  const parentLink = /^\/parent\/([A-Za-z0-9_-]{16,80})\/?$/.exec(window.location.pathname);
  if (parentLink) return <Suspense fallback={<PageFallback />}><Parent token={parentLink[1]} /></Suspense>;
  // A project shared by link: anyone with the address can read it, so no sign-in.
  if (window.location.pathname.startsWith('/p/')) return <Suspense fallback={<PageFallback />}><SharedProject /></Suspense>;
  // A class timetable shared by link: read only, no sign-in.
  if (window.location.pathname.startsWith('/t/')) return <Suspense fallback={<PageFallback />}><SharedTimetable /></Suspense>;
  // 학생 앱 by its own secret address: signs this device in (no passkey), then the light student app.
  // (An older quick-scan address of the same shape still opens the scanner alone.)
  const scanLink = /^\/s\/([A-Za-z0-9_-]{20,})$/.exec(window.location.pathname);
  const kioskLink = /^\/k\/([A-Za-z0-9_-]{20,})$/.exec(window.location.pathname);
  if ((scanLink && studentLink !== 'scan') || kioskLink) {
    if (studentLink === 'scan') return <div className="main"><div className="empty"><p>열 수 없는 링크예요</p></div></div>;
    // the last known account on this device stands in while /api/me answers (the app shows at once)
    const linkMe = me ?? (() => { try { const t = localStorage.getItem('infotype.student-token'); const c = localStorage.getItem('infotype.link-me'); return t === (scanLink ?? kioskLink)![1] && c ? (JSON.parse(c) as typeof me) : null; } catch { return null; } })();
    if (me) { try { localStorage.setItem('infotype.link-me', JSON.stringify(me)); } catch { /* storage off */ } }
    if (studentLink !== 'in' || !linkMe) return <div className="main"><PageFallback /></div>;
    return (
      <SessionProvider me={linkMe}>
        <QrStepUpHost /><FocusAskHost /><PlanWatch />
        <Suspense fallback={<PageFallback />}>
          {kioskLink ? <Kiosk /> : <StudentApp token={scanLink![1]} />}
        </Suspense>
      </SessionProvider>
    );
  }
  if (scanLink) return <div className="main scan-public"><Suspense fallback={<PageFallback />}><ScanBurstHost token={scanLink[1]} /><ScanStudy token={scanLink[1]} /></Suspense></div>;

  if (isLoading || locking) return <div className="main"><PageFallback /></div>;
  if (error) {
    return (
      <div className="auth-form" style={{ minHeight: '100dvh' }}>
        <div className="auth-form-inner">
          <h1>서버에 연결하지 못했어요</h1>
          <p className="muted">{(error as Error).message}</p>
          <button className="btn btn-primary" onClick={() => refetch()}>다시 시도</button>
        </div>
      </div>
    );
  }
  if (!me || me.passkeyCount === 0) {
    return (
      <Suspense fallback={<div className="main"><PageFallback /></div>}>
        <AuthPage
          needsPasskey={Boolean(me && me.passkeyCount === 0)}
          onSignedIn={async (origin, name, avatar) => {
            markUnlocked();
            setReveal(origin);
            showWelcome(name ?? '', avatar);
            await Promise.all([qc.invalidateQueries(), refetch()]);
          }}
        />
      </Suspense>
    );
  }

  // A dedicated, minimal interface for the Raspberry Pi home station.
  // It deliberately bypasses the regular navigation and dashboard.
  if (window.location.pathname === '/home-station') {
    return (
      <SessionProvider me={me}>
        <QrStepUpHost /><FocusAskHost /><PlanWatch />
        <Suspense fallback={<PageFallback />}>
          <HomeStation />
        </Suspense>
      </SessionProvider>
    );
  }

  // 키오스크: the iPad on the study café desk (signed in on this visit like any other; no navigation)
  if (window.location.pathname === '/kiosk') {
    return (
      <SessionProvider me={me}>
        <QrStepUpHost /><FocusAskHost /><PlanWatch />
        <Suspense fallback={<PageFallback />}>
          <Kiosk />
        </Suspense>
      </SessionProvider>
    );
  }

  // 학생: the light app of its own (today, the book scanner, the chat), added to the home screen with its own icon
  if (window.location.pathname === '/s') {
    return (
      <SessionProvider me={me}>
        <QrStepUpHost /><FocusAskHost /><PlanWatch />
        <Suspense fallback={<PageFallback />}>
          <StudentApp token={(() => { try { return localStorage.getItem('infotype.student-token') || undefined; } catch { return undefined; } })()} />
        </Suspense>
      </SessionProvider>
    );
  }

  if (window.location.pathname === '/home-camera') {
    return (
      <SessionProvider me={me}>
        <Suspense fallback={<PageFallback />}>
          <HomeCamera />
        </Suspense>
      </SessionProvider>
    );
  }

  return (
    <SessionProvider me={me}>
      {reveal && <div className="reveal" style={{ '--x': `${reveal.x}px`, '--y': `${reveal.y}px` } as React.CSSProperties} onAnimationEnd={() => setReveal(null)} />}
      <QrStepUpHost /><FocusAskHost /><PlanWatch />
      <Suspense fallback={null}>
        <ActiveSittingBar />
        <PadTimerHost />
        <ScanBurstHost />
      </Suspense>
      <Warmup />
      <Suspense fallback={<PageFallback />}>
      <Shell>
        <RouteSuspense>
          <Routes>
            <Route path="/" element={<Today />} />
            <Route path="/schedule/*" element={<Schedule />} />
            <Route path="/qr" element={<QrApprove />} />
            <Route path="/supplies" element={<Supplies />} />
            <Route path="/habits" element={<Habits />} />
            <Route path="/materials" element={<Materials />} />
            <Route path="/scan" element={<ScanStudy />} />
            <Route path="/tasks" element={<Tasks />} />
            <Route path="/planner" element={<Planner />} />
            <Route path="/planning-v2" element={<PlanningV2 />} />
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/mock-exams" element={<MockExams />} />
            <Route path="/study" element={<Study />} />
            <Route path="/lectures" element={<Lectures />} />
            <Route path="/assessments" element={<Assessments />} />
            <Route path="/assessments/:id" element={<AssessmentDetail />} />
            <Route path="/projects" element={<Projects />} />
            <Route path="/projects/:id" element={<ProjectDetail />} />
            <Route path="/projects/:id/logs/:logId" element={<LogPage />} />
            <Route path="/grades" element={<Grades />} />
            <Route path="/grades/:id" element={<GradebookPage />} />
            <Route path="/memos" element={<Memos />} />
            <Route path="/curriculum" element={<Curriculum />} />
            <Route path="/vocab" element={<Vocab />} />
            <Route path="/vocab/:id" element={<Vocab />} />
            <Route path="/files" element={<Files />} />
            <Route path="/mail" element={<Mail />} />
            <Route path="/school" element={<School />} />
            <Route path="/settings/*" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </RouteSuspense>
      </Shell>
      </Suspense>
    </SessionProvider>
  );
}
