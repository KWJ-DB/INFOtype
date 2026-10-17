import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  BookOpenCheck, CalendarRange, CheckSquare, ClipboardList, FolderKanban, Folder, Home, Lightbulb, Mail, Menu as MenuIcon,
  School, Search, Settings, Table2, Timer, BookX,
} from 'lucide-react';
import { MiniTimer } from './timer';
import { get } from '../lib/api';
import { useSession } from '../lib/session';
import type { Task } from '../lib/types';
import { todayKST } from '../lib/format';
import { Dialog } from './ui';
import { CommandPalette } from './CommandPalette';

type NavItem = { to: string; label: string; icon: ReactNode; end?: boolean };

export function useNav(): { group: string; items: NavItem[] }[] {
  const { settings } = useSession();
  const teacher = settings.role !== 'student';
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
        { to: '/review', label: '오답·암기', icon: <BookX /> },
      ],
    },
    {
      group: '학교',
      items: [
        { to: '/assessments', label: teacher ? '평가 운영' : '수행평가·시험', icon: <ClipboardList /> },
        { to: '/grades', label: teacher ? '성적 관리' : '내 성적', icon: <Table2 /> },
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
  const { data: reviewSummary } = useQuery({ queryKey: ['reviews', 'summary'], queryFn: () => get<{ wrong: { due: number }; card: { due: number } }>('/api/reviews/summary'), staleTime: 60_000 });
  const reviewDue = (reviewSummary?.wrong.due ?? 0) + (reviewSummary?.card.due ?? 0);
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
              <NavLink key={item.to} to={item.to} end={item.end} className="nav-link">
                {item.icon}
                {item.label}
                {item.to === '/tasks' && openToday && openToday.length > 0 && <span className="nav-badge">{openToday.length}</span>}
                {item.to === '/review' && reviewDue > 0 && <span className="nav-badge">{reviewDue}</span>}
              </NavLink>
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
