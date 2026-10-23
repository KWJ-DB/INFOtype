import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { CheckSquare, ClipboardList, File, FolderKanban, Lightbulb, Table2, CornerDownLeft, ArrowRight } from 'lucide-react';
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
const TYPE_LABEL: Record<SearchResult['type'], string> = { task: '할 일', project: '프로젝트', assessment: '평가', memo: '메모', file: '파일', gradebook: '성적표' };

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
  const navigate = useNavigate();
  const nav = useNav();

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api<SearchResult[]>(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctrl.signal })
        .then((next) => { if (!ctrl.signal.aborted) setResults(next); })
        .catch((error: unknown) => {
          if (!ctrl.signal.aborted && (error as { name?: string })?.name !== 'AbortError') setResults([]);
        });
    }, 160);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const items = useMemo(() => {
    const term = q.trim().toLowerCase();
    const pages = nav
      .flatMap((g) => g.items)
      .concat([{ to: '/settings', label: '설정', icon: <ArrowRight /> }])
      .filter((p) => !term || p.label.toLowerCase().includes(term))
      .map((p) => ({ key: `page:${p.to}`, icon: <ArrowRight />, title: p.label, sub: '이동', href: p.to }));
    const quick = !term
      ? [
          { key: 'new:task', icon: <CheckSquare />, title: '새 할 일 추가', sub: '바로가기', href: '/tasks?new=1' },
          { key: 'new:memo', icon: <Lightbulb />, title: '새 메모 쓰기', sub: '바로가기', href: '/memos?new=1' },
        ]
      : [];
    const found = results.map((r) => ({ key: `${r.type}:${r.id}`, icon: ICONS[r.type], title: r.title, sub: [TYPE_LABEL[r.type], r.sub].filter(Boolean).join(' · '), href: hrefFor(r) }));
    return [...quick, ...found, ...pages].slice(0, 30);
  }, [q, results, nav]);

  useEffect(() => setActive(0), [q, results.length]);

  const go = (href: string) => {
    onClose();
    navigate(href);
  };

  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="검색">
        <input
          autoFocus
          value={q}
          placeholder="할 일, 프로젝트, 메모, 파일 검색…"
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
        <div className="palette-list" id="palette-list" role="listbox">
          {items.length === 0 && <div className="empty small">검색 결과가 없어요.</div>}
          {items.map((item, i) => (
            <button key={item.key} className="palette-item" role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => go(item.href)}>
              {item.icon}
              <span className="grow ellipsis">{item.title}</span>
              <span className="tiny muted ellipsis" style={{ maxWidth: '45%' }}>{item.sub}</span>
              {i === active && <CornerDownLeft size={14} />}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
