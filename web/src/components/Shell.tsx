import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpenCheck, CalendarRange, CheckSquare, ClipboardList, FolderKanban, Folder, Home, Lightbulb, Mail, Menu as MenuIcon,
  PlayCircle, School, Search, Settings, Table2, Timer,
} from 'lucide-react';
import { MiniTimer } from './timer';
import { api, get } from '../lib/api';
import { useSession } from '../lib/session';
import type { Project, Task } from '../lib/types';
import { todayKST } from '../lib/format';
import { Dialog, useToast } from './ui';
import { CommandPalette } from './CommandPalette';

type NavItem = { to: string; label: string; icon: ReactNode; end?: boolean };

export function useNav(): { group: string; items: NavItem[] }[] {
  return [
    {
      group: '하루',
      items: [
        { to: '/', label: '오늘', icon: <Home />, end: true },
        { to: '/schedule', label: '일정·시간표', icon: <CalendarRange /> },
        { to: '/tasks', label: '할 일', icon: <CheckSquare /> },
      ],
    },
    {
      group: '공부',
      items: [
        { to: '/study', label: '공부 타이머', icon: <Timer /> },
        { to: '/lectures', label: '강의 다시보기', icon: <PlayCircle /> },
      ],
    },
    {
      group: '학교',
      items: [
        { to: '/assessments', label: '수행평가·시험', icon: <ClipboardList /> },
        { to: '/grades', label: '내 성적', icon: <Table2 /> },
        { to: '/school', label: '학교 정보', icon: <School /> },
      ],
    },
    {
      group: '작업',
      items: [
        { to: '/projects', label: '프로젝트', icon: <FolderKanban /> },
        { to: '/memos', label: '아이디어 메모', icon: <Lightbulb /> },
        { to: '/files', label: '파일', icon: <Folder /> },
        { to: '/mail', label: '메일', icon: <Mail /> },
      ],
    },
  ];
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
          <span aria-hidden>{p.icon || '📄'}</span>
          <span className="ellipsis">{p.title}</span>
        </NavLink>
      ))}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { me } = useSession();
  const nav = useNav();
  const [palette, setPalette] = useState(false);
  const [more, setMore] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const today = todayKST();
  const { data: openToday } = useQuery({
    queryKey: ['tasks', 'badge', today],
    queryFn: () => get<Task[]>(`/api/tasks?from=${today}&to=${today}&open=1`),
    staleTime: 30_000,
  });

  const qc = useQueryClient();
  const toast = useToast();
  // The calendar stand-in: exams and performance assessments in the linked Apple calendar (and in the
  // site's own schedule) are copied into the 수행평가·시험 tab in the background, once per visit.
  // It never opens the keychain prompt; the sign-in check a moment ago is enough, and if not, it waits for the next visit.
  useEffect(() => {
    let key = '';
    try {
      key = `infotype.calendarSweep.${today}`;
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch {
      /* storage blocked: still run once for this page load */
    }
    const apple = Boolean(me.integrations.apple_calendar?.connected || me.integrations.apple_caldav?.connected);
    // Apple Calendar is retired: its events move into the site's own schedule once, then the link is removed.
    const moveApple = apple
      ? api<{ created: number; disconnected: boolean }>('/api/import/from-apple', { method: 'POST', body: { apply: true, disconnect: true }, stepUp: false })
          .then((r) => {
            if (r.created || r.disconnected) {
              void qc.invalidateQueries();
              toast(`Apple 캘린더 일정 ${r.created}개를 사이트 일정으로 옮겼어요.${r.disconnected ? ' 이제 Apple 캘린더는 쓰지 않아요.' : ''}`);
            }
          })
          .catch(() => undefined)
      : Promise.resolve();
    void moveApple.then(() => api<{ created: number; tidied?: number }>('/api/import/from-calendar', { method: 'POST', body: { apply: true }, stepUp: false }))
      .then((r) => {
        if (r.tidied) void qc.invalidateQueries({ queryKey: ['assessments'] });
        if (!r.created) return;
        void qc.invalidateQueries({ queryKey: ['assessments'] });
        void qc.invalidateQueries({ queryKey: ['dashboard'] });
        toast(`캘린더의 수행·시험 ${r.created}개를 수행평가 탭에 넣었어요.`);
      })
      .catch(() => {
        try { if (key) sessionStorage.removeItem(key); } catch { /* ignore */ }
      });
  }, [qc, toast, today, me.integrations.apple_calendar?.connected, me.integrations.apple_caldav?.connected]);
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
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    setMore(false);
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  const initials = (me.name || 'IT').slice(0, me.name && /[가-힣]/.test(me.name) ? 1 : 2);
  const tabs = useMemo(() => [nav[0].items[0], nav[0].items[1], nav[0].items[2], nav[1].items[0]], [nav]);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="주 메뉴">
        <div className="brand">
          <img className="brand-mark" src="/favicon.svg" alt="" />
          INFOtype
        </div>
        <button className="search-trigger" onClick={() => setPalette(true)}>
          <Search size={16} /> 검색하거나 이동
          <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        {nav.map((g) => (
          <div className="nav-group" key={g.group}>
            <div className="nav-title">{g.group}</div>
            {g.items.map((item) => (
              <Fragment key={item.to}>
                <NavLink to={item.to} end={item.end} className="nav-link">
                  {item.icon}
                  {item.label}
                  {item.to === '/tasks' && openToday && openToday.length > 0 && <span className="nav-badge">{openToday.length}</span>}
                </NavLink>
                {item.to === '/projects' && <ProjectTree />}
              </Fragment>
            ))}
          </div>
        ))}
        <div className="sidebar-foot">
          <NavLink to="/settings" className="me-chip nav-link">
            <span className="avatar">{initials}</span>
            <span className="grow">
              <span className="strong ellipsis" style={{ display: 'block' }}>{me.name || '내 계정'}</span>
              <span className="tiny muted">설정·연결</span>
            </span>
            <Settings size={16} />
          </NavLink>
        </div>
      </aside>

      <div className="mobile-top">
        <div className="brand" style={{ padding: 0 }}>
          <img className="brand-mark" src="/favicon.svg" alt="" />
          INFOtype
        </div>
        <div className="row">
          <button className="icon-btn" onClick={() => setPalette(true)} aria-label="검색">
            <Search />
          </button>
          <button className="icon-btn" onClick={() => navigate('/settings')} aria-label="설정">
            <Settings />
          </button>
        </div>
      </div>

      <main className="main" id="main">{children}</main>

      <nav className="tabbar" aria-label="하단 메뉴">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end} className="tab">
            {t.icon}
            <span>{t.label.split('·')[0]}</span>
          </NavLink>
        ))}
        <button className="tab" onClick={() => setMore(true)} aria-haspopup="dialog">
          <MenuIcon />
          <span>전체</span>
        </button>
      </nav>

      {more && (
        <Dialog title="전체 메뉴" onClose={() => setMore(false)}>
          <div className="stack">
            {nav.map((g) => (
              <div key={g.group} className="stack-sm">
                <div className="tiny muted">{g.group}</div>
                <div className="grid-2" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  {g.items.map((item) => (
                    <NavLink key={item.to} to={item.to} end={item.end} className="nav-link" style={{ border: '1px solid var(--line)' }}>
                      {item.icon}
                      {item.label}
                    </NavLink>
                  ))}
                </div>
              </div>
            ))}
            <NavLink to="/settings" className="nav-link" style={{ border: '1px solid var(--line)' }}>
              <BookOpenCheck /> 설정·계정 연결
            </NavLink>
          </div>
        </Dialog>
      )}
      <MiniTimer />
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </div>
  );
}
