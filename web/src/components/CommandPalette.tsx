import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { isTouch } from '../lib/device';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { CheckSquare, ClipboardList, File, FolderKanban, Lightbulb, Table2, CornerDownLeft, ArrowRight, Search, X } from 'lucide-react';
import { api } from '../lib/api';
import type { SearchResult } from '../lib/types';
import { useNav } from './Shell';

const ICONS: Record<SearchResult['type'], ReactNode> = {
  task: <CheckSquare />,
  project: <FolderKanban />,
  assessment: <ClipboardList />,
  memo: <Lightbulb />,
  file: <File />,
  gradebook: <Table2 />,
};
const TYPE_LABEL: Record<SearchResult['type'], string> = { task: '할 일', project: '프로젝트', assessment: '평가·시험', memo: '메모', file: '파일', gradebook: '성적표' };
type Filter = 'all' | SearchResult['type'];
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'task', label: '할 일' },
  { value: 'assessment', label: '평가·시험' },
  { value: 'project', label: '프로젝트' },
  { value: 'memo', label: '메모' },
  { value: 'file', label: '파일' },
  { value: 'gradebook', label: '성적표' },
];

function hrefFor(r: SearchResult) {
  switch (r.type) {
    case 'task': return `/tasks?focus=${r.id}`;
    case 'project': return `/projects/${r.id}`;
    case 'assessment': return `/assessments/${r.id}`;
    case 'memo': return `/memos?open=${r.id}`;
    case 'file': return `/files?open=${r.id}`;
    case 'gradebook': return `/grades/${r.id}`;
  }
}

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [active, setActive] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const navigate = useNavigate();
  const nav = useNav();

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setResults([]);
      setSearching(false);
      setSearchError(false);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      setSearching(true);
      setSearchError(false);
      api<SearchResult[]>(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctrl.signal })
        .then((next) => { if (!ctrl.signal.aborted) setResults(next); })
        .catch((error: unknown) => {
          if (!ctrl.signal.aborted && (error as { name?: string })?.name !== 'AbortError') {
            setResults([]);
            setSearchError(true);
          }
        })
        .finally(() => { if (!ctrl.signal.aborted) setSearching(false); });
    }, 180);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const items = useMemo(() => {
    const term = q.trim().toLowerCase();
    const pages = filter === 'all' ? nav
      .flatMap((g) => g.items)
      .concat([{ to: '/settings', label: '설정', icon: <ArrowRight /> }])
      .filter((p) => !term || p.label.toLowerCase().includes(term))
      .map((p) => ({ key: `page:${p.to}`, icon: p.icon, title: p.label, sub: '', href: p.to })) : [];
    const quick = !term && filter === 'all'
      ? [
          { key: 'new:task', icon: <CheckSquare />, title: '새 할 일 추가', sub: '', href: '/tasks?new=1' },
          { key: 'new:memo', icon: <Lightbulb />, title: '새 메모 쓰기', sub: '', href: '/memos?new=1' },
        ]
      : [];
    const found = results
      .filter((r) => filter === 'all' || r.type === filter)
      .map((r) => ({ key: `${r.type}:${r.id}`, icon: ICONS[r.type], title: r.title, sub: [TYPE_LABEL[r.type], r.sub].filter(Boolean).join(' · '), href: hrefFor(r) }));
    return [...quick, ...found, ...pages].slice(0, 50);
  }, [q, results, nav, filter]);

  useEffect(() => setActive(0), [q, results.length, filter]);

  const go = (href: string) => {
    onClose();
    navigate(href);
  };

  const term = q.trim();
  const countByType = useMemo(() => results.reduce<Record<string, number>>((acc, r) => {
    acc[r.type] = (acc[r.type] || 0) + 1;
    return acc;
  }, {}), [results]);

  return createPortal(
    <div className="overlay search-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette search-palette" role="dialog" aria-modal="true" aria-label="통합 검색">
        <div className="search-box">
          <Search aria-hidden="true" />
          <input
            autoFocus={!isTouch}
            value={q}
            placeholder="검색"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(items.length - 1, a + 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              }
              if (e.key === 'Enter' && items[active]) go(items[active].href);
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
          />
          <button className="icon-btn" onClick={() => (q ? setQ('') : onClose())} aria-label={q ? '검색어 지우기' : '검색 닫기'}><X /></button>
        </div>
        <div className="palette-filters" aria-label="검색 종류">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" className={filter === f.value ? 'is-active' : ''} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
              {f.label}{f.value !== 'all' && term && countByType[f.value] ? <span>{countByType[f.value]}</span> : null}
            </button>
          ))}
        </div>
        <div className="palette-list" id="palette-list" role="listbox">
          {searching && items.length === 0 && <div className="empty small"><strong>검색 중</strong></div>}
          {items.length === 0 && !searching && !searchError && <div className="empty small"><strong>결과가 없어요</strong></div>}
          {searchError && <div className="empty small"><strong>검색하지 못했어요</strong></div>}
          {items.map((item, i) => (
            <button key={item.key} className="palette-item" role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => go(item.href)}>
              <span className="palette-item-icon">{item.icon}</span>
              <span className="palette-item-text"><strong>{item.title}</strong>{item.sub && <small>{item.sub}</small>}</span>
              {i === active && <CornerDownLeft size={16} className="palette-item-enter" />}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
