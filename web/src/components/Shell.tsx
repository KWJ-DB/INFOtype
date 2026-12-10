import { forwardRef, Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CORE_NAV, useHiddenNav, useShownNav } from '../lib/navPrefs';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Languages,
  Backpack, BookOpenCheck, CalendarRange, CheckSquare, ClipboardList, Folder, Home, Menu as MenuIcon,
  PlayCircle, School, Search, Settings, Table2, Timer, ClipboardCheck, NotebookPen,
  MessageCircle,
  Route as RouteIcon,
  BarChart3,
  Swords,
  FileQuestion,
  MonitorPlay,
  Globe,
} from 'lucide-react';
import { api, get, primePasskey } from '../lib/api';
import { useSession } from '../lib/session';
import { primeWatch, watchesHere } from '../lib/studyWatch';
import type { Project, Task } from '../lib/types';
import { todayKST } from '../lib/format';
import { Dialog } from './ui';
import { CommandPalette } from './CommandPalette';
import { StudyTimerBar } from './StudyTimer';
import { PageIcon } from './PageIcon';
import { PullToRefresh } from './PullToRefresh';
import { AppStatus } from './AppStatus';
import { Glass, TabBar } from 'glisse';
import { useEdgeSwipeBack } from '../lib/gestures';
import 'glisse/styles.css';

type NavItem = { to: string; label: string; icon: ReactNode; end?: boolean; href?: string };
/** EBSi 수능특강·완성 강의 (opened in its own tab; the site does not allow being shown inside another) */
const EBSI = 'https://www.ebsi.co.kr/ebs/xip/xipa/retrieveSCVMainInfo.ebs?irecord=202603241&targetCd=D100&cookieGradeVal=high1';

export function useNav(): { group: string; items: NavItem[] }[] {
  return [
    {
      group: '하루',
      items: [
        { to: '/', label: '오늘', icon: <Home />, end: true },
        { to: '/tasks', label: '할 일', icon: <CheckSquare /> },
        { to: '/schedule', label: '시간표', icon: <CalendarRange /> },
        { to: '/planner', label: '플래너', icon: <NotebookPen /> },
        { to: '/report', label: '리포트', icon: <BarChart3 /> },
        { to: '/duel', label: '경쟁', icon: <Swords /> },
        { to: '/quiz', label: '시험지 만들기', icon: <FileQuestion /> },
        { to: '/ebsi', label: 'EBSi', icon: <MonitorPlay />, href: EBSI },
        { to: '/tongsarang', label: '통사랑', icon: <Globe />, href: 'https://tongsarang.kr/' },
        { to: '/chat', label: '채팅', icon: <MessageCircle /> },
      ],
    },
    {
      group: '공부',
      items: [
        { to: '/study', label: '공부', icon: <Timer /> },
        { to: '/materials', label: '책·프린트', icon: <BookOpenCheck /> },
        { to: '/vocab', label: '단어', icon: <Languages /> },
        { to: '/lectures', label: '강의', icon: <PlayCircle /> },
        { to: '/mock-exams', label: '모의고사', icon: <ClipboardCheck /> },
        { to: '/curriculum', label: '커리큘럼', icon: <RouteIcon /> },
      ],
    },
    {
      group: '학교',
      items: [
        { to: '/assessments', label: '시험', icon: <ClipboardList /> },
        { to: '/grades', label: '성적', icon: <Table2 /> },
        { to: '/school', label: '학교', icon: <School /> },
        { to: '/supplies', label: '준비물', icon: <Backpack /> },
      ],
    },
    {
      group: '기타',
      items: [
        { to: '/files', label: '파일', icon: <Folder /> },
      ],
    },
  ];
}

/** The menu as shown: entries turned off in settings are left out (the page itself still opens by search or link). */
export function useVisibleNav() {
  const nav = useNav();
  const hidden = useHiddenNav();
  const shown = useShownNav();
  // menus never used stay out (they come back once used, or when turned on in settings)
  const usage = useQuery({ queryKey: ['me', 'usage'], queryFn: () => get<Record<string, number>>('/api/me/usage'), staleTime: 5 * 60_000 });
  const used = (to: string) => !usage.data || CORE_NAV.includes(to) || shown.includes(to) || (usage.data[to] ?? 1) > 0;
  return nav.map((g) => ({ ...g, items: g.items.filter((i) => i.to === '/' || (!hidden.includes(i.to) && used(i.to))) })).filter((g) => g.items.length);
}

/** The projects as pages under "프로젝트", like a page tree: one tap to any of them. */
function ProjectTree() {
  const { data } = useQuery({ queryKey: ['projects'], queryFn: () => get<Project[]>('/api/projects'), staleTime: 30_000 });
  const list = (data ?? []).filter((p) => p.status !== 'done').slice(0, 8);
  if (!list.length) return null;
  return (
    <div className="nav-tree">
      {list.map((p) => (
        <NavLink key={p.id} to={`/projects/${p.id}`} className="nav-sub" title={p.title}>
          <PageIcon icon={p.icon} size={18} />
          <span className="ellipsis">{p.title}</span>
        </NavLink>
      ))}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { me } = useSession();
  // On a pad (or computer) the camera is asked for right after signing in, so a sitting started from the phone is watched at once.
  // the passkey challenge is fetched ahead so the prompt opens right on the tap
  useEffect(() => {
    if (!me) return;
    primePasskey();
    const t = setInterval(primePasskey, 3 * 60_000);
    const vis = () => { if (document.visibilityState === 'visible') primePasskey(); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [me]);
  useEffect(() => { if (me && watchesHere() && window.matchMedia?.('(pointer: coarse)').matches) primeWatch(); }, [me]);
  const nav = useVisibleNav();
  const [palette, setPalette] = useState(false);
  const [keysHelp, setKeysHelp] = useState(false);
  const [more, setMore] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const mainRef = useRef<HTMLElement>(null);
  const canBack = useCallback(() => location.pathname !== '/' && window.history.length > 1, [location.pathname]);
  const goBack = useCallback(() => navigate(-1), [navigate]);
  useEdgeSwipeBack(mainRef, canBack, goBack);
  const today = todayKST();
  const unread = useQuery({ queryKey: ['chat-unread'], queryFn: () => get<{ n: number }>('/api/chat/unread'), refetchInterval: 30_000, enabled: Boolean(me) });
  const { data: openToday } = useQuery({
    queryKey: ['tasks', 'badge', today],
    queryFn: () => get<Task[]>(`/api/tasks?from=${today}&to=${today}&open=1`),
    staleTime: 30_000,
  });

  const qc = useQueryClient();
  // Scheduling changes are user-triggered from Today/Tasks; opening the app never moves tasks silently.
  // Study café time (그린램프): once a day on visit as well, in case the server slept through its morning run.
  const greenlamp = Boolean(me.integrations.greenlamp?.connected);
  useEffect(() => {
    if (!greenlamp) return;
    const key = `infotype.greenlamp.${today}`;
    try {
      if (localStorage.getItem(key)) return;
    } catch { /* run anyway */ }
    api('/api/integrations/greenlamp/sync', { method: 'POST', body: {}, stepUp: false })
      .then(() => {
        try { localStorage.setItem(key, '1'); } catch { /* ignore */ }
        void qc.invalidateQueries({ queryKey: ['study'] });
      })
      .catch(() => undefined);
  }, [greenlamp, qc, today]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((v) => !v);
        return;
      }
      // Keyboard shortcuts (computer, iPad keyboard): never while typing or with a sheet open.
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('.dialog, .search-palette, .quick-sheet'))) return;
      const go: Record<string, string> = { '1': '/', '2': '/schedule', '3': '/tasks', '4': '/materials', '5': '/study', '6': '/planner' };
      if (e.key === '/') { e.preventDefault(); setPalette(true); }
      else if (e.key.toLowerCase() === 'n') { e.preventDefault(); navigate('/tasks?new=1'); }
      else if (e.key.toLowerCase() === 's') { e.preventDefault(); navigate('/scan'); }
      else if (go[e.key]) { e.preventDefault(); navigate(go[e.key]); }
      else if (e.key === '?') { e.preventDefault(); setKeysHelp(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    setMore(false);
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  // 탭 전환 방향: moving to a tab further right slides in from the right, and back from the left.
  const order = useMemo(() => nav.flatMap((g) => g.items.map((i) => i.to)), [nav]);
  const [dir, setDir] = useState<'next' | 'prev'>('next');
  const lastIdx = useRef(0);
  useEffect(() => {
    const idx = order.findIndex((to) => to !== '/' && location.pathname.startsWith(to));
    const i = location.pathname === '/' ? 0 : idx;
    if (i >= 0) { setDir(i >= lastIdx.current ? 'next' : 'prev'); lastIdx.current = i; }
  }, [location.pathname, order]);
  const initials = (me.name || 'IT').slice(0, me.name && /[가-힣]/.test(me.name) ? 1 : 2);
  // the phone's bottom bar is always the same four (no jumping while the menu settles)
  const tabs = useMemo(() => {
    const all = nav.flatMap((g) => g.items);
    const fixed = ['/', '/planning-v2', '/materials', '/study'].map((to) => all.find((i) => i.to === to)).filter((x): x is NonNullable<typeof x> => Boolean(x));
    return fixed.length === 4 ? fixed : all.slice(0, 4);
  }, [nav]);
  const currentTab = tabs.find((t) => (t.end ? location.pathname === t.to : location.pathname.startsWith(t.to)))?.to ?? null;
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <div className={`shell${location.pathname.startsWith('/planner') ? ' is-planner' : ''}`}>
      <aside className="sidebar" aria-label="주 메뉴">
        <Link to="/" className="brand brand-link" aria-label="INFOtype 홈으로">
          <img className="brand-mark" src="/favicon.svg?v=19" alt="" />
          <span className="brand-name">INFOtype</span>
        </Link>
        <button className="search-trigger" onClick={() => setPalette(true)} aria-label="검색하거나 이동">
          <Search size={16} /> <span className="search-label">검색하거나 이동</span>
          <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        {nav.map((g) => (
          <div className="nav-group" key={g.group}>
            <div className="nav-title">{g.group}</div>
            {g.items.map((item) => (
              <Fragment key={item.to}>
                {item.href ? <a href={item.href} target="_blank" rel="noopener noreferrer" className="nav-link">{item.icon}<span>{item.label}</span></a> : <NavLink to={item.to} end={item.end} className="nav-link">
                  {item.icon}
                  <span className="nav-label">{item.label}</span>
                  {item.to === '/tasks' && openToday && openToday.length > 0 && <span className="nav-badge">{openToday.length}</span>}
                  {item.to === '/chat' && (unread.data?.n ?? 0) > 0 && <span className="nav-badge">{unread.data!.n}</span>}
                </NavLink>}
                {item.to === '/projects' && <ProjectTree />}
              </Fragment>
            ))}
          </div>
        ))}
        <div className="sidebar-foot">
          <NavLink to="/settings" className="me-chip nav-link">
            {me.avatarData ? <img className="avatar avatar-image" src={me.avatarData} alt="" /> : <span className="avatar">{initials}</span>}
            <span className="grow me-text">
              <span className="strong ellipsis" style={{ display: 'block' }}>{me.name || '내 계정'}</span>
              <span className="tiny muted">설정·연결</span>
            </span>
            <Settings size={16} className="me-gear" />
          </NavLink>
        </div>
      </aside>

      <div className="mobile-top">
        <Glass className="chrome-glass" aria-hidden />
        <Link to="/" className="brand brand-link" style={{ padding: 0 }} aria-label="CheckIn 홈으로">
          <img className="brand-mark" src="/favicon.svg?v=19" alt="" />
          CheckIn
        </Link>
        <div className="row">
          <button className="icon-btn" onClick={() => setPalette(true)} aria-label="검색">
            <Search />
          </button>
          <button className="icon-btn" onClick={() => navigate('/settings')} aria-label="설정">
            <Settings />
          </button>
        </div>
      </div>

      <PullToRefresh />
      <AppStatus />
      <main ref={mainRef} className="main" id="main" data-dir={dir}>{children}</main>

      <nav className="gtabbar" aria-label="하단 메뉴">
        <TabBar
          aria-label="하단 메뉴"
          link={RouterLink}
          value={currentTab}
          onValueChange={(v) => { if (v === '__more') setMore(true); }}
          items={[
            ...tabs.map((t) => ({ value: t.to, label: t.label.split('·')[0], icon: t.icon, href: t.to })),
            { value: '__more', label: '전체', icon: <MenuIcon /> },
          ]}
        />
      </nav>

      {keysHelp && (
        <Dialog title="단축키" onClose={() => setKeysHelp(false)}>
          <dl className="keys-help">
            {[['N', '새 할 일'], ['/', '검색'], ['S', '자료 스캔'], ['1', '오늘'], ['2', '일정'], ['3', '할 일'], ['4', '자료함'], ['5', '공부 기록'], ['6', '플래너'], [isMac ? '⌘ K' : 'Ctrl K', '검색 열고 닫기'], ['?', '이 목록']].map(([k, v]) => (
              <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>
            ))}
          </dl>
        </Dialog>
      )}
      {more && (
        <Dialog
          title="전체 메뉴"
          onClose={() => setMore(false)}
          className="all-menu-dialog"
          overlayClassName="all-menu-overlay"
        >
          <div className="all-menu-content">
            {nav.map((g) => (
              <section key={g.group} className="all-menu-group" aria-label={g.group}>
                <h3 className="all-menu-heading">{g.group}</h3>
                <div className="all-menu-grid all-menu-list">
                  {g.items.map((item) => item.href ? (
                    <a key={item.to} href={item.href} target="_blank" rel="noopener noreferrer" className="all-menu-link" onClick={() => setMore(false)}>
                      {item.icon}
                      <span>{item.label}</span>
                      <span className="all-menu-arrow" aria-hidden>›</span>
                    </a>
                  ) : (
                    <NavLink key={item.to} to={item.to} end={item.end} className="all-menu-link" onClick={() => setMore(false)}>
                      {item.icon}
                      <span>{item.label}</span>
                      <span className="all-menu-arrow" aria-hidden>›</span>
                    </NavLink>
                  ))}
                </div>
              </section>
            ))}
            <NavLink to="/settings" className="all-menu-link all-menu-settings" onClick={() => setMore(false)}>
              <BookOpenCheck />
              <span>설정·계정 연결</span>
              <span className="all-menu-arrow" aria-hidden>›</span>
            </NavLink>
          </div>
        </Dialog>
      )}
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      <StudyTimerBar />
    </div>
  );
}

/** glisse renders tab links through this, so they navigate inside the app instead of reloading the page. */
const RouterLink = forwardRef<HTMLAnchorElement, { href: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>>(function RouterLink({ href, ...rest }, ref) {
  return <Link ref={ref} to={href} {...rest} />;
});
