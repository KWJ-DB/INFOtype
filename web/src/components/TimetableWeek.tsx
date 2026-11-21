import { ChevronLeft, ChevronRight } from 'lucide-react';

export type SharedWeek = {
  name?: string;
  monday: string;
  today: string;
  periods: { period: number; start: string; end: string }[];
  days: { date: string; weekday: number; off: string | null; cells: ({ title: string; changed: boolean; cancelled: boolean } | null)[] }[];
};

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** One week of a class timetable (mine or a friend's), with week arrows. */
export function TimetableWeek({ data, w, onWeek }: { data: SharedWeek; w: number; onWeek: (w: number) => void }) {
  const friday = data.days[data.days.length - 1]?.date ?? data.monday;
  return (
    <div className="ttw">
      <div className="ttw-nav">
        <button className="icon-btn sm" onClick={() => onWeek(w - 1)} aria-label="지난주"><ChevronLeft /></button>
        <b>{w === 0 ? '이번 주' : w === 1 ? '다음 주' : w === -1 ? '지난주' : `${md(data.monday)} 주`}<small>{md(data.monday)} – {md(friday)}</small></b>
        <button className="icon-btn sm" onClick={() => onWeek(w + 1)} aria-label="다음 주"><ChevronRight /></button>
      </div>
      {data.periods.length ? (
        <div className="ttw-grid" style={{ gridTemplateColumns: `2.2em repeat(${data.days.length}, 1fr)` }}>
          <span />
          {data.days.map((d) => <span key={d.date} className={`ttw-day${d.date === data.today ? ' is-today' : ''}`}>{WD[d.weekday]}<small>{md(d.date)}</small></span>)}
          {data.periods.map((p, i) => (
            <div key={p.period} className="ttw-row">
              <span className="ttw-p">{p.period}</span>
              {data.days.map((d) => {
                if (d.off) return i === 0 ? <span key={d.date} className="ttw-off" style={{ gridRow: `span ${data.periods.length}` }}>{d.off}</span> : null;
                const c = d.cells[i];
                return <span key={d.date} className={`ttw-cell${c?.changed ? ' is-changed' : ''}${c?.cancelled ? ' is-cancelled' : ''}${d.date === data.today ? ' is-today' : ''}`}>{c?.title ?? ''}</span>;
              })}
            </div>
          ))}
        </div>
      ) : <p className="muted ttw-empty">이 주에는 수업이 없어요</p>}
    </div>
  );
}
