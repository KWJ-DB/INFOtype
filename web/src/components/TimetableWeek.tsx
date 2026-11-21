import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { chipStyle, DayColumn, HourLabels, rangeFor, topRow } from './timeline';
import { blockTitle, type Day, type Settings } from '../lib/types';

export type SharedWeek = {
  name?: string;
  monday: string;
  today: string;
  periods: { period: number; start: string; end: string }[];
  days: { date: string; weekday: number; off: string | null; cells: ({ title: string; changed: boolean; cancelled: boolean } | null)[] }[];
  /** The whole week (classes, 학원, plans, tasks, events) as a timeline. */
  timeline?: Day[];
  settings?: { dayStart: string; subjects: string[] };
};

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** A shared week: the whole week as a timeline, or just the class timetable. */
export function TimetableWeek({ data, w, onWeek }: { data: SharedWeek; w: number; onWeek: (w: number) => void }) {
  const [mode, setMode] = useState<'week' | 'classes'>('week');
  const friday = data.days[data.days.length - 1]?.date ?? data.monday;
  const canWeek = Boolean(data.timeline?.length);
  return (
    <div className="ttw">
      {canWeek && (
        <div className="ttw-mode" role="tablist">
          <button role="tab" aria-selected={mode === 'week'} className={mode === 'week' ? 'is-on' : ''} onClick={() => setMode('week')}>주간 일정</button>
          <button role="tab" aria-selected={mode === 'classes'} className={mode === 'classes' ? 'is-on' : ''} onClick={() => setMode('classes')}>수업 시간표</button>
        </div>
      )}
      {canWeek && mode === 'week' ? <WeekTimeline data={data} w={w} onWeek={onWeek} /> : <ClassGrid data={data} w={w} onWeek={onWeek} friday={friday} />}
    </div>
  );
}

function WeekNav({ data, w, onWeek, last }: { data: SharedWeek; w: number; onWeek: (w: number) => void; last: string }) {
  return (
    <div className="ttw-nav">
      <button className="icon-btn sm" onClick={() => onWeek(w - 1)} aria-label="지난주"><ChevronLeft /></button>
      <b>{w === 0 ? '이번 주' : w === 1 ? '다음 주' : w === -1 ? '지난주' : `${md(data.monday)} 주`}<small>{md(data.monday)} – {md(last)}</small></b>
      <button className="icon-btn sm" onClick={() => onWeek(w + 1)} aria-label="다음 주"><ChevronRight /></button>
    </div>
  );
}

function WeekTimeline({ data, w, onWeek }: { data: SharedWeek; w: number; onWeek: (w: number) => void }) {
  const settings = { dayStart: '07:00', subjects: [], ...data.settings } as unknown as Settings;
  const all = data.timeline ?? [];
  const showWeekend = all.slice(5).some((d) => d.blocks.length || topRow(d.allDay).length);
  const visible = showWeekend ? all : all.slice(0, 5);
  const range = rangeFor(visible, settings);
  const scale = 1.05;
  const hasTop = visible.some((d) => topRow(d.allDay).length > 0);
  return (
    <>
      <WeekNav data={data} w={w} onWeek={onWeek} last={visible[visible.length - 1]?.date ?? data.monday} />
      <div className="panel panel-flush week-scroll ttw-week">
        <div className="week" style={{ '--days': visible.length } as React.CSSProperties}>
          <div className="week-head" />
          {visible.map((d) => (
            <div key={d.date} className={`week-head ${d.date === data.today ? 'is-today' : ''}`}><span>{WD[d.weekday]}</span><b>{Number(d.date.slice(8))}</b><small /></div>
          ))}
          {hasTop && <div className="week-allday" style={{ borderLeft: 0 }} />}
          {hasTop && visible.map((d) => (
            <div key={d.date} className="week-allday">{topRow(d.allDay).map((b) => <span key={b.id} className="chip-event" style={chipStyle(b, settings)}>{blockTitle(b)}</span>)}</div>
          ))}
          <HourLabels range={range} scale={scale} />
          {visible.map((d) => (
            <div key={d.date} className={`week-col ${d.date === data.today ? 'is-today' : ''}`} style={{ height: (range.end - range.start) * scale }}>
              <DayColumn day={d} settings={settings} range={range} scale={scale} compact showNow={d.date === data.today} />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function ClassGrid({ data, w, onWeek, friday }: { data: SharedWeek; w: number; onWeek: (w: number) => void; friday: string }) {
  return (
    <>
      <WeekNav data={data} w={w} onWeek={onWeek} last={friday} />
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
    </>
  );
}
