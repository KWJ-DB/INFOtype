import { useSwipeNav } from '../lib/gestures';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CalendarPlus, ChevronLeft, ChevronRight, Download, Plus, Printer, Repeat, Trash2 } from 'lucide-react';
import { FriendsTab } from '../components/TimetableShare';
import { del, get, patch, post, put } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, durationLabel, fromMinutes, longDate, mondayOf, viewWeekOf, shortDate, todayKST, WEEKDAYS } from '../lib/format';
import { blockTitle, type Block, type Day, type FreePeriod, type Lesson, type Period, type RecurringEvent, type Task, type WeekChange } from '../lib/types';
import { Dialog, Empty, Field, LoadError, Skeleton, useAction, useConfirm } from '../components/ui';
import { subjectColor, tint } from '../lib/colors';
import { TaskDialog, useInvalidateTime, useToggleTask } from '../components/tasks';
import { AdjustDialog, CATEGORY_COLORS, blockColor, chipStyle, topRow, DayColumn, HourLabels, MAIN_CATEGORIES, rangeFor } from '../components/timeline';
import { MonthView } from './MonthView';
import { NeisNotice } from '../components/neis';
import { DateInput, TimeInput } from '../components/DateTimeInput';
import { printScreen } from '../lib/print';

const CATEGORIES = ['학교', '학사일정', '국가시험', '지필고사', '수행평가', '학원', '집', '대회', '수업', '회의', '이동', '휴강', '보강', '기타'];

export default function Schedule() {
  const loc = useLocation();
  const navigate = useNavigate();
  // A friend's link opened from their shared page ("내 INFOtype에 추가")
  const friendToken = new URLSearchParams(loc.search).get('friend');
  const tabs = [
    { to: '/schedule', label: '주간', end: true },
    { to: '/schedule/month', label: '월간' },
    { to: '/schedule/changes', label: '바뀐 일정' },
    { to: '/schedule/friends', label: '친구' },
  ];
  return (
    <div className="page schedule-page">
      <div className="page-head">
        <div>
          <h1>시간표</h1>
        </div>
      </div>
      <nav className="tabs schedule-tabs" aria-label="일정 보기">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<WeekView />} />
        <Route path="month" element={<MonthView />} />
        <Route path="timetable" element={<TimetableEditor />} />
        <Route path="recurring" element={<RecurringList />} />
        <Route path="changes" element={<ChangesList />} />
        <Route path="friends" element={<FriendsTab addToken={friendToken} onAdded={() => { if (friendToken) navigate('/schedule/friends', { replace: true }); }} />} />
      </Routes>
    </div>
  );
}

/* Week view ------------------------------------------------------------------ */
function WeekView() {
  const { settings } = useSession();
  const picked = (useLocation().state as { week?: string } | null)?.week;
  const [from, setFrom] = useState(() => (picked ? mondayOf(picked) : mondayOf(todayKST())));
  // Swipe left or right with a finger to go to the next or previous week.
  const swipeArea = useRef<HTMLDivElement>(null);
  useSwipeNav(swipeArea, () => setFrom((f) => addDays(f, 7)), () => setFrom((f) => addDays(f, -7)));
  const external = true;
  const [taskOpen, setTaskOpen] = useState<{ task?: Task | null; preset?: Partial<Task> } | null>(null);
  const [lessonOpen, setLessonOpen] = useState<{ weekday: number; period: number; week_pattern: 'every' | 'A' | 'B' } | null>(null);
  const [classOpen, setClassOpen] = useState<{ date: string; weekday: number; block: Block } | null>(null);
  const [recurringOpen, setRecurringOpen] = useState<RecurringEvent | null>(null);
  const [changeOpen, setChangeOpen] = useState<Partial<WeekChange> | null>(null);
  const [adjustOpen, setAdjustOpen] = useState<{ block: Block; date: string } | null>(null);
  const run = useAction();
  const invalidate = useInvalidateTime();
  const toggleTask = useToggleTask();
  const to = addDays(from, 6);

  const qcWeek = useQueryClient();
  const weekQ = (f: string) => ({ queryKey: ['week', f, 7, external], queryFn: () => get<{ days: Day[] }>(`/api/schedule/week?from=${f}&days=7&external=${external ? 1 : 0}`) });
  const tasksQ = (f: string) => ({ queryKey: ['tasks', f, addDays(f, 6)], queryFn: () => get<Task[]>(`/api/tasks?from=${f}&to=${addDays(f, 6)}`) });
  const changesQ = (f: string) => ({ queryKey: ['changes', f], queryFn: () => get<WeekChange[]>(`/api/weekly-schedule?from=${f}&to=${addDays(f, 6)}`) });
  const week = useQuery({ ...weekQ(from), placeholderData: keepPreviousData });
  const tasks = useQuery({ ...tasksQ(from), placeholderData: keepPreviousData });
  const recurring = useQuery({ queryKey: ['recurring'], queryFn: () => get<RecurringEvent[]>('/api/recurring-events') });
  const changes = useQuery({ ...changesQ(from), placeholderData: keepPreviousData });
  // The weeks either side are loaded in the background once this one is in, so moving a week shows at once.
  useEffect(() => {
    if (!week.data || week.isPlaceholderData) return;
    const t = window.setTimeout(() => {
      for (const d of [7, -7, 14]) {
        const f = addDays(from, d);
        void qcWeek.prefetchQuery({ ...weekQ(f), staleTime: 5 * 60_000 });
        void qcWeek.prefetchQuery({ ...tasksQ(f), staleTime: 5 * 60_000 });
        void qcWeek.prefetchQuery({ ...changesQ(f), staleTime: 5 * 60_000 });
      }
    }, 150);
    return () => window.clearTimeout(t);
  }, [from, external, week.data, week.isPlaceholderData]); // eslint-disable-line react-hooks/exhaustive-deps

  const days = week.data?.days ?? [];
  const showWeekend = days.slice(5).some((d) => d.blocks.length || topRow(d.allDay).length);
  const visible = showWeekend ? days : days.slice(0, 5);
  const range = rangeFor(visible, settings);
  const hasTop = visible.some((d) => topRow(d.allDay).length > 0);
  const scale = 1.05;
  const freeTotal = visible.reduce((s, d) => s + d.freeMinutes, 0);
  const today = todayKST();
  const printMinutes = Math.max(1, range.end - range.start);
  const printHours = Array.from(
    { length: Math.floor((range.end - range.start) / 60) + 1 },
    (_, i) => range.start + i * 60,
  );
  const printClock = (minutes: number) => `${String(Math.floor((minutes % 1440) / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

  const navigate = useNavigate();
  const onBlock = (b: Block, day: Day) => {
    if ((b.kind === 'session' || b.kind === 'assessment' || b.note) && b.assessmentId) return navigate(`/assessments/${b.assessmentId}`);
    if (b.kind === 'task') setTaskOpen({ task: tasks.data?.find((t) => t.id === b.id) ?? null });
    else if (b.kind === 'lesson') setClassOpen({ date: day.date, weekday: day.weekday, block: b });
    else if (b.kind === 'recurring' && b.category === '학원') setClassOpen({ date: day.date, weekday: day.weekday, block: b });
    else if (b.kind === 'recurring') setRecurringOpen(recurring.data?.find((r) => r.id === b.id) ?? null);
    else if (b.kind === 'change') setChangeOpen(changes.data?.find((c) => c.id === b.id) ?? null);
    else if (b.kind === 'meal' || b.kind === 'trip' || b.kind === 'lunch') setAdjustOpen({ block: b, date: day.date });
  };

  /** A block was dragged to `start` (minutes of its day) on `date`. */
  async function moveBlock(b: Block, start: number, date: string, origin: string) {
    const length = (b.end as number) - (b.start as number);
    let ok: unknown;
    if (b.kind === 'task') {
      const day = start >= 1440 ? addDays(date, 1) : date;
      ok = await run(() => patch(`/api/tasks/${b.id}`, { due_date: day, start_time: fromMinutes(start % 1440) }), `${shortDate(day)} ${fromMinutes(start % 1440)}로 옮겼어요.`);
    } else if (b.kind === 'change') {
      const end = Math.min(start + length, 1439);
      ok = await run(() => patch(`/api/weekly-schedule/${b.id}`, { date, start_time: fromMinutes(start % 1440), end_time: fromMinutes(end % 1440) }), `${shortDate(date)} ${fromMinutes(start % 1440)}로 옮겼어요.`);
    } else if (b.kind === 'meal' || b.kind === 'trip' || b.kind === 'lunch') {
      // 점심·저녁·귀가 stay on their own day; only the time moves.
      ok = await run(() => put('/api/day-adjust', { date: origin, key: String(b.id).split('-')[0], start }), `${b.title} ${fromMinutes(start % 1440)}로 옮겼어요.`);
    }
    if (ok) invalidate();
  }

  async function autoPlace() {
    const r = await run(() => post<{ message: string; placed: unknown[] }>('/api/tasks/auto-place', { from, to, replan: true }));
    if (r) {
      await invalidate();
      run(async () => r, r.message);
    }
  }

  const usingNeis = days.some((d) => d.blocks.some((b) => b.kind === 'lesson' && (b.source === '나이스' || b.source === '컴시간')));
  return (
    <div className="stack" ref={swipeArea}>
      <NeisNotice />
      <div className="between week-toolbar" style={{ flexWrap: 'wrap' }}>
        <div className="row">
          <button className="icon-btn" onClick={() => setFrom(addDays(from, -7))} aria-label="이전 주"><ChevronLeft /></button>
          <h2 className="num" style={{ minWidth: 160, textAlign: 'center' }}>{shortDate(from)} – {shortDate(to)}</h2>
          <button className="icon-btn" onClick={() => setFrom(addDays(from, 7))} aria-label="다음 주"><ChevronRight /></button>
          {from !== mondayOf(today) && <button className="btn btn-sm btn-ghost" onClick={() => setFrom(mondayOf(today))}>이번 주</button>}
        </div>
        <div className="row-wrap week-tools">
          <span className="small muted week-free">이 주 빈 시간 <b className="num" style={{ color: 'var(--blue)' }}>{durationLabel(freeTotal)}</b></span>
          <button className="btn btn-sm" onClick={() => setChangeOpen({ date: today >= from && today <= to ? today : from })}><CalendarPlus /> 바뀐 일정 추가</button>
          <button className="btn btn-sm" onClick={() => printScreen()} disabled={week.isLoading || !week.data}><Printer /> 인쇄</button>
          <button className="btn btn-sm btn-primary" onClick={autoPlace}><CalendarClock /> 다시 배정</button>
        </div>
      </div>
      <div className="between week-legend" style={{ flexWrap: 'wrap' }}>
        <div className="legend">
          {MAIN_CATEGORIES.map((c) => <span key={c}><i className="dot" style={{ background: CATEGORY_COLORS[c] }} />{c}</span>)}
          {usingNeis && <span className="badge badge-outline">학교 시간표 연동 중</span>}
          <span className="legend-free"><i className="dot" style={{ background: 'var(--free)' }} />빈 시간</span>
        </div>
      </div>

      <section className="week-print-only" aria-hidden="true">
        <header className="week-print-title">
          <div>
            <h1>주간 일정표</h1>
            <p>{shortDate(from)} – {shortDate(to)}</p>
          </div>
          <span>CheckIn</span>
        </header>
        <div className="week-print-grid" style={{ '--days': visible.length } as React.CSSProperties}>
          <div className="week-print-corner">시간</div>
          {visible.map((d) => (
            <div key={d.date} className={`week-print-day-head ${d.date === today ? 'is-today' : ''}`}>
              <b>{WEEKDAYS[d.weekday]}</b><strong>{Number(d.date.slice(8))}일</strong>
            </div>
          ))}
          <div className="week-print-allday-label">종일</div>
          {visible.map((d) => (
            <div key={d.date} className="week-print-allday">
              {topRow(d.allDay).map((b) => (
                <span key={`${b.kind}-${b.id}`} style={{ '--print-color': blockColor(b, settings) } as React.CSSProperties}>{blockTitle(b)}</span>
              ))}
            </div>
          ))}
          <div className="week-print-hours">
            {printHours.map((minute) => (
              <span key={minute} style={{ top: `${((minute - range.start) / printMinutes) * 100}%` }}>{printClock(minute)}</span>
            ))}
          </div>
          {visible.map((d) => (
            <div key={d.date} className="week-print-day" data-date={d.date}>
              {printHours.map((minute) => (
                <i key={minute} style={{ top: `${((minute - range.start) / printMinutes) * 100}%` }} />
              ))}
              {d.blocks.filter((b) => !b.cancelled && b.start != null && b.end != null && b.end > range.start && b.start < range.end).map((b) => {
                const start = Math.max(range.start, b.start as number);
                const end = Math.min(range.end, b.end as number);
                const top = ((start - range.start) / printMinutes) * 100;
                const height = ((end - start) / printMinutes) * 100;
                return (
                  <div
                    key={`${b.kind}-${b.id}-${b.start}`}
                    className="week-print-event"
                    style={{ top: `${top}%`, height: `${height}%`, '--print-color': blockColor(b, settings) || '#8993a6' } as React.CSSProperties}
                  >
                    <b>{blockTitle(b)}</b>
                    <small>{printClock(b.start as number)}–{printClock(b.end as number)}</small>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <footer className="week-print-footer">학교 · 학원 · 일정 · 할 일 통합 시간표</footer>
      </section>

      <div className="panel panel-flush week-scroll">
        {week.isLoading ? (
          <div className="panel-pad"><Skeleton h={520} /></div>
        ) : week.error && !week.data ? (
          <LoadError title="주간 시간표를 불러오지 못했어요" error={week.error} onRetry={() => void week.refetch()} />
        ) : (
          <div className="week" style={{ '--days': visible.length } as React.CSSProperties}>
            <div className="week-head" />
            {visible.map((d) => (
              <div key={d.date} className={`week-head ${d.date === today ? 'is-today' : ''}`}>
                <span>{WEEKDAYS[d.weekday]}</span>
                <b>{Number(d.date.slice(8))}</b>
                <small>{d.timetableChanges?.some((c) => c.type === 'changed') ? '시간표 변경' : d.freeMinutes ? `빈 ${durationLabel(d.freeMinutes)}` : ''}</small>
              </div>
            ))}
            {hasTop && <div className="week-allday" style={{ borderLeft: 0 }}><span className="tiny faint">학사</span></div>}
            {hasTop && visible.map((d) => (
              <div key={d.date} className="week-allday">
                {topRow(d.allDay).map((b) => (
                  <button key={`${b.kind}-${b.id}`} className={`chip-event ${b.completed ? 'done' : ''}`} onClick={() => onBlock(b, d)} title={blockTitle(b)} style={chipStyle(b, settings)}>
                    {blockTitle(b)}
                  </button>
                ))}
              </div>
            ))}
            <HourLabels range={range} scale={scale} />
            {visible.map((d) => (
              <div key={d.date} data-date={d.date} className={`week-col ${d.date === today ? 'is-today' : ''}`} style={{ height: (range.end - range.start) * scale }}>
                <DayColumn
                  day={d}
                  settings={settings}
                  range={range}
                  scale={scale}
                  compact
                  showNow
                  onBlock={(b) => onBlock(b, d)}
                  onMove={(b, start, date) => void moveBlock(b, start, date, d.date)}
                  onToggleTask={toggleTask}
                  onFree={(date, s, e) => setTaskOpen({ preset: { due_date: date, start_time: fromMinutes(s), duration_minutes: Math.min(60, e - s) } })}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {taskOpen && <TaskDialog task={taskOpen.task} preset={taskOpen.preset} onClose={() => setTaskOpen(null)} />}
      {lessonOpen && <LessonDialog cell={lessonOpen} onClose={() => setLessonOpen(null)} />}
      {classOpen && (
        <ClassDialog
          date={classOpen.date}
          block={classOpen.block}
          onClose={() => setClassOpen(null)}
          onEditFixed={() => {
            setLessonOpen({ weekday: classOpen.weekday, period: classOpen.block.period ?? 1, week_pattern: classOpen.block.week_pattern ?? 'every' });
            setClassOpen(null);
          }}
        />
      )}
      {recurringOpen && <RecurringDialog event={recurringOpen} onClose={() => setRecurringOpen(null)} />}
      {changeOpen && <ChangeDialog change={changeOpen} onClose={() => setChangeOpen(null)} />}
      {adjustOpen && <AdjustDialog block={adjustOpen.block} date={adjustOpen.date} onClose={() => setAdjustOpen(null)} />}
    </div>
  );
}


/* Timetable ------------------------------------------------------------------- */
function useLessons() {
  return useQuery({ queryKey: ['timetable'], queryFn: () => get<Lesson[]>('/api/timetable') });
}

function TimetableEditor() {
  const { settings } = useSession();
  const { data: lessons, isLoading, error, refetch } = useLessons();
  const [cell, setCell] = useState<{ weekday: number; period: number; week_pattern: 'every' | 'A' | 'B' } | null>(null);
  const [weekPattern, setWeekPattern] = useState<'every' | 'A' | 'B'>('every');
  const [cycleStart, setCycleStart] = useState(settings.timetableCycleStart ?? '2026-03-02');
  const [bells, setBells] = useState(false);
  const run = useAction();
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  const maxPeriod = Math.max(settings.periods.length, ...(lessons ?? []).map((l) => l.period), 6);
  const periods = Array.from({ length: maxPeriod }, (_, i) => settings.periods.find((p) => p.period === i + 1) ?? { period: i + 1, start: '', end: '' });
  const visibleLessons = (lessons ?? []).filter((l) => (l.week_pattern ?? 'every') === weekPattern);
  const byKey = new Map(visibleLessons.map((l) => [`${l.weekday}-${l.period}`, l]));
  const classes = useMemo(() => {
    const count = new Map<string, number>();
    for (const l of visibleLessons) count.set(l.subject, (count.get(l.subject) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1]);
  }, [visibleLessons]);

  return (
    <div className="stack">
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <p className="muted small">A/B 주를 나눠 등록할 수 있어요. A/B 수업을 입력한 요일은 직접 설정한 시간표를 우선 사용해요.</p>
        <div className="row">
          <button className="btn btn-sm" onClick={async () => {
            const r = await run(() => post<{ saved: number }>('/api/school/timetable/import', {}));
            if (r) { await qc.invalidateQueries({ queryKey: ['timetable'] }); await invalidate(); run(async () => r, `나이스에서 ${r.saved}칸을 가져왔어요.`); }
          }}><Download /> 나이스에서 가져오기</button>
          <button className="btn btn-sm" onClick={() => setBells(true)}>교시 시간 설정</button>
        </div>
      </div>
      <div className="row-wrap" style={{ alignItems: 'center' }}>
        {([['every', '매주'], ['A', 'A주'], ['B', 'B주']] as const).map(([value, label]) => <button type="button" key={value} className={`btn btn-sm ${weekPattern === value ? 'btn-primary' : ''}`} aria-pressed={weekPattern === value} onClick={() => setWeekPattern(value)}>{label}</button>)}
        <Field label="A주 기준 주간" className="grow"><DateInput className="input" value={cycleStart} onChange={(e) => setCycleStart(e.target.value)} /><small className="muted">선택한 날짜가 포함된 주 전체를 A주로 계산해요.</small></Field>
        <button type="button" className="btn btn-sm" disabled={!cycleStart || cycleStart === settings.timetableCycleStart} onClick={async () => {
          if (await run(() => patch('/api/settings', { timetableCycleStart: cycleStart }), 'A/B 기준일을 저장했어요.')) { await qc.invalidateQueries({ queryKey: ['me'] }); await invalidate(); }
        }}>기준일 저장</button>
      </div>
      <div className="week-scroll">
        {isLoading ? <Skeleton h={420} /> : error && !lessons ? (
          <LoadError title="고정 시간표를 불러오지 못했어요" error={error} onRetry={() => void refetch()} />
        ) : (
          <div className="tt" role="grid" aria-label="주간 고정 시간표" style={{ minWidth: 620 }}>
            <div className="tt-h" />
            {[1, 2, 3, 4, 5].map((w) => <div key={w} className="tt-h">{WEEKDAYS[w]}</div>)}
            {periods.map((p) => (
              <FragmentRow key={p.period} p={p} byKey={byKey} weekPattern={weekPattern} onPick={setCell} subjects={settings.subjects} />
            ))}
          </div>
        )}
      </div>
      {classes.length > 0 && (
        <div className="panel panel-pad stack-sm">
          <h3>주간 수업 시수</h3>
          <div className="row-wrap">
            {classes.map(([s, n]) => <span key={s} className="badge tinted" style={tint(subjectColor(settings.subjects, s))}>{s} · {n}시간</span>)}
          </div>
        </div>
      )}
      {cell && <LessonDialog cell={cell} onClose={() => setCell(null)} />}
      {bells && <BellDialog onClose={() => setBells(false)} />}
    </div>
  );
}

function FragmentRow({ p, byKey, weekPattern, onPick, subjects }: { p: Period; byKey: Map<string, Lesson>; weekPattern: 'every' | 'A' | 'B'; onPick: (c: { weekday: number; period: number; week_pattern: 'every' | 'A' | 'B' }) => void; subjects: string[] }) {
  return (
    <>
      <div className="tt-p"><b>{p.period}교시</b>{p.start && <span className="num">{p.start}</span>}</div>
      {[1, 2, 3, 4, 5].map((w) => {
        const l = byKey.get(`${w}-${p.period}`);
        return (
          <div key={w}>
            <button className={`tt-cell ${l ? 'filled' : ''}`} style={l ? tint(subjectColor(subjects, l.subject)) : undefined} onClick={() => onPick({ weekday: w, period: p.period, week_pattern: weekPattern })} aria-label={`${WEEKDAYS[w]}요일 ${p.period}교시 ${l ? l.subject : '비어 있음'}`}>
              {l ? (
                <>
                  <strong className="ellipsis">{l.subject}</strong>
                  {l.room && <small className="ellipsis">{l.room}</small>}
                </>
              ) : <span className="plus">+</span>}
            </button>
          </div>
        );
      })}
    </>
  );
}

/** One class on one date: 휴강 empties its slot, 보강 moves it to a free period on another day. */
function ClassDialog({ date, block, onClose, onEditFixed }: { date: string; block: Block; onClose: () => void; onEditFixed: () => void }) {
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  const run = useAction();
  const [moving, setMoving] = useState(false);
  const [target, setTarget] = useState(date);
  const free = useQuery({
    queryKey: ['free-periods', target],
    queryFn: () => get<FreePeriod[]>(`/api/schedule/free-periods?date=${target}`),
    enabled: moving,
  });
  const clock = (n: number) => fromMinutes(n % 1440);
  const from = clock(block.start ?? 0);
  const to = clock(block.end ?? 0);
  const isAcademy = block.kind === 'recurring' && block.category === '학원';
  const options = (free.data ?? []).filter((p) => !(target === date && p.period === block.period));
  const [slot, setSlot] = useState({ start: from, end: to });
  const routines = useQuery({ queryKey: ['scan-routines'], queryFn: () => get<{id:string;title:string}[]>('/api/materials/routines-for-scan') });
  const linkedRoutine = useQuery({ queryKey: ['academy-homework-link', block.id], queryFn: () => get<{routine_id:string;routine_title:string}[]>(`/api/materials/academy-links/${block.id}`), enabled: isAcademy });
  const linkedIds = new Set((linkedRoutine.data ?? []).map((l) => l.routine_id));
  const [linkBusy, setLinkBusy] = useState<string | null>(null);
  // One tap adds a homework to every weekday row of this academy; tapping a linked one takes it off.
  const linkTo = async (routineId: string, on: boolean) => {
    setLinkBusy(routineId);
    const result = await run(() => post('/api/materials/academy-links/by-title', { title: block.title, routine_id: routineId, on }));
    setLinkBusy(null);
    if (result) { navigator.vibrate?.(10); await qc.invalidateQueries({ queryKey: ['academy-homework-link'] }); await qc.invalidateQueries({ queryKey: ['scan-routines'] }); }
  };
  const cancelBody = { date, title: block.title, category: '휴강', start_time: from, end_time: to, location: '' };
  const makeupCategory = isAcademy ? block.category ?? '학원' : '보강';

  const done = async () => {
    await qc.invalidateQueries({ queryKey: ['changes'] });
    await qc.invalidateQueries({ queryKey: ['timetable-changes'] });
    await qc.invalidateQueries({ queryKey: ['free-periods'] });
    await invalidate();
    onClose();
  };
  async function cancelClass() {
    if (await run(() => del(`/api/weekly-schedule/${block.cancelEntryId}`), '휴강을 취소했어요.')) done();
  }
  async function skip() {
    if (await run(() => post('/api/weekly-schedule', cancelBody), '휴강으로 비웠어요.')) done();
  }
  async function moveTo(start_time: string, end_time: string, label: string) {
    const ok = await run(async () => {
      if (!block.cancelled) await post('/api/weekly-schedule', cancelBody);
      return post('/api/weekly-schedule', {
        date: target,
        title: `${block.title} 보강`,
        category: makeupCategory,
        start_time,
        end_time,
        location: block.room ?? block.location ?? '',
      });
    }, `${shortDate(target)} ${label}로 옮겼어요.`);
    if (ok) done();
  }

  return (
    <Dialog title={block.title} onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>닫기</button>}>
      <div className="stack">
        <p className="small muted">
          {longDate(date)}
          {block.period ? ` · ${block.period}교시` : ''} · {from}–{to}
        </p>
        {isAcademy && (
          <div className="stack-sm panel-pad" style={{ border: '1px solid var(--line)', borderRadius: 12 }}>
            <strong>숙제 연결</strong>
            {routines.isLoading ? <span className="small muted">불러오는 중…</span> : routines.isError ? <span className="small muted">반복 숙제를 불러오지 못했어요.</span> : !routines.data?.length ? <span className="small muted">반복 숙제를 먼저 만들어 주세요.</span> : (
              <div className="chips">
                {routines.data.map((r) => {
                  const on = linkedIds.has(r.id);
                  return <button type="button" key={r.id} className={`chip${on ? ' on' : ''}`} aria-pressed={on} disabled={linkBusy !== null || linkedRoutine.isLoading} onClick={() => void linkTo(r.id, !on)}>{r.title}</button>;
                })}
              </div>
            )}
          </div>
        )}
        {block.cancelled ? (
          <div className="notice notice-warn">
            <span>휴강이에요. 이 시간은 비어 있어요.</span>
          </div>
        ) : null}
        <div className="row-wrap">
          {block.cancelled ? (
            <button type="button" className="btn" onClick={cancelClass}>휴강 취소하기</button>
          ) : (
            <button type="button" className="btn" onClick={skip}>휴강으로 비우기</button>
          )}
        </div>
        {!moving ? (
          <div className="row-wrap">
            <button type="button" className="btn btn-primary" onClick={() => setMoving(true)}>다른 날·시간에 보강하기</button>
          </div>
        ) : (
          <div className="stack-sm">
            <Field label="보강할 날짜">
              <DateInput className="input" value={target} min={todayKST()} onChange={(e) => setTarget(e.target.value)} />
            </Field>
            {isAcademy ? (
              <>
                <div className="grid-2">
                  <Field label="시작"><TimeInput className="input" value={slot.start} onChange={(e) => setSlot({ ...slot, start: e.target.value })} /></Field>
                  <Field label="끝"><TimeInput className="input" value={slot.end} onChange={(e) => setSlot({ ...slot, end: e.target.value })} /></Field>
                </div>
                <div className="row-wrap">
                  <button type="button" className="btn btn-sm" disabled={!slot.start || !slot.end || slot.end <= slot.start} onClick={() => moveTo(slot.start, slot.end, `${slot.start}–${slot.end}`)}>이 시간으로 옮기기</button>
                </div>
              </>
            ) : free.isPending ? (
              <p className="small muted">비는 교시를 찾는 중…</p>
            ) : options.length ? (
              <>
                <span className="small muted">옮길 교시를 고르세요</span>
                <div className="row-wrap">
                  {options.map((p) => (
                    <button key={p.period} type="button" className="btn btn-sm" onClick={() => moveTo(p.start_time, p.end_time, `${p.period}교시`)}>
                      {p.period}교시 · {p.start_time}–{p.end_time}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p className="small muted">이 날은 비는 교시가 없어요. 다른 날짜를 고르세요.</p>
            )}
            <div className="row-wrap">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setMoving(false)}>보강 취소</button>
            </div>
          </div>
        )}
        {!isAcademy && (
          <div className="row-wrap">
            <button type="button" className="btn btn-sm btn-ghost" onClick={onEditFixed}>고정 시간표 수정</button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function LessonDialog({ cell, onClose }: { cell: { weekday: number; period: number; week_pattern: 'every' | 'A' | 'B' }; onClose: () => void }) {
  const { data: lessons } = useLessons();
  const { settings } = useSession();
  const existing = lessons?.find((l) => l.weekday === cell.weekday && l.period === cell.period && (l.week_pattern ?? 'every') === cell.week_pattern);
  const recent = useMemo(() => {
    const seen = new Map<string, Lesson>();
    for (const l of lessons ?? []) seen.set(l.subject, l);
    return [...seen.values()].slice(0, 8);
  }, [lessons]);
  const [f, setF] = useState({
    subject: existing?.subject ?? '',
    room: existing?.room ?? '',
    start_time: existing?.start_time ?? '',
    end_time: existing?.end_time ?? '',
  });
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  const run = useAction();
  const bell = settings.periods.find((p) => p.period === cell.period);
  const done = async () => {
    await qc.invalidateQueries({ queryKey: ['timetable'] });
    await invalidate();
    onClose();
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    if (await run(() => put('/api/timetable', { ...cell, ...f }), '시간표를 저장했어요.')) done();
  }
  return (
    <Dialog
      title={`${cell.week_pattern === 'every' ? '매주' : `${cell.week_pattern}주`} · ${WEEKDAYS[cell.weekday]}요일 ${cell.period}교시`}
      onClose={onClose}
      footer={
        <>
          {existing && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => (await run(() => del(`/api/timetable/${existing.id}`), '비웠어요.')) && done()}><Trash2 /> 비우기</button>}
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" form="lesson-form">저장</button>
        </>
      }
    >
      <form id="lesson-form" className="stack" onSubmit={save}>
        {recent.length > 0 && !existing && (
          <div className="row-wrap">
            {recent.map((l) => (
              <button type="button" key={l.id} className="badge tinted" style={{ border: 0, cursor: 'pointer', ...tint(subjectColor(settings.subjects, l.subject)) }} onClick={() => setF((x) => ({ ...x, subject: l.subject, room: l.room }))}>
                {l.subject}
              </button>
            ))}
          </div>
        )}
        <Field label="과목">
          <input className="input" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} required maxLength={80} />
        </Field>
        <div className="grid-2">
          <Field label="교실">
            <input className="input" value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} placeholder="컴퓨터실" maxLength={80} />
          </Field>
        </div>
        <div className="grid-2">
          <Field label="시작" hint={bell ? `비우면 ${bell.start}` : '교시 시간을 먼저 설정해 주세요'}>
            <TimeInput className="input" value={f.start_time ?? ''} onChange={(e) => setF({ ...f, start_time: e.target.value })} />
          </Field>
          <Field label="끝" hint={bell ? `비우면 ${bell.end}` : undefined}>
            <TimeInput className="input" value={f.end_time ?? ''} onChange={(e) => setF({ ...f, end_time: e.target.value })} />
          </Field>
        </div>
      </form>
    </Dialog>
  );
}

function BellDialog({ onClose }: { onClose: () => void }) {
  const { settings, refresh } = useSession();
  const [rows, setRows] = useState<Period[]>(settings.periods.length ? settings.periods : [{ period: 1, start: '09:00', end: '09:50' }]);
  const [dayStart, setDayStart] = useState(settings.dayStart);
  const [dayEnd, setDayEnd] = useState(settings.dayEnd);
  const [lunchStart, setLunchStart] = useState(settings.lunchStart);
  const [lunchEnd, setLunchEnd] = useState(settings.lunchEnd);
  const run = useAction();
  const invalidate = useInvalidateTime();
  const set = (i: number, k: 'start' | 'end', v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  async function save() {
    const periods = rows.filter((r) => r.start && r.end).map((r, i) => ({ ...r, period: i + 1 }));
    if (await run(() => patch('/api/settings', { periods, dayStart, dayEnd, lunchStart, lunchEnd }), '교시 시간을 저장했어요.')) {
      await refresh();
      await invalidate();
      onClose();
    }
  }
  return (
    <Dialog title="교시 시간 (종 시간표)" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" onClick={save}>저장</button></>}>
      <div className="stack">
        {rows.map((r, i) => (
          <div key={i} className="row">
            <span className="strong" style={{ width: 52 }}>{i + 1}교시</span>
            <TimeInput className="input input-sm" value={r.start} onChange={(e) => set(i, 'start', e.target.value)} aria-label={`${i + 1}교시 시작`} />
            <span className="muted">–</span>
            <TimeInput className="input input-sm" value={r.end} onChange={(e) => set(i, 'end', e.target.value)} aria-label={`${i + 1}교시 끝`} />
            <button className="icon-btn sm" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="교시 삭제"><Trash2 /></button>
          </div>
        ))}
        <button className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={() => {
          const last = rows[rows.length - 1];
          const start = last ? fromMinutes(Math.min(1430, Number(last.end.slice(0, 2)) * 60 + Number(last.end.slice(3)) + 10)) : '09:00';
          const end = fromMinutes(Math.min(1439, Number(start.slice(0, 2)) * 60 + Number(start.slice(3)) + 45));
          setRows([...rows, { period: rows.length + 1, start, end }]);
        }}><Plus /> 교시 추가</button>
        <div className="grid-2">
          <Field label="점심 시작"><TimeInput className="input" value={lunchStart} onChange={(e) => setLunchStart(e.target.value)} /></Field>
          <Field label="점심 끝"><TimeInput className="input" value={lunchEnd} onChange={(e) => setLunchEnd(e.target.value)} /></Field>
        </div>
        <div className="grid-2">
          <Field label="하루 시작" hint="빈 시간 계산 범위">
            <TimeInput className="input" value={dayStart} onChange={(e) => setDayStart(e.target.value)} />
          </Field>
          <Field label="하루 끝">
            <TimeInput className="input" value={dayEnd} onChange={(e) => setDayEnd(e.target.value)} />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

/* Recurring events ---------------------------------------------------------------- */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const todayYmd = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
// one entry per name: the version in force now (a change that starts later stays its own entry)
const groupKey = (r: Partial<RecurringEvent>) => `${r.title}|${r.category}|${r.valid_from && r.valid_from.slice(0, 10) > todayYmd() ? r.valid_from : ''}`;
/** Rows with the same name are one event on several weekdays; ended versions and repeated rows are left out. */
function groupRecurring(list: RecurringEvent[]) {
  const map = new Map<string, RecurringEvent[]>();
  const today = todayYmd();
  for (const r of list) {
    if (r.valid_until && r.valid_until.slice(0, 10) < today) continue;
    const g = map.get(groupKey(r)) ?? map.set(groupKey(r), []).get(groupKey(r))!;
    if (g.some((x) => x.weekday === r.weekday && x.start_time === r.start_time && x.end_time === r.end_time)) continue;
    g.push(r);
  }
  for (const g of map.values()) g.sort((x, y) => WEEK_ORDER.indexOf(x.weekday) - WEEK_ORDER.indexOf(y.weekday));
  return [...map.values()].sort((x, y) => WEEK_ORDER.indexOf(x[0].weekday) - WEEK_ORDER.indexOf(y[0].weekday) || x[0].start_time.localeCompare(y[0].start_time));
}
function timesLabel(g: RecurringEvent[]) {
  const same = g.every((r) => r.start_time === g[0].start_time && r.end_time === g[0].end_time);
  return same ? `${g[0].start_time}–${g[0].end_time}` : g.map((r) => `${WEEKDAYS[r.weekday]} ${r.start_time}`).join('  ');
}

function RecurringList() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['recurring'], queryFn: () => get<RecurringEvent[]>('/api/recurring-events') });
  const [open, setOpen] = useState<RecurringEvent | Partial<RecurringEvent> | null>(null);
  const groups = useMemo(() => groupRecurring(data ?? []), [data]);
  return (
    <div className="stack">
      <div className="between">
        <span />
        <button className="btn btn-primary btn-sm" onClick={() => setOpen({ weekday: 1, start_time: '16:00', end_time: '17:00', category: '학원' })}><Plus /> 반복 일정</button>
      </div>
      <div className="panel panel-flush">
        {isLoading ? <div className="panel-pad"><Skeleton h={80} /></div> : error && !data ? (
          <LoadError title="반복 일정을 불러오지 못했어요" error={error} onRetry={() => void refetch()} />
        ) : !groups.length ? (
          <Empty icon={<Repeat />} title="반복 일정이 없어요" />
        ) : (
          <div className="list">
            {groups.map((g) => {
              const r = g[0];
              return (
                <button key={groupKey(r)} className="list-row" onClick={() => setOpen(r)}>
                  <span className="rec-days">{g.map((x) => <span key={x.id} className="badge">{WEEKDAYS[x.weekday]}</span>)}</span>
                  <div className="grow">
                    <div className="title">{r.title}</div>
                    <div className="meta num">{timesLabel(g)} {r.category} {r.location}{r.valid_from || r.valid_until ? ` · ${r.valid_from ? shortDate(r.valid_from) : ''}~${r.valid_until ? shortDate(r.valid_until) : ''}` : ''}</div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {open && <RecurringDialog event={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RecurringDialog({ event, onClose }: { event: Partial<RecurringEvent>; onClose: () => void }) {
  const all = useQuery({ queryKey: ['recurring'], queryFn: () => get<RecurringEvent[]>('/api/recurring-events') });
  // Every weekday row of this event (same name, same period).
  const group = useMemo(() => (event.id ? (all.data ?? []).filter((r) => groupKey(r) === groupKey(event) && !(r.valid_until && r.valid_until.slice(0, 10) < todayYmd())) : []), [all.data, event]);
  const rows = group.length ? group : event.id ? [event as RecurringEvent] : [];
  const [f, setF] = useState({ title: '', category: '집', location: '', ...event });
  const start0 = event.start_time ?? '16:00', end0 = event.end_time ?? '17:00';
  const [times, setTimes] = useState<Record<number, { s: string; e: string }>>(() => (event.weekday != null ? { [event.weekday]: { s: start0, e: end0 } } : { 1: { s: start0, e: end0 } }));
  const [each, setEach] = useState(false);
  const seeded = useRef(false);
  if (!seeded.current && rows.length > 1) {
    seeded.current = true;
    const t: Record<number, { s: string; e: string }> = {};
    for (const r of rows) t[r.weekday] = { s: r.start_time, e: r.end_time };
    setTimes(t);
    setEach(!rows.every((r) => r.start_time === rows[0].start_time && r.end_time === rows[0].end_time));
  }
  const picked = WEEK_ORDER.filter((w) => times[w]);
  const first = times[picked[0]] ?? { s: start0, e: end0 };
  const toggle = (w: number) => {
    const t = { ...times };
    if (t[w]) { if (picked.length > 1) delete t[w]; } else t[w] = { ...first };
    setTimes(t);
  };
  const setAll = (k: 's' | 'e', v: string) => { const t: typeof times = {}; for (const w of picked) t[w] = { ...times[w], [k]: v }; setTimes(t); };
  const [mode, setMode] = useState<'all' | 'from'>('all');
  const [changeDate, setChangeDate] = useState(todayKST());
  const [validFrom, setValidFrom] = useState(event.valid_from ?? '');
  const [validUntil, setValidUntil] = useState(event.valid_until ?? '');
  const run = useAction();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  const done = async () => {
    await qc.invalidateQueries({ queryKey: ['recurring'] });
    await qc.invalidateQueries({ queryKey: ['academy-homework-link'] });
    await invalidate();
    onClose();
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    const days = picked.map((w) => ({ weekday: w, start_time: each ? times[w].s : first.s, end_time: each ? times[w].e : first.e }));
    const body = {
      ids: rows.map((r) => r.id), title: f.title, category: f.category, location: f.location, days,
      valid_from: mode === 'from' ? (event.valid_from ?? null) : validFrom || null,
      valid_until: mode === 'from' ? (event.valid_until ?? null) : validUntil || null,
      from: event.id && mode === 'from' ? changeDate : null,
    };
    if (await run(() => post('/api/recurring-events/group', body), mode === 'from' && event.id ? `${shortDate(changeDate)}부터 바뀌게 저장했어요.` : '저장했어요.')) done();
  }
  async function remove() {
    if (!(await confirm({ title: `${f.title} 삭제`, body: rows.length > 1 ? `${rows.map((r) => WEEKDAYS[r.weekday]).join(', ')}요일 모두 지워요.` : '이 반복 일정을 지워요.', confirm: '삭제', danger: true }))) return;
    if (await run(async () => { for (const r of rows) await del(`/api/recurring-events/${r.id}`); return true; }, '삭제했어요.')) done();
  }
  return (
    <Dialog
      title={event.id ? '반복 일정 편집' : '새 반복 일정'}
      onClose={onClose}
      footer={
        <>
          {event.id && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={() => void remove()}><Trash2 /> 삭제</button>}
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" form="recurring-form">저장</button>
        </>
      }
    >
      <form id="recurring-form" className="stack" onSubmit={save}>
        {event.id && (
          <div className="segmented" role="tablist" aria-label="수정 방식">
            <button type="button" role="tab" aria-selected={mode === 'all'} className={mode === 'all' ? 'on' : ''} onClick={() => setMode('all')}>전체 수정</button>
            <button type="button" role="tab" aria-selected={mode === 'from'} className={mode === 'from' ? 'on' : ''} onClick={() => setMode('from')}>이 날짜부터 바꾸기</button>
          </div>
        )}
        {event.id && mode === 'from' && (
          <Field label="바뀌는 날">
            <DateInput className="input" value={changeDate} onChange={(e) => setChangeDate(e.target.value)} required />
          </Field>
        )}
        <Field label="이름"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={180} /></Field>
        <Field label="요일">
          <div className="rec-week" role="group" aria-label="요일">
            {WEEK_ORDER.map((w) => <button type="button" key={w} className={`chip${times[w] ? ' on' : ''}`} aria-pressed={!!times[w]} onClick={() => toggle(w)}>{WEEKDAYS[w]}</button>)}
          </div>
        </Field>
        {picked.length > 1 && (
          <div className="segmented" role="tablist" aria-label="시간">
            <button type="button" role="tab" aria-selected={!each} className={!each ? 'on' : ''} onClick={() => setEach(false)}>같은 시간</button>
            <button type="button" role="tab" aria-selected={each} className={each ? 'on' : ''} onClick={() => setEach(true)}>요일마다 다르게</button>
          </div>
        )}
        {each && picked.length > 1 ? (
          <div className="stack-sm">
            {picked.map((w) => (
              <div key={w} className="rec-time">
                <b>{WEEKDAYS[w]}</b>
                <TimeInput className="input" aria-label={`${WEEKDAYS[w]} 시작`} value={times[w].s} onChange={(e) => setTimes({ ...times, [w]: { ...times[w], s: e.target.value } })} required />
                <span>–</span>
                <TimeInput className="input" aria-label={`${WEEKDAYS[w]} 끝`} value={times[w].e} onChange={(e) => setTimes({ ...times, [w]: { ...times[w], e: e.target.value } })} required />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid-2">
            <Field label="시작"><TimeInput className="input" value={first.s} onChange={(e) => setAll('s', e.target.value)} required /></Field>
            <Field label="끝"><TimeInput className="input" value={first.e} onChange={(e) => setAll('e', e.target.value)} required /></Field>
          </div>
        )}
        <div className="grid-2">
          <Field label="분류">
            <select className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              {CATEGORIES.filter((c) => c !== '휴강').map((c) => <option key={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="장소"><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} maxLength={180} /></Field>
        </div>
        {mode === 'all' && (
          <div className="grid-2">
            <Field label="적용 시작"><DateInput className="input" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} /></Field>
            <Field label="적용 끝"><DateInput className="input" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
          </div>
        )}
      </form>
    </Dialog>
  );
}

/* One-off weekly changes ----------------------------------------------------------- */
function ChangesList() {
  const [from, setFrom] = useState(() => viewWeekOf(todayKST()));
  const to = addDays(from, 13);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['changes', from, 'list'], queryFn: () => get<WeekChange[]>(`/api/weekly-schedule?from=${from}&to=${to}`) });
  const [open, setOpen] = useState<Partial<WeekChange> | null>(null);
  return (
    <div className="stack">
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <div className="row">
          <button className="icon-btn" onClick={() => setFrom(addDays(from, -7))} aria-label="이전 주"><ChevronLeft /></button>
          <span className="strong num">{shortDate(from)} – {shortDate(to)}</span>
          <button className="icon-btn" onClick={() => setFrom(addDays(from, 7))} aria-label="다음 주"><ChevronRight /></button>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => setOpen({ date: todayKST(), category: '학교' })}><Plus /> 바뀐 일정 추가</button>
      </div>
      <p className="muted small">시간표가 바뀐 날, 행사, 출장처럼 이번 주에만 있는 일정이에요. 분류를 ‘휴강’으로 하면 겹치는 수업이 빠지고 빈 시간이 돼요.</p>
      <div className="panel panel-flush">
        {isLoading ? <div className="panel-pad"><Skeleton h={80} /></div> : error && !data ? (
          <LoadError title="시간표 변동을 불러오지 못했어요" error={error} onRetry={() => void refetch()} />
        ) : !data?.length ? (
          <Empty icon={<CalendarPlus />} title="2주 안에 변동 사항이 없어요" />
        ) : (
          <div className="list">
            {data.map((c) => (
              <button key={c.id} className="list-row" onClick={() => setOpen(c)}>
                <span className={`badge ${c.category === '휴강' ? 'badge-warn' : ''}`}>{c.category}</span>
                <div className="grow">
                  <div className="title">{c.title}</div>
                  <div className="meta num">{longDate(c.date)} {c.start_time ? `${c.start_time}–${c.end_time}` : '종일'} {c.location}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
      {open && <ChangeDialog change={open} onClose={() => setOpen(null)} />}
      <OverridesList />
    </div>
  );
}

function ChangeDialog({ change, onClose }: { change: Partial<WeekChange>; onClose: () => void }) {
  const [f, setF] = useState({ title: '', date: todayKST(), category: '학교', start_time: '', end_time: '', location: '', ...change });
  const run = useAction();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  const done = async () => {
    await qc.invalidateQueries({ queryKey: ['changes'] });
    await invalidate();
    onClose();
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    const body = { title: f.title, date: f.date, category: f.category, start_time: f.start_time, end_time: f.end_time, location: f.location };
    if (await run(() => (change.id ? patch(`/api/weekly-schedule/${change.id}`, body) : post('/api/weekly-schedule', body)), '저장했어요.')) done();
  }
  return (
    <Dialog
      title={change.id ? '바뀐 일정 편집' : '바뀐 일정 추가'}
      onClose={onClose}
      footer={
        <>
          {change.id && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => (await confirm({ title: '삭제할까요?', confirm: '삭제', danger: true })) && (await run(() => del(`/api/weekly-schedule/${change.id}`), '삭제했어요.')) && done()}><Trash2 /> 삭제</button>}
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" form="change-form">저장</button>
        </>
      }
    >
      <form id="change-form" className="stack" onSubmit={save}>
        <Field label="내용"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={180} /></Field>
        <div className="grid-2">
          <Field label="날짜"><DateInput className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field>
          <Field label="분류">
            <select className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </Field>
        </div>
        <div className="grid-3">
          <Field label="시작" hint="비우면 종일"><TimeInput className="input" value={f.start_time} onChange={(e) => setF({ ...f, start_time: e.target.value })} /></Field>
          <Field label="끝"><TimeInput className="input" value={f.end_time} onChange={(e) => setF({ ...f, end_time: e.target.value })} /></Field>
          <Field label="장소"><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
        </div>
      </form>
    </Dialog>
  );
}


/* Timetable overrides: the lessons of a day (or some periods) replaced by a label ------------------ */
type Override = { id: string; date: string; periods: number[] | null; label: string };

function OverridesList() {
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  const run = useAction();
  const { data } = useQuery({ queryKey: ['overrides'], queryFn: () => get<Override[]>('/api/timetable-overrides') });
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ date: todayKST(), periods: '', label: '기말고사' });
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['overrides'] });
    await qc.invalidateQueries({ queryKey: ['timetable-changes'] });
    await invalidate();
  };
  async function add(e: FormEvent) {
    e.preventDefault();
    const periods = f.periods.split(/[^0-9]+/).filter(Boolean).map(Number);
    if (await run(() => post('/api/timetable-overrides', { date: f.date, periods, label: f.label }), '시간표에 반영했어요.')) {
      setAdding(false);
      await refresh();
    }
  }
  return (
    <div className="stack" style={{ marginTop: 24 }}>
      <div className="between">
        <h3>시간표 덮어쓰기</h3>
        <button className="btn btn-sm" onClick={() => setAdding(true)}><Plus /> 추가</button>
      </div>
      <p className="muted small">기말고사처럼 하루 전체가, 또는 동아리처럼 몇 교시만 다른 이름으로 바뀌는 날이에요. 나이스·컴시간에 아직 안 올라온 시간표를 직접 넣을 때 써요.</p>
      <div className="panel panel-flush">
        {!data?.length ? <Empty icon={<CalendarPlus />} title="덮어쓴 날이 없어요" /> : (
          <div className="list">
            {data.map((o) => (
              <div key={o.id} className="list-row">
                <span className="badge">{o.label}</span>
                <div className="grow"><div className="title">{longDate(o.date)}</div><div className="meta">{o.periods?.length ? `${o.periods.join('·')}교시` : '하루 전체'}</div></div>
                <button className="icon-btn" aria-label="삭제" onClick={async () => (await run(() => del(`/api/timetable-overrides/${o.id}`), '지웠어요.')) && refresh()}><Trash2 /></button>
              </div>
            ))}
          </div>
        )}
      </div>
      {adding && (
        <Dialog title="시간표 덮어쓰기" onClose={() => setAdding(false)} footer={<><button type="button" className="btn" onClick={() => setAdding(false)}>취소</button><button className="btn btn-primary" form="override-form">저장</button></>}>
          <form id="override-form" className="stack" onSubmit={add}>
            <div className="grid-2">
              <Field label="날짜"><DateInput className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field>
              <Field label="이름"><input className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} required maxLength={40} /></Field>
            </div>
            <Field label="교시"><input className="input" value={f.periods} onChange={(e) => setF({ ...f, periods: e.target.value })} placeholder="전체" /></Field>
          </form>
        </Dialog>
      )}
    </div>
  );
}

