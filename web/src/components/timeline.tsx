import { useEffect, useState, type CSSProperties } from 'react';
import { durationLabel, fromMinutes, nowMinutesKST, todayKST } from '../lib/format';
import { blockTitle, type Block, type Day, type Settings } from '../lib/types';
import { subjectColor, tint } from '../lib/colors';

/** Muted property colours in a Notion-like palette; imported calendar colours remain source-owned. */
export const CATEGORY_COLORS: Record<string, string> = {
  학교: '#86acd7',
  학사일정: '#a99be8',
  국가시험: '#e5a04d',
  지필고사: '#e5a04d',
  수행평가: '#c5a0dc',
  학원: '#d7b77c',
  집: '#8bbca3',
  개인: '#aaa5bc',
  대회: '#d9a099',
  수업: '#86acd7',
};
export const MAIN_CATEGORIES = ['학교', '학사일정', '국가시험', '지필고사', '수행평가', '학원', '집', '대회'] as const;

/** Colour for a block: lessons and subject tasks by subject, external events by their calendar colour. */
export function blockColor(b: Block, settings: Settings) {
  if (b.kind === 'external') return b.color || CATEGORY_COLORS[b.category ?? ''] || '#8e8e93';
  if (b.kind === 'assessment') return CATEGORY_COLORS['학교'];
  if (b.kind === 'academic') return (b as { holiday?: boolean }).holiday ? '#e5484d' : CATEGORY_COLORS['학교'];
  if (b.kind === 'lunch') return '#8e8e93';
  if (b.kind === 'meal') return '#8fc5bf';
  if (b.kind === 'trip') return '#8b939e';
  if (b.kind === 'session') return '#b6a4d8';
  if (b.kind === 'lesson') return subjectColor(settings.subjects, b.title);
  if (b.kind === 'task') {
    const s = settings.subjects.find((x) => b.title.includes(x) || (b.category ?? '').includes(x));
    return s ? subjectColor(settings.subjects, s) : '';
  }
  if (b.color) return b.color;
  return CATEGORY_COLORS[b.category ?? ''] ?? '#6a707a';
}

export function blockLabel(b: Block) {
  if (b.kind === 'lesson') return [b.note ?? '', b.period ? `${b.period}교시` : '', b.changed ? (b.was ? `${b.was}에서 변경` : '시간표 변경') : '', b.room].filter(Boolean).join(' · ');
  if (b.kind === 'lunch' || b.kind === 'meal') return '';
  if (b.kind === 'trip') return '이동';
  if (b.kind === 'session') return '수행평가';
  if (b.kind === 'external') return [b.category, b.source].filter(Boolean).join(' · ');
  if (b.kind === 'assessment') return '수행평가·시험';
  if (b.kind === 'task') return '할 일';
  return [b.category, b.location].filter(Boolean).join(' · ');
}

/** The all-day row shows the school's academic calendar (학사일정) and all-day tasks. */
export const topRow = (blocks: Block[]) => blocks.filter((b) => b.kind === 'academic' || (b.kind === 'task' && b.allDayTask));

/** Style for an all-day chip: a bar and a light wash in the block's colour. */
export function chipStyle(b: Block, settings: Settings): CSSProperties | undefined {
  if (b.kind === 'task') return { boxShadow: 'inset 3px 0 0 var(--ink)', background: 'var(--surface)', border: '1px dashed var(--line-strong)', color: 'var(--ink)' };
  const c = blockColor(b, settings);
  return c ? { boxShadow: `inset 3px 0 0 ${c}`, background: `color-mix(in srgb, ${c} 12%, var(--surface))`, color: 'var(--ink)' } : undefined;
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
    // Free time can run past midnight when the day ends late (e.g. until 02:00).
    for (const [, e] of d.free ?? []) end = Math.max(end, e);
  }
  if (now != null) {
    start = Math.min(start, now - 30);
    end = Math.max(end, now + 60);
  }
  start = Math.max(0, Math.floor(start / 60) * 60);
  end = Math.min(30 * 60, Math.ceil(end / 60) * 60);
  return { start, end };
}

type ColumnProps = {
  day: Day;
  settings: Settings;
  range: { start: number; end: number };
  scale: number;
  onBlock?: (b: Block) => void;
  onFree?: (date: string, start: number, end: number) => void;
  /** Ticks a task done (or undone) right on the calendar. */
  onToggleTask?: (b: Block) => void;
  showNow?: boolean;
  compact?: boolean;
};

/** One day's blocks positioned on a minute scale. Used by the Today timeline and the week grid. */
export function DayColumn({ day, settings, range, scale, onBlock, onFree, onToggleTask, showNow, compact }: ColumnProps) {
  const now = useNowMinutes();
  const top = (m: number) => (m - range.start) * scale;
  const visible = day.blocks.filter((b) => b.start != null && b.end != null && b.end > range.start && b.start < range.end);
  const renderBlock = (b: Block) => {
        const h = Math.max(20, ((b.end as number) - (b.start as number)) * scale - 3);
        const color = blockColor(b, settings);
        const cls = [
          'tl-block',
          b.kind === 'task' ? 'is-task' : '',
          b.kind === 'lesson' ? 'is-lesson' : '',
          b.completed ? 'is-done' : '',
          b.cancelled ? 'is-cancelled' : '',
          b.kind === 'external' ? 'is-external' : '',
          b.kind === 'lunch' ? 'is-lunch' : '',
          b.changed ? 'is-changed' : '',
          b.note && !b.sessionDone ? 'has-session' : '',
        ].join(' ');
        // Tasks stay plain (white, dashed) so they never look like a plan; plans are tinted by their colour.
        const style: CSSProperties & Record<string, string | number> = { top: top(b.start as number) + 1, height: h, ...(color && b.kind !== 'external' && b.kind !== 'task' ? tint(color) : {}) };
        if (b.kind === 'external') style['--ec'] = color;
        if (b.kind === 'task' && color) style.borderLeftColor = color;
        return (
          <button key={`${b.kind}-${b.id}-${b.start}`} className={cls} disabled={b.kind === 'lunch'} style={style} onClick={() => onBlock?.(b)} title={`${fromMinutes(b.start as number)}–${fromMinutes(b.end as number)} ${b.title}`}>
            {b.cancelled ? <span className="sr-only">{b.title} 휴강</span> : (
              <strong className="ellipsis">{b.kind === 'task' && (
                  <span
                    className="task-mark"
                    role="checkbox"
                    aria-checked={Boolean(b.completed)}
                    aria-label={`${b.title} ${b.completed ? '완료 취소' : '완료'}`}
                    tabIndex={onToggleTask ? 0 : -1}
                    onClick={(e) => { if (!onToggleTask) return; e.stopPropagation(); onToggleTask(b); }}
                    onKeyDown={(e) => { if (onToggleTask && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); e.stopPropagation(); onToggleTask(b); } }}
                  >{b.completed ? '✓' : ''}</span>
                )}{blockTitle(b)}{b.note && compact ? ' · 수행' : ''}
                {/* Short blocks: the time range sits on the title line so every plan shows when it runs. */}
                {h < 34 && <span className="tl-time">{fromMinutes(b.start as number)}–{fromMinutes(b.end as number)}</span>}
              </strong>
            )}
            {h >= 34 && !b.cancelled && (
              <small className="ellipsis">
                {`${fromMinutes(b.start as number)}–${fromMinutes(b.end as number)}`}
                {!compact && blockLabel(b) ? ` · ${blockLabel(b)}` : ''}
              </small>
            )}
          </button>
        );
      };
  return (
    <>
      {Array.from({ length: (range.end - range.start) / 60 + 1 }, (_, i) => (
        <div key={i} className="hour-line" style={{ top: i * 60 * scale }} />
      ))}
      {visible.filter((b) => b.cancelled).map(renderBlock)}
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
      {visible.filter((b) => !b.cancelled).map(renderBlock)}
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
