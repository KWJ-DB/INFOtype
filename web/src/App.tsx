import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { SessionProvider, useMeQuery } from './lib/session';
import { isNativeApp } from './lib/native';
import { QrStepUpHost } from './components/QrStepUp';
import { ActiveSittingBar } from './pages/materials-common';
import { post } from './lib/api';
import { Shell } from './components/Shell';
import { AuthPage } from './pages/Auth';
import { Skeleton } from './components/ui';
import OpenInBrowser from './pages/OpenInBrowser';
import SharedProject from './pages/SharedProject';

const Today = lazy(() => import('./pages/Today'));
const QrApprove = lazy(() => import('./pages/QrApprove'));
const Supplies = lazy(() => import('./pages/Supplies'));
const Habits = lazy(() => import('./pages/Habits'));
const Materials = lazy(() => import('./pages/Materials'));
const ScanStudy = lazy(() => import('./pages/ScanStudy'));
const Schedule = lazy(() => import('./pages/Schedule'));
const Tasks = lazy(() => import('./pages/Tasks'));
const Assessments = lazy(() => import('./pages/Assessments'));
const AssessmentDetail = lazy(() => import('./pages/AssessmentDetail'));
const Projects = lazy(() => import('./pages/Projects'));
const ProjectDetail = lazy(() => import('./pages/ProjectDetail'));
const LogPage = lazy(() => import('./pages/LogPage'));
const Lectures = lazy(() => import('./pages/Lectures'));
const Grades = lazy(() => import('./pages/Grades'));
const GradebookPage = lazy(() => import('./pages/Gradebook'));
const Memos = lazy(() => import('./pages/Memos'));
const Files = lazy(() => import('./pages/Files'));
const Mail = lazy(() => import('./pages/Mail'));
const School = lazy(() => import('./pages/School'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const Study = lazy(() => import('./pages/Study'));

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
  const [locking, setLocking] = useState(() => !isNativeApp && !isUnlocked());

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
    if (!me) return;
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
        <div className="login-welcome-avatar">{(welcome.avatar || me?.avatarData) ? <img src={welcome.avatar || me?.avatarData || ''} alt="" /> : <span>{(welcome.name || me?.name || 'IT').slice(0, 1)}</span>}<span className="login-welcome-check"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg></span></div>
        <h1>다시 오셨네요, {welcome.name || me?.name || '반가워요'}</h1><p>안전하게 로그인했어요.</p>
      </div>
    </div>
  );

  // Opened from a KakaoTalk message: no sign-in needed to get there.
  if (window.location.pathname === '/open') return <OpenInBrowser />;
  // A project shared by link: anyone with the address can read it, so no sign-in.
  if (window.location.pathname.startsWith('/p/')) return <SharedProject />;
  // Quick scan by secret link (from the quick timetable): no sign-in, only the scan actions.
  const scanLink = /^\/s\/([A-Za-z0-9_-]{20,})$/.exec(window.location.pathname);
  if (scanLink) return <div className="main scan-public"><Suspense fallback={<PageFallback />}><ScanStudy token={scanLink[1]} /></Suspense></div>;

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

  return (
    <SessionProvider me={me}>
      {reveal && <div className="reveal" style={{ '--x': `${reveal.x}px`, '--y': `${reveal.y}px` } as React.CSSProperties} onAnimationEnd={() => setReveal(null)} />}
      {welcomeCard}
      <QrStepUpHost />
      <ActiveSittingBar />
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
