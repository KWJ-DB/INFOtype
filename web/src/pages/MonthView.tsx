import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { get } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, diffDays, mondayOf, todayKST, WEEKDAYS } from '../lib/format';
import { blockTitle, type Block, type Day } from '../lib/types';
import { blockColor, CATEGORY_COLORS, MAIN_CATEGORIES } from '../components/timeline';
import { Skeleton } from '../components/ui';

const MAX = 3;

/** The month at a glance: one cell per day with its plans, tasks and school events. Lessons stay out (they repeat every week). */
export function MonthView() {
  const { settings } = useSession();
  const navigate = useNavigate();
  const today = todayKST();
  const [month, setMonth] = useState(today.slice(0, 7));
  const first = `${month}-01`;
  const gridStart = mondayOf(first);
  const next = (() => { const d = new Date(`${first}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); })();
  const last = addDays(next, -1);
  const weeks = Math.ceil((diffDays(gridStart, last) + 1) / 7);
  const span = weeks * 7;
  const shift = (n: number) => {
    const d = new Date(`${first}T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    setMonth(d.toISOString().slice(0, 7));
  };

  const q = useQuery({ queryKey: ['week', gridStart, span, true], queryFn: () => get<{ days: Day[] }>(`/api/schedule/week?from=${gridStart}&days=${span}&external=1`) });
  const days = q.data?.days ?? [];
  const items = (d: Day): Block[] => [...d.allDay, ...d.blocks].filter((b) => b.kind !== 'lesson' && b.kind !== 'lunch' && b.kind !== 'meal' && b.kind !== 'trip' && b.kind !== 'session');
  const [y, m] = month.split('-').map(Number);

  return (
    <div className="stack">
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <div className="row">
          <button className="icon-btn" onClick={() => shift(-1)} aria-label="이전 달"><ChevronLeft /></button>
          <h2 className="num" style={{ minWidth: 120, textAlign: 'center' }}>{y}년 {m}월</h2>
          <button className="icon-btn" onClick={() => shift(1)} aria-label="다음 달"><ChevronRight /></button>
          {month !== today.slice(0, 7) && <button className="btn btn-sm btn-ghost" onClick={() => setMonth(today.slice(0, 7))}>이번 달</button>}
        </div>
        <div className="legend">
          {MAIN_CATEGORIES.map((c) => <span key={c}><i className="dot" style={{ background: CATEGORY_COLORS[c] }} />{c}</span>)}
          <span><i className="dot" style={{ background: 'var(--ink)' }} />할 일</span>
        </div>
      </div>
      <div className="panel panel-flush">
        {q.isLoading ? <div className="panel-pad"><Skeleton h={480} /></div> : (
          <div className="month">
            {[1, 2, 3, 4, 5, 6, 0].map((w) => <div key={w} className="month-head">{WEEKDAYS[w]}</div>)}
            {days.map((d) => {
              const list = items(d);
              const out = d.date.slice(0, 7) !== month;
              return (
                <button key={d.date} className={`month-cell ${out ? 'is-out' : ''} ${d.date === today ? 'is-today' : ''}`} onClick={() => navigate('/schedule', { state: { week: d.date } })} title={`${d.date} 주간 보기`}>
                  <b className="num">{Number(d.date.slice(8))}</b>
                  {list.slice(0, MAX).map((b, i) => {
                    const c = b.kind === 'task' ? 'var(--ink)' : blockColor(b, settings) || CATEGORY_COLORS['집'];
                    return (
                      <span key={`${b.kind}-${b.id ?? i}-${i}`} className={`month-chip ${b.kind === 'task' ? 'is-task' : ''} ${b.completed ? 'is-done' : ''}`} style={{ ['--c' as string]: c }}>
                        <span className="ellipsis">{blockTitle(b)}</span>
                      </span>
                    );
                  })}
                  {list.length > MAX && <small className="muted">+{list.length - MAX}개</small>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
