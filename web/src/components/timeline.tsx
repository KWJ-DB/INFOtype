import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Check, X } from 'lucide-react';
import { durationLabel, fromMinutes, nowMinutesKST, todayKST } from '../lib/format';
import { put } from '../lib/api';
import { Dialog, Field, useAction } from './ui';
import { useInvalidateTime } from './tasks';
import { blockTitle, type Block, type Day, type Settings } from '../lib/types';
import { subjectColor, tint } from '../lib/colors';
import { TimeInput } from './DateTimeInput';

/** Muted property colours in a Notion-like palette; imported calendar colours remain source-owned. */
export const CATEGORY_COLORS: Record<string, string> = {
  학교: '#cfe2f8',
  학사일정: '#e2dcf6',
  국가시험: '#f7cfd4',
  지필고사: '#fbdcb5',
  수행평가: '#c9ecef',
  학원: '#f6e39a',
  집: '#d6ecd8',
  개인: '#e8e5f2',
  대회: '#f3d6ea',
  수업: '#d8e7f7',
  '할 일': '#dfe3ea',
};
/** Same words the server uses to recognise a 학원 item from its name. */
const ACADEMY_WORDS = /학원|샘|쌤|선생님|과외|강의|인강|ET\b|틀잡|지대연|김채원|손샘|릴라|클리닉|특강/;
export const MAIN_CATEGORIES = ['학교', '학사일정', '국가시험', '지필고사', '수행평가', '학원', '집', '대회', '할 일'] as const;

/** 학원 keeps its yellow family; each academy gets its own shade of it. */
const ACADEMY_SHADES = ['#f6dc8a', '#f5c98e', '#e9dc92', '#f7d3ae', '#efe2a4', '#f3c09c'];
export function academyColor(title: string) {
  const name = title.split(/\s*[·|]\s*/)[0].replace(/\s*(숙제|보강|수업|클리닉|특강)$/u, '').trim();
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return ACADEMY_SHADES[h % ACADEMY_SHADES.length];
}
/** Colour for a block: lessons and subject tasks by subject, external events by their calendar colour. */
export function blockColor(b: Block, settings: Settings) {
  if (b.kind === 'external') return b.color || CATEGORY_COLORS[b.category ?? ''] || '#8e8e93';
  if (b.kind === 'assessment') return CATEGORY_COLORS['학교'];
  if (b.kind === 'academic') return (b as { holiday?: boolean }).holiday ? '#e5484d' : CATEGORY_COLORS[b.category ?? ''] ?? CATEGORY_COLORS['학사일정'];
  if (b.kind === 'lunch') return '#8e8e93';
  if (b.kind === 'meal') return '#8fc5bf';
  if (b.kind === 'trip') return '#8b939e';
  if (b.kind === 'session') return '#b6a4d8';
  if (b.kind === 'lesson') return subjectColor(settings.subjects, b.title);
  if (b.kind === 'task') {
    const s = settings.subjects.find((x) => b.title.includes(x) || (b.category ?? '').includes(x));
    return s ? subjectColor(settings.subjects, s) : CATEGORY_COLORS['할 일'];
  }
  if (b.color) return b.color;
  if (b.category === '학원' || (b.category !== '학교' && ACADEMY_WORDS.test(b.title))) return academyColor(b.title);
  // A 학원 class saved under a general category (수업, 보강 …) still gets the 학원 colour.
  if (b.category !== '학교' && b.category !== '학원' && ACADEMY_WORDS.test(b.title)) return CATEGORY_COLORS['학원'];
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
  /** Dragging a block (task, one-off plan, 점심·저녁·귀가) to a new time — or, in the week, to another day. */
  onMove?: (b: Block, start: number, date: string) => void;
};

/** Blocks that can be dragged: things the student placed or that the app placed for them, never classes. */
export const canDrag = (b: Block) =>
  !b.cancelled && !b.completed && (b.kind === 'task' || b.kind === 'change' || b.kind === 'meal' || b.kind === 'trip' || b.kind === 'lunch');

const SNAP = 10;

/**
 * Drag to move. Mouse: press and move. Touch: hold for a moment (so scrolling still works), then move.
 * The block follows the finger; on release the new start (snapped to 10 minutes) and the day under the finger are reported.
 */
function useDrag(scale: number, range: { start: number; end: number }, onMove?: ColumnProps['onMove']) {
  const justDragged = useRef(false);
  const begin = (e: ReactPointerEvent<HTMLButtonElement>, b: Block, date: string) => {
    if (!onMove || !canDrag(b) || e.button > 0) return;
    const el = e.currentTarget;
    const id = e.pointerId;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const touch = e.pointerType !== 'mouse';
    const length = (b.end as number) - (b.start as number);
    let active = false;
    let dy = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const week = el.closest('.week, .timeline') as HTMLElement | null;
    const stopScroll = (ev: TouchEvent) => ev.preventDefault();
    const startAt = () => {
      const m = Math.round(((b.start as number) + dy / scale) / SNAP) * SNAP;
      return Math.min(Math.max(m, range.start), range.end - Math.min(length, 30));
    };
    const activate = () => {
      active = true;
      try { el.setPointerCapture(id); } catch { /* released already */ }
      el.classList.add('is-dragging');
      week?.classList.add('is-dragging');
      el.dataset.dragTime = fromMinutes(b.start as number);
      document.addEventListener('touchmove', stopScroll, { passive: false });
      navigator.vibrate?.(8);
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      const dx = ev.clientX - x0;
      dy = ev.clientY - y0;
      if (!active) {
        if (touch) { if (Math.hypot(dx, dy) > 8) finish(false); return; }
        if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
        activate();
      }
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      el.dataset.dragTime = fromMinutes(startAt());
    };
    const finish = (commit: boolean, ev?: PointerEvent) => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      document.removeEventListener('touchmove', stopScroll);
      if (!active) return;
      el.style.transform = '';
      el.classList.remove('is-dragging');
      week?.classList.remove('is-dragging');
      delete el.dataset.dragTime;
      justDragged.current = true;
      setTimeout(() => { justDragged.current = false; }, 300);
      if (!commit || !ev) return;
      el.style.visibility = 'hidden';
      const col = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest('[data-date]') as HTMLElement | null;
      el.style.visibility = '';
      const start = startAt();
      const to = col?.dataset.date ?? date;
      if (start !== b.start || to !== date) onMove(b, start, to);
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === id) finish(true, ev); };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === id) finish(false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    if (touch) timer = setTimeout(activate, 350);
  };
  return { begin, justDragged };
}

/** One day's blocks positioned on a minute scale. Used by the Today timeline and the week grid. */
export function DayColumn({ day, settings, range, scale, onBlock, onFree, onToggleTask, showNow, compact, onMove }: ColumnProps) {
  const now = useNowMinutes();
  const drag = useDrag(scale, range, onMove);
  const top = (m: number) => (m - range.start) * scale;
  const visible = day.blocks.filter((b) => b.start != null && b.end != null && b.end > range.start && b.start < range.end);
  const renderBlock = (b: Block) => {
        const h = Math.max(20, ((b.end as number) - (b.start as number)) * scale - 3);
        const color = blockColor(b, settings);
        // a task whose time went by and is not done shows X
        const miss = b.kind === 'task' && !b.completed && (day.date < todayKST() || (day.date === todayKST() && (b.end as number) <= now));
        const cls = [
          'tl-block',
          b.kind === 'task' ? 'is-task' : '',
          b.kind === 'lesson' ? 'is-lesson' : '',
          b.completed ? 'is-done' : '',
          b.cancelled ? 'is-cancelled' : '',
          b.kind === 'external' ? 'is-external' : '',
          b.kind === 'lunch' ? 'is-lunch' : '',
          b.kind === 'missed' ? 'is-missed' : '',
          b.changed ? 'is-changed' : '',
          b.note && !b.sessionDone ? 'has-session' : '',
          onMove && canDrag(b) ? 'is-draggable' : '',
        ].join(' ');
        // Tasks stay plain (white, dashed) so they never look like a plan; plans are tinted by their colour.
        const style: CSSProperties & Record<string, string | number> = { top: top(b.start as number) + 1, height: h, ...(color && b.kind !== 'external' && b.kind !== 'task' ? tint(color) : {}) };
        if (b.kind === 'external') style['--ec'] = color;
        if (b.kind === 'task' && color) style.borderLeftColor = color;
        return (
          <button key={`${b.kind}-${b.id}-${b.start}`} className={cls} style={style} onPointerDown={(e) => drag.begin(e, b, day.date)} onClick={() => { if (!drag.justDragged.current && b.kind !== 'missed') onBlock?.(b); }} onContextMenu={(e) => { if (onMove && canDrag(b)) e.preventDefault(); }} title={`${fromMinutes(b.start as number)}–${fromMinutes(b.end as number)} ${b.title}`}>
            {b.cancelled ? <span className="sr-only">{b.title} 휴강</span> : (
              <strong className="ellipsis">{b.kind === 'task' && (
                  <span
                    className={`task-mark${miss ? ' is-miss' : ''}`}
                    role="checkbox"
                    aria-checked={Boolean(b.completed)}
                    aria-label={`${b.title} ${b.completed ? '완료 취소' : '완료'}`}
                    tabIndex={onToggleTask ? 0 : -1}
                    onClick={(e) => { if (!onToggleTask) return; e.stopPropagation(); onToggleTask(b); }}
                    onKeyDown={(e) => { if (onToggleTask && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); e.stopPropagation(); onToggleTask(b); } }}
                  >{b.completed ? <Check size={11} strokeWidth={3.5} /> : miss ? <X size={11} strokeWidth={3.5} /> : null}</span>
                )}{b.kind === 'missed' && <span className="tl-x" aria-label="안 함">X</span>}{blockTitle(b)}{b.note && compact && b.kind !== 'missed' ? ' · 수행' : ''}
                {/* Short blocks: the time range sits on the title line so every plan shows when it runs. */}
                {h < 34 && <span className="tl-time">{fromMinutes(b.start as number)}–{fromMinutes(b.end as number)}</span>}
              </strong>
            )}
            {h >= 34 && !b.cancelled && (
              <small className="ellipsis">
                {`${fromMinutes(b.start as number)}–${fromMinutes(b.end as number)}`}
                {b.kind === 'missed' ? (b.note ? ` · ${b.note}` : ' · 안 함, 다음 날로') : !compact && blockLabel(b) ? ` · ${blockLabel(b)}` : ''}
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
            {(e - s) * scale >= 22 && (compact ? durationLabel(e - s) : `빈 시간 ${durationLabel(e - s)}`)}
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

/** 점심·저녁·귀가: push it later (미루기), pick a time, or put it back to the automatic time. */
export function AdjustDialog({ block, date, onClose }: { block: Block; date: string; onClose: () => void }) {
  const run = useAction();
  const invalidate = useInvalidateTime();
  const key = String(block.id).split('-')[0];
  const start = block.start as number;
  const [time, setTime] = useState(fromMinutes(start % 1440));
  const save = async (value: number | null, message: string) => {
    if (await run(() => put('/api/day-adjust', { date, key, start: value }), message)) {
      invalidate();
      onClose();
    }
  };
  const toMinutes = (t: string) => {
    const m = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    // A late-night time (귀가 01:00) belongs to the same evening.
    return start >= 1440 && m < 720 ? m + 1440 : m;
  };
  return (
    <Dialog title={`${block.title} 옮기기`} onClose={onClose}>
      <div className="stack">
        <div className="adjust-quick">
          {[15, 30, 60].map((m) => (
            <button key={m} className="btn" onClick={() => save(Math.min(start + m, 2880 - 30), `${block.title}을(를) ${durationLabel(m)} 미뤘어요.`)}>{durationLabel(m)} 미루기</button>
          ))}
        </div>
        <form className="adjust-time" onSubmit={(e) => { e.preventDefault(); void save(toMinutes(time), `${block.title} ${time}로 바꿨어요.`); }}>
          <Field label="시작 시간"><TimeInput className="input" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
          <button className="btn btn-primary">바꾸기</button>
        </form>
        {block.adjusted && <button className="btn btn-ghost" onClick={() => save(null, '원래 시간으로 돌렸어요.')}>원래 시간으로</button>}
      </div>
    </Dialog>
  );
}
