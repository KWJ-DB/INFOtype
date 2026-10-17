import { useEffect, useState, type CSSProperties } from 'react';
import { durationLabel, fromMinutes, nowMinutesKST, todayKST } from '../lib/format';
import type { Block, Day, Settings } from '../lib/types';
import { gradeClass, subjectClass } from './ui';

export function blockClass(b: Block, settings: Settings) {
  if (b.kind === 'lesson') return settings.timetableColorBy === 'subject' ? subjectClass(b.title) : gradeClass(b.grade_level);
  return 'g0';
}

export function blockLabel(b: Block) {
  if (b.kind === 'lesson') {
    const who = [b.grade_level ? `${b.grade_level}학년` : '', b.class_name].filter(Boolean).join(' ');
    return [who, b.period ? `${b.period}교시` : '', b.room].filter(Boolean).join(' · ');
  }
  if (b.kind === 'external') return b.source ?? '';
  if (b.kind === 'task') return '할 일';
  return [b.category, b.location].filter(Boolean).join(' · ');
}

/** Live minute counter in Korea time. */
export function useNowMinutes() {
  const [now, setNow] = useState(nowMinutesKST());
  useEffect(() => {
    const t = setInterval(() => setNow(nowMinutesKST()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function rangeFor(days: Day[], settings: Settings, now?: number) {
  let start = Number(settings.dayStart.slice(0, 2)) * 60 + 60;
  let end = 17 * 60;
  for (const d of days) {
    for (const b of d.blocks) {
      if (b.start == null || b.end == null) continue;
      start = Math.min(start, b.start);
      end = Math.max(end, b.end);
    }
  }
  if (now != null) {
    start = Math.min(start, now - 30);
    end = Math.max(end, now + 60);
  }
  start = Math.max(0, Math.floor(start / 60) * 60);
  end = Math.min(24 * 60, Math.ceil(end / 60) * 60);
  return { start, end };
}

type ColumnProps = {
  day: Day;
  settings: Settings;
  range: { start: number; end: number };
  scale: number;
  onBlock?: (b: Block) => void;
  onFree?: (date: string, start: number, end: number) => void;
  showNow?: boolean;
  compact?: boolean;
};

/** One day's blocks positioned on a minute scale. Used by the Today timeline and the week grid. */
export function DayColumn({ day, settings, range, scale, onBlock, onFree, showNow, compact }: ColumnProps) {
  const now = useNowMinutes();
  const top = (m: number) => (m - range.start) * scale;
  const visible = day.blocks.filter((b) => b.start != null && b.end != null && b.end > range.start && b.start < range.end);
  return (
    <>
      {Array.from({ length: (range.end - range.start) / 60 + 1 }, (_, i) => (
        <div key={i} className="hour-line" style={{ top: i * 60 * scale }} />
      ))}
      {day.free
        .map(([s, e]) => [Math.max(s, range.start), Math.min(e, range.end)] as [number, number])
        .filter(([s, e]) => e - s >= 30)
        .map(([s, e]) => (
          <button
            key={`free-${s}`}
            className="tl-free"
            style={{ top: top(s) + 2, height: Math.max(18, (e - s) * scale - 4) }}
            onClick={() => onFree?.(day.date, s, e)}
            title={`${fromMinutes(s)}–${fromMinutes(e)} 빈 시간`}
          >
            {(e - s) * scale >= 22 && (compact ? durationLabel(e - s) : `빈 시간 ${durationLabel(e - s)} · 할 일 넣기`)}
          </button>
        ))}
      {visible.map((b) => {
        const h = Math.max(20, ((b.end as number) - (b.start as number)) * scale - 3);
        const cls = [
          'tl-block',
          blockClass(b, settings),
          b.kind === 'task' ? 'is-task' : '',
          b.completed ? 'is-done' : '',
          b.cancelled ? 'is-cancelled' : '',
          b.kind === 'external' ? 'is-external' : '',
        ].join(' ');
        const style: CSSProperties & Record<string, string | number> = { top: top(b.start as number) + 1, height: h };
        if (b.kind === 'external' && b.color) style['--ec'] = b.color;
        return (
          <button key={`${b.kind}-${b.id}-${b.start}`} className={cls} style={style} onClick={() => onBlock?.(b)} title={`${fromMinutes(b.start as number)}–${fromMinutes(b.end as number)} ${b.title}`}>
            <strong className="ellipsis">{b.title}</strong>
            {h >= 34 && (
              <small className="ellipsis">
                {compact ? fromMinutes(b.start as number) : `${fromMinutes(b.start as number)}–${fromMinutes(b.end as number)}`}
                {!compact && blockLabel(b) ? ` · ${blockLabel(b)}` : ''}
                {b.cancelled ? ' · 휴강' : ''}
              </small>
            )}
          </button>
        );
      })}
      {showNow && day.date === todayKST() && now >= range.start && now <= range.end && (
        <div className="now-line" style={{ top: top(now) }}>
          {!compact && <span>{fromMinutes(now)}</span>}
        </div>
      )}
    </>
  );
}

export function HourLabels({ range, scale }: { range: { start: number; end: number }; scale: number }) {
  return (
    <div className="timeline-hours" style={{ height: (range.end - range.start) * scale }}>
      {Array.from({ length: (range.end - range.start) / 60 + 1 }, (_, i) => (
        <span key={i} style={{ top: i * 60 * scale }}>
          {fromMinutes(range.start + i * 60)}
        </span>
      ))}
    </div>
  );
}
