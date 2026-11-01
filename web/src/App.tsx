import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { SessionProvider, useMeQuery } from './lib/session';
import { isNativeApp } from './lib/native';
import { reloadIfStale } from './lib/stale';

/** A screen loaded when first opened; if its file is from a version replaced since, reload to the new one. */
function lazyPage<T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() => load().catch((e) => { if (reloadIfStale(e)) return new Promise<{ default: T }>(() => {}); throw e; }));
}
import { QrStepUpHost } from './components/QrStepUp';
import { ActiveSittingBar } from './pages/materials-common';
import { PadTimerHost } from './components/PadTimer';
import { ScanBurstHost } from './components/ScanBurst';
import { post } from './lib/api';
import { Shell } from './components/Shell';
import { AuthPage } from './pages/Auth';
import { Skeleton } from './components/ui';
import OpenInBrowser from './pages/OpenInBrowser';
import NativeStepUp from './pages/NativeStepUp';
import SharedProject from './pages/SharedProject';

const Today = lazyPage(() => import('./pages/Today'));
const QrApprove = lazyPage(() => import('./pages/QrApprove'));
const Supplies = lazyPage(() => import('./pages/Supplies'));
const Habits = lazyPage(() => import('./pages/Habits'));
const Materials = lazyPage(() => import('./pages/Materials'));
const HomeStation = lazyPage(() => import('./pages/HomeStation'));
const HomeCamera = lazyPage(() => import('./pages/HomeCamera'));
const ScanStudy = lazyPage(() => import('./pages/ScanStudy'));
const OmrPrint = lazyPage(() => import('./pages/OmrPrint'));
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
const Files = lazyPage(() => import('./pages/Files'));
const Mail = lazyPage(() => import('./pages/Mail'));
const School = lazyPage(() => import('./pages/School'));
const SettingsPage = lazyPage(() => import('./pages/Settings'));
const Study = lazyPage(() => import('./pages/Study'));

/** Each visit (new tab, reopened home-screen app) starts signed out; a reload in the same tab does not. */
const UNLOCK_KEY = 'infotype.unlocked';
// The native iOS shell uses its own explicit passkey flow. It must not run the
// browser-tab auto-lock effect, because WKWebView has a separate sessionStorage.

const isUnlocked = () => {
  try {
    return sessionStorage.getItem(UNLOCK_KEY) === '1';
  } catch {
    return false;
  }
};
const markUnlocked = () => {
  try {
    sessionStorage.setItem(UNLOCK_KEY, '1');
  } catch {
    /* private mode: sign-in still works, it is just asked again on reload */
  }
};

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
  const [welcome, setWelcome] = useState<{ name: string; avatar?: string | null } | null>(null);
  // The dedicated, physically controlled home station keeps its signed-in kiosk
  // session across browser restarts; all normal browser visits retain the usual lock.
  const [locking, setLocking] = useState(() => !isNativeApp && !['/home-station', '/home-camera'].includes(window.location.pathname) && !isUnlocked());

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
    if (!me || ['/home-station', '/home-camera'].includes(window.location.pathname)) return;
    const load = () => { for (const f of [() => import('./pages/Today'), () => import('./pages/Schedule'), () => import('./pages/Tasks'), () => import('./pages/Study'), () => import('./pages/Materials'), () => import('./pages/Assessments')]) void f().catch(() => undefined); };
    const w = window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(load, { timeout: 2500 }); else setTimeout(load, 1200);
  }, [me]);

  useEffect(() => {
    const onOut = () => qc.setQueryData(['me'], null);
    window.addEventListener('infotype:signed-out', onOut);
    return () => window.removeEventListener('infotype:signed-out', onOut);
  }, [qc]);

  // The welcome shows the moment the passkey is accepted, before the rest of the site has loaded.
  const welcomeCard = welcome && (
    <div className="login-welcome" role="status" onAnimationEnd={(e) => { if (e.currentTarget === e.target && e.animationName === 'welcome-out') setWelcome(null); }}>
      <div className="login-welcome-card">
        <div className="lw-stage">
          <svg className="lw-ring" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" /></svg>
          <svg className="lw-check" viewBox="0 0 52 52" aria-hidden="true"><path d="M12 27l10 10 18-21" /></svg>
          <div className="lw-photo">{(welcome.avatar || me?.avatarData) ? <img src={welcome.avatar || me?.avatarData || ''} alt="" /> : <span>{(welcome.name || me?.name || 'IT').slice(0, 1)}</span>}</div>
        </div>
        <h1>{welcome.name || me?.name ? `${welcome.name || me?.name}님, 어서 와요` : '어서 와요'}</h1><p>로그인했어요</p>
      </div>
    </div>
  );

  // A one-use app ticket authorizes passkey confirmation in Apple's system browser session.
  if (window.location.pathname === '/native-step-up') return <NativeStepUp />;

  // Opened from a KakaoTalk message: no sign-in needed to get there.
  if (window.location.pathname === '/open') return <OpenInBrowser />;
  // Answer card printing (opened in Safari from the home-screen app): no sign-in, nothing private on it.
  if (window.location.pathname === '/omr-print') return <Suspense fallback={<PageFallback />}><OmrPrint /></Suspense>;
  // A project shared by link: anyone with the address can read it, so no sign-in.
  if (window.location.pathname.startsWith('/p/')) return <SharedProject />;
  // Quick scan by secret link (from the quick timetable): no sign-in, only the scan actions.
  const scanLink = /^\/s\/([A-Za-z0-9_-]{20,})$/.exec(window.location.pathname);
  if (scanLink) return <div className="main scan-public"><ScanBurstHost /><Suspense fallback={<PageFallback />}><ScanStudy token={scanLink[1]} /></Suspense></div>;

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
      <>
        {welcomeCard}
        <AuthPage
          needsPasskey={Boolean(me && me.passkeyCount === 0)}
          onSignedIn={async (origin, name, avatar) => {
            markUnlocked();
            setReveal(origin);
            setWelcome({ name: name ?? '', avatar });
            await Promise.all([qc.invalidateQueries(), refetch()]);
          }}
        />
      </>
    );
  }

  // A dedicated, minimal interface for the Raspberry Pi home station.
  // It deliberately bypasses the regular navigation and dashboard.
  if (window.location.pathname === '/home-station') {
    return (
      <SessionProvider me={me}>
        <QrStepUpHost />
        <Suspense fallback={<PageFallback />}>
          <HomeStation />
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
      {welcomeCard}
      <QrStepUpHost />
      <ActiveSittingBar />
      <PadTimerHost />
      <ScanBurstHost />
      <Shell>
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/" element={<Today />} />
            <Route path="/schedule/*" element={<Schedule />} />
            <Route path="/qr" element={<QrApprove />} />
            <Route path="/supplies" element={<Supplies />} />
            <Route path="/habits" element={<Habits />} />
            <Route path="/materials" element={<Materials />} />
            <Route path="/scan" element={<ScanStudy />} />
            <Route path="/tasks" element={<Tasks />} />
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
            <Route path="/files" element={<Files />} />
            <Route path="/mail" element={<Mail />} />
            <Route path="/school" element={<School />} />
            <Route path="/settings/*" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </Shell>
    </SessionProvider>
  );
}
