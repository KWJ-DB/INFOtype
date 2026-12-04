import { parseQuick } from '../lib/quickparse';
import { useRef, useState, type FormEvent, type PointerEvent as RPointerEvent } from 'react';
import { isTouch } from '../lib/device';
import { createPortal } from 'react-dom';
import { useSheetDrag } from '../lib/gestures';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Clock, Flag, Link2, ListChecks, Pin, Play, Plus, Repeat, RotateCcw, Trash2, X } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { addDays, dayClosed, diffDays, durationLabel, shortDate, todayKST, nowMinutesKST } from '../lib/format';
import type { Recurrence, Task } from '../lib/types';
import { startStudy } from './StudyTimer';
import { Dialog, DurationInput, Field, useAction, useConfirm, useToast } from './ui';
import { DateInput, TimeInput } from './DateTimeInput';
import { publishAnimation } from '../lib/animations';

/** Keep every visible copy of a task in sync immediately, including cached week/planner blocks. */
function patchTaskDone(value: unknown, id: string, completed: boolean): unknown {
  if (Array.isArray(value)) return value.map((item) => patchTaskDone(item, id, completed));
  if (!value || typeof value !== 'object') return value;
  const item = value as Record<string, unknown>;
  const next: Record<string, unknown> = { ...item };
  if (String(item.id ?? '') === id && 'completed' in item) next.completed = completed;
  for (const [key, child] of Object.entries(item)) {
    if (child && typeof child === 'object') next[key] = patchTaskDone(child, id, completed);
  }
  return next;
}
function updateTaskCache(qc: ReturnType<typeof useQueryClient>, id: string, completed: boolean) {
  for (const query of qc.getQueryCache().getAll()) {
    if (['tasks', 'week', 'dashboard', 'planner', 'project', 'assessment'].includes(String(query.queryKey[0]))) {
      qc.setQueryData(query.queryKey, (old: unknown) => patchTaskDone(old, id, completed));
    }
  }
}

/** Invalidate every query that can show tasks or time. */
export function useInvalidateTime() {
  const qc = useQueryClient();
  // Refreshing the lists happens in the background: a save closes its dialog right away instead of waiting for the big week view to reload.
  return () => {
    // Task completion already patches dashboard/project/assessment caches above.
    // Only reload task-bearing collections and the completion history; avoid refetching
    // unrelated materials and assessment data on every kiosk checkbox tap.
    void Promise.all(['tasks', 'week', 'planner', 'task-checks'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    return Promise.resolve();
  };
}

/** Ticks a calendar task block done or undone in place, without opening it. */
export function useToggleTask() {
  const invalidate = useInvalidateTime();
  const qc = useQueryClient();
  const toast = useToast();
  return async (b: { id: string; completed?: boolean }) => {
    const next = !b.completed;
    updateTaskCache(qc, b.id, next);
    try {
      const r = await patch<Task>(`/api/tasks/${b.id}`, { completed: next });
      updateTaskCache(qc, b.id, next);
      await invalidate();
      if (!b.completed) publishAnimation(r.title, 'done');
    } catch (e) {
      updateTaskCache(qc, b.id, Boolean(b.completed));
      toast((e as Error).message || '바꾸지 못했어요.');
    }
  };
}

export type TaskCheck = { id: string; task_id: string | null; title: string; date: string; start_time: string | null; end_time: string | null; result: 'done' | 'missed' | 'moved' | 'late'; note: string };
/** What happened at each planned time (the last two weeks), shared by every row. */
export function useTaskChecks() {
  return useQuery({ queryKey: ['task-checks'], queryFn: () => get<TaskCheck[]>('/api/tasks/checks'), staleTime: 60_000 });
}
/** The open tasks a task waits for. */
export function useWaiting(task: Task) {
  const qc = useQueryClient();
  if (!task.after_ids?.length || task.completed) return [];
  const all = qc.getQueriesData<Task[]>({ queryKey: ['tasks'] }).flatMap(([, d]) => (Array.isArray(d) ? d : []));
  const seen = new Set<string>();
  return all.filter((t) => task.after_ids!.includes(t.id) && !t.completed && !seen.has(t.id) && seen.add(t.id));
}

export function TaskRow({ task, onOpen, showDate }: { task: Task; onOpen: (t: Task) => void; showDate?: boolean }) {
  const invalidate = useInvalidateTime();
  const checks = useTaskChecks();
  const misses = (checks.data ?? []).filter((c) => c.task_id === task.id && c.result === 'missed');
  const waiting = useWaiting(task);
  const toast = useToast();
  const qc = useQueryClient();
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const done = optimistic ?? task.completed;
  const today = todayKST();
  const nowMinutes = nowMinutesKST();
  const overdue = !done && task.due_date < today;
  const daysLeft = diffDays(today, task.deadline || task.due_date);
  const displayTitle = task.title.replace(/\\s*\\((?:남은\\s*\\d+분|\\d+\\/\\d+)\\)\\s*$/, '');
  const taskCountdown = done ? '완료' : daysLeft < 0
    ? `기한 ${Math.abs(daysLeft)}일 초과`
    : daysLeft > 0 ? `마감까지 ${daysLeft}일`
    : task.start_time
      ? (() => {
          const [h, m] = task.start_time!.split(':').map(Number);
          const start = h * 60 + m;
          const end = start + (task.duration_minutes || 30);
          if (nowMinutes < start) return '시작 전';
          if (nowMinutes < end) return '진행 중';
          return '오늘 일정 종료';
        })()
      : '오늘 마감';
  // not done by its set time (or by its deadline; without a time, by 23:45 of that day)
  const missed = !done && (misses.length > 0 || daysLeft < 0 || taskCountdown === '오늘 일정 종료' || (!task.start_time && dayClosed(task.deadline || task.due_date)));
  const taskProgress = !done && daysLeft === 0 && task.start_time
    ? (() => {
        const [h, m] = task.start_time!.split(':').map(Number);
        const start = h * 60 + m;
        return Math.min(100, Math.max(0, ((nowMinutes - start) / Math.max(1, task.duration_minutes || 30)) * 100));
      })()
    : null;
  const subs = task.subtasks ?? [];
  async function toggle() {
    const next = !done;
    setOptimistic(next);
    updateTaskCache(qc, task.id, next);
    try {
      const r = await patch<Task & { next?: Task }>(`/api/tasks/${task.id}`, { completed: next });
      updateTaskCache(qc, task.id, next);
      await invalidate();
      if (!done) {
        publishAnimation(r.title, 'done');
        toast(r.next ? `완료! 다음은 ${shortDate(r.next.due_date)}에 다시 나와요.` : '완료했어요.', 'ok', {
          label: '되돌리기',
          run: async () => {
            await patch(`/api/tasks/${task.id}`, { completed: false });
            updateTaskCache(qc, task.id, false);
            invalidate();
          },
        });
      }
    } catch (error) {
      updateTaskCache(qc, task.id, done);
      toast((error as Error).message, 'error');
    } finally {
      setOptimistic(null);
    }
  }
  // 밀어서 완료 (폰): 오른쪽으로 밀면 체크/되돌리기. 세로 스크롤은 그대로, 짧게 밀면 제자리로.
  const [sx, setSx] = useState(0);
  const sxRef = useRef(0);
  const swipe = useRef<{ x: number; y: number; id: number; active: boolean } | null>(null);
  const suppressClick = useRef(false);
  const setSwipe = (v: number) => { sxRef.current = v; setSx(v); };
  // 길게 누르기: 0.5초 그대로 누르고 있으면 빠른 메뉴(미루기·삭제)
  const [menu, setMenu] = useState(false);
  const press = useRef<number | null>(null);
  const clearPress = () => { if (press.current) { clearTimeout(press.current); press.current = null; } };
  const onPointerDown = (e: RPointerEvent) => {
    if (e.pointerType !== 'touch') return;
    swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId, active: false };
    clearPress();
    press.current = window.setTimeout(() => {
      press.current = null;
      if (swipe.current?.active) return;
      swipe.current = null;
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 500);
      navigator.vibrate?.(12);
      setMenu(true);
    }, 500);
  };
  const onPointerMove = (e: RPointerEvent) => {
    const st = swipe.current;
    if (!st || st.id !== e.pointerId) return;
    const dx = e.clientX - st.x;
    const dy = e.clientY - st.y;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearPress();
    if (!st.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe.current = null; return; }
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.3) st.active = true;
      else return;
    }
    setSwipe(dx > 0 ? Math.min(140, dx - 12) : Math.max(-150, dx + 12));
  };
  const endSwipe = (commit: boolean) => {
    clearPress();
    const st = swipe.current;
    swipe.current = null;
    if (!st?.active) return;
    const go = commit && sxRef.current > 76;
    const drop = commit && sxRef.current < -96;
    suppressClick.current = true;
    setTimeout(() => { suppressClick.current = false; }, 350);
    if (drop) { navigator.vibrate?.(20); setSwipe(-480); void swipeDelete(); return; }
    setSwipe(0);
    if (go) { navigator.vibrate?.(15); void toggle(); }
  };
  // 밀어서 삭제 (왼쪽): 바로 지우고, 스낵바의 되돌리기로 같은 내용 그대로 다시 만들어요.
  async function postponeTomorrow() {
    setMenu(false);
    const next = addDays(todayKST() > (task.due_date ?? '') ? todayKST() : (task.due_date as string), 1);
    try {
      await patch(`/api/tasks/${task.id}`, { due_date: next, start_time: null });
      await invalidate();
      toast(`${shortDate(next)}로 미뤘어요.`);
    } catch (error) { toast((error as Error).message, 'error'); }
  }
  async function swipeDelete() {
    try {
      await del(`/api/tasks/${task.id}`);
      await invalidate();
      const { id: _id, created_at: _c, updated_at: _u, next: _n, ...rest } = task as Task & { created_at?: string; updated_at?: string; next?: unknown };
      toast('할 일을 삭제했어요.', 'ok', {
        label: '되돌리기',
        run: async () => { await post('/api/tasks', rest); invalidate(); },
      });
    } catch (error) {
      setSwipe(0);
      toast((error as Error).message, 'error');
    }
  }
  const sp = Math.min(1, Math.max(0, sx) / 76);
  const dp = Math.min(1, Math.max(0, -sx) / 96);
  return (
    <div
      className={`task ${done ? 'done' : ''} ${sx !== 0 ? 'is-swiping' : ''} ${sx < 0 ? 'is-swiping-left' : ''} ${sx <= -480 ? 'is-gone' : ''}`}
      style={sx !== 0 ? ({ '--sx': `${sx}px`, '--sp': sx > 0 ? sp : dp } as React.CSSProperties) : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => endSwipe(true)}
      onPointerCancel={() => endSwipe(false)}
      onClickCapture={(e) => { if (suppressClick.current) { e.stopPropagation(); e.preventDefault(); } }}
    >
      {menu && createPortal(
        <QuickSheet label={`${displayTitle} 메뉴`} onClose={() => setMenu(false)}>
            <b className="quick-sheet__title">{displayTitle}</b>
            <button onClick={() => { setMenu(false); void toggle(); }}>{done ? <RotateCcw size={18} /> : <Check size={18} />}{done ? '완료 취소' : '완료'}</button>
            <button onClick={postponeTomorrow}><Clock size={18} />내일로 미루기</button>
            <button onClick={() => { setMenu(false); onOpen(task); }}><ListChecks size={18} />자세히 보기</button>
            <button className="is-danger" onClick={() => { setMenu(false); setSwipe(-480); void swipeDelete(); }}><Trash2 size={18} />삭제</button>
            <button className="is-cancel" onClick={() => setMenu(false)}>닫기</button>
        </QuickSheet>,
        document.body,
      )}
      {sx < 0 && <span className={`task-swipe-hint is-delete ${dp >= 1 ? 'is-ready' : ''}`} aria-hidden><Trash2 size={16} strokeWidth={2.4} /></span>}
      {sx > 0 && <span className={`task-swipe-hint ${done ? 'is-undo' : ''} ${sp >= 1 ? 'is-ready' : ''}`} aria-hidden>{done ? <RotateCcw size={16} strokeWidth={2.6} /> : <Check size={16} strokeWidth={3} />}</span>}
      <button
        className={`task-check ${task.priority === 'high' && !done ? 'high' : ''}${missed ? ' is-miss' : ''}`}
        role="checkbox"
        aria-checked={done}
        aria-label={`${displayTitle} ${done ? '완료 취소' : '완료'}`}
        onClick={toggle}
      >
        {done ? <Check strokeWidth={3} /> : missed ? <X strokeWidth={3} /> : null}
      </button>
      <button className="task-main" onClick={() => onOpen(task)}>
        <span className="task-title">{displayTitle}{task.vocab_book_id && task.material_range && !task.title.includes(task.material_range) ? ` · ${task.material_range}` : ''}</span>
        <span className="task-meta">
          {waiting.length > 0 && <span className="task-wait">먼저 {waiting.map((w) => w.title).join(', ')}</span>}
          <span className={`task-countdown ${!done && daysLeft < 0 ? 'overdue' : done ? 'complete' : ''}`}>{taskCountdown}</span>
          {taskProgress !== null && taskProgress > 0 && taskProgress < 100 && <span className="task-countdown-track"><i style={{ width: `${taskProgress}%` }} /></span>}
          {showDate && !overdue && <span>{shortDate(task.due_date)}</span>}
          {task.start_time && (
            <span className="row" style={{ gap: 4 }}>
              {task.fixed ? <Pin size={12} aria-label="시간 고정" /> : <Clock size={12} />}
              {task.start_time}
            </span>
          )}
          <span>{task.all_day ? '하루 종일' : durationLabel(task.duration_minutes)}</span>
          {task.deadline && task.deadline !== task.due_date && <span className="warn-text">마감 {shortDate(task.deadline)}</span>}
          {task.priority === 'high' && (
            <span className="row danger-text" style={{ gap: 3 }}>
              <Flag size={12} /> 중요
            </span>
          )}
          {task.material_range && !task.vocab_book_id && !task.title.includes(task.material_range) && <span className="task-material-range">범위 {task.material_range}</span>}
          {task.recurrence && <span className="row" style={{ gap: 3 }}><Repeat size={12} />{RECURRENCE_LABEL[task.recurrence]}</span>}
          {subs.length > 0 && <span className="row" style={{ gap: 3 }}><ListChecks size={12} />{subs.filter((s) => s.done).length}/{subs.length}</span>}
          {(task.project_id || task.assessment_id) && <Link2 size={12} />}
        </span>
      </button>
      {subs.length > 0 && (
        <div className="task-subchecks" aria-label={`${task.title} 세부 체크리스트`}>
          {subs.map((sub, index) => (
            <button
              key={index}
              type="button"
              className={`task-subcheck ${sub.done ? 'is-done' : ''}`}
              aria-pressed={sub.done}
              onClick={async () => {
                const next = subs.map((item, i) => i === index ? { ...item, done: !item.done } : item);
                try {
                  await patch<Task>(`/api/tasks/${task.id}`, { subtasks: next });
                  await invalidate();
                } catch (error) {
                  toast((error as Error).message || '세부 항목을 저장하지 못했어요.', 'error');
                }
              }}
            >
              <span className="task-subcheck-box">{sub.done && <Check size={11} strokeWidth={2.6} />}</span>
              <span>{sub.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 먼저 할 일: open tasks of the coming days this one waits for, and (shown) the ones that wait for this one. */
function OrderPicker({ task, value, onChange, date }: { task: Task | null; value: string[]; onChange: (v: string[]) => void; date: string }) {
  const from = addDays(date < todayKST() ? date : todayKST(), -1);
  const { data } = useQuery({ queryKey: ['tasks', 'order', from], queryFn: () => get<Task[]>(`/api/tasks?from=${from}&to=${addDays(from, 14)}&open=1`) });
  const options = (data ?? []).filter((t) => t.id !== task?.id && !t.completed && !(t.after_ids ?? []).includes(task?.id ?? '-'));
  const after = (data ?? []).filter((t) => task && (t.after_ids ?? []).includes(task.id));
  const [open, setOpen] = useState(value.length > 0);
  if (!options.length && !value.length && !after.length) return null;
  return (
    <div className="field">
      <span className="label">순서</span>
      {after.length > 0 && <p className="small muted">다음에 할 일 · {after.map((t) => t.title).join(', ')}</p>}
      {!open ? (
        <button type="button" className="btn btn-sm" style={{ justifySelf: 'start' }} onClick={() => setOpen(true)}><Plus size={14} /> 먼저 할 일</button>
      ) : (
        <div className="list" style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 12 }}>
          {options.map((t) => (
            <label key={t.id} className="list-row" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={value.includes(t.id)} onChange={() => onChange(value.includes(t.id) ? value.filter((x) => x !== t.id) : [...value, t.id])} />
              <span className="grow">{t.title}<br /><span className="small muted">{shortDate(t.due_date)}{t.start_time ? ` · ${t.start_time}` : ''}</span></span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export const RECURRENCE_LABEL: Record<Recurrence, string> = { daily: '매일', weekdays: '평일', weekly: '매주', monthly: '매달' };

type Draft = Partial<Task> & { title: string };

/** A task without a time goes into the earliest free time before its deadline (whole if it fits, otherwise in pieces). */
export async function placeTask(id: string, deadline: string | null | undefined) {
  const today = todayKST();
  const end = deadline && deadline > today ? deadline : today;
  const cap = addDays(today, 31);
  return post<{ placed: { date: string; start_time: string; minutes: number; parts: number }[]; message: string }>('/api/tasks/auto-place', { from: today, to: end > cap ? cap : end, ids: [id] });
}

export function TaskDialog({ task, preset, onClose }: { task?: Task | null; preset?: Partial<Task>; onClose: () => void }) {
  const invalidate = useInvalidateTime();
  const run = useAction();
  const confirm = useConfirm();
  const toast = useToast();
  const { data: materialOptions } = useQuery({ queryKey: ['materials', 'task-link-options'], queryFn: () => get<{ id: string; title: string; kind: string; pages_total?: number | null }[]>('/api/materials') });
  const linkableMaterials = materialOptions ?? [];
  const [d, setD] = useState<Draft>({
    title: '',
    description: '',
    due_date: todayKST(),
    start_time: null,
    duration_minutes: 30,
    priority: 'normal',
    category: '할 일',
    ...preset,
    ...task,
  });
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const linkedBookIds = d.material_ids ?? (d.material_id ? [d.material_id] : []);
  const selectedMaterials = linkableMaterials.filter((m) => linkedBookIds.includes(m.id));
  const selectedPageMaterial = selectedMaterials.find((m) => m.kind === 'book' || (m.kind === 'print' && (m.pages_total ?? 0) > 1));
  const toggleBook = (id: string) => {
    const next = linkedBookIds.includes(id) ? linkedBookIds.filter((x) => x !== id) : [...linkedBookIds, id];
    set('material_ids', next);
    set('material_id', next[0] ?? null);
    if (!next.length) { set('material_page_from', null); set('material_page_to', null); set('material_range', ''); }
    else if (!d.material_page_from) set('material_page_from', 1);
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (selectedPageMaterial && (d.material_page_from != null) !== (d.material_page_to != null)) {
      toast('자료의 시작 쪽과 끝 쪽을 모두 입력하거나 둘 다 비워 주세요.', 'error');
      return;
    }
    const body = {
      title: d.title,
      description: d.description ?? '',
      due_date: d.due_date,
      start_time: d.start_time || null,
      duration_minutes: Number(d.duration_minutes) || 30,
      priority: d.priority,
      category: d.category || '할 일',
      project_id: d.project_id ?? null,
      assessment_id: d.assessment_id ?? null,
      material_id: linkedBookIds[0] ?? null,
      material_ids: linkedBookIds,
      material_page_from: selectedPageMaterial && d.material_page_from != null && d.material_page_to != null ? d.material_page_from : null,
      material_page_to: selectedPageMaterial && d.material_page_from != null && d.material_page_to != null ? d.material_page_to : null,
      material_range: linkedBookIds.length ? (d.material_range ?? '').trim() : '',
      deadline: d.deadline ?? null,
      recurrence: d.recurrence ?? null,
      subtasks: (d.subtasks ?? []).filter((s) => s.title.trim()),
      all_day: Boolean(d.all_day),
      fixed: Boolean(d.fixed && d.start_time && !d.all_day),
      after_ids: d.after_ids ?? [],
    };
    if (body.all_day) body.start_time = null;
    if (!task && !body.all_day && !body.start_time && !body.deadline) {
      toast('언제까지 해야 하는지 마감일을 넣어 주세요. 그 전에 빈 시간에 넣어 드려요.', 'error');
      return;
    }
    const ok = await run(() => (task ? patch<Task>(`/api/tasks/${task.id}`, body) : post<Task>('/api/tasks', body)));
    if (ok) {
      // A new task without a time goes straight into free time before its deadline.
      if (!task && !body.start_time && !body.all_day) {
        const r = await run(() => placeTask(ok.id, body.deadline));
        toast(r?.placed.length ? `${shortDate(r.placed[0].date)} ${r.placed[0].start_time}${r.placed[0].parts > 1 ? ` 등 ${r.placed[0].parts}번에 나눠` : '에'} 넣었어요.` : '마감 전에 빈 시간이 없어 날짜만 정해 뒀어요.');
      } else toast(task ? '저장했어요.' : '할 일을 추가했어요.');
      await invalidate();
      onClose();
    }
  }
  async function remove() {
    if (!task || !(await confirm({ title: '할 일을 삭제할까요?', body: task.title, confirm: '삭제', danger: true }))) return;
    if (await run(() => del(`/api/tasks/${task.id}`), '삭제했어요.')) {
      await invalidate();
      onClose();
    }
  }

  /** 미루기: 30 minutes later the same day, or to tomorrow (its time is cleared so it is placed again). */
  async function postpone(by: number | 'tomorrow') {
    if (!task) return;
    let body: Partial<Task>;
    let message: string;
    if (by === 'tomorrow') {
      const next = addDays(todayKST() > (task.due_date ?? '') ? todayKST() : (task.due_date as string), 1);
      body = { due_date: next, start_time: null };
      message = `${shortDate(next)}로 미뤘어요.`;
    } else {
      const [h, m] = String(task.start_time).split(':').map(Number);
      const t = Math.min(h * 60 + m + by, 23 * 60 + 50);
      body = { start_time: `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` };
      message = `${body.start_time}로 미뤘어요.`;
    }
    if (await run(() => patch(`/api/tasks/${task.id}`, body), message)) {
      invalidate();
      onClose();
    }
  }

  return (
    <Dialog
      title={task ? '할 일 편집' : '새 할 일'}
      onClose={onClose}
      footer={
        <>
          {task && (
            <button type="button" className="btn btn-danger" onClick={remove} style={{ marginRight: 'auto' }}>
              <Trash2 /> 삭제
            </button>
          )}
          {task && !task.completed && task.start_time && (
            <button type="button" className="btn" onClick={() => postpone(30)}>30분 미루기</button>
          )}
          {task && !task.completed && (
            <button type="button" className="btn" onClick={() => postpone('tomorrow')}>내일로</button>
          )}
          {task && !task.completed && (
            <button type="button" className="btn" onClick={() => { startStudy(task.category && !['할 일', '숙제', '개인'].includes(task.category) ? task.category : '', task.title, task.id, task.material_id ?? null, task.vocab_book_id ?? null); onClose(); }}><Play size={16} /> 공부 시작</button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            <ArrowLeft size={16} /> 이전으로
          </button>
          <button className="btn btn-primary" form="task-form">
            {task ? '저장' : '추가'}
          </button>
        </>
      }
    >
      <form id="task-form" className="stack" onSubmit={save}>
        <Field label="할 일">
          <input className="input" value={d.title} onChange={(e) => set('title', e.target.value)} required maxLength={220} autoFocus={!isTouch} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={Boolean(d.all_day)} onChange={(e) => set('all_day', e.target.checked)} /> 하루 종일 하는 일 (시간에 넣지 않고 그날 위에 표시)
        </label>
        {d.all_day ? (
          <div className="grid-2">
            <Field label="날짜">
              <DateInput className="input" value={d.due_date ?? ''} onChange={(e) => set('due_date', e.target.value)} required />
            </Field>
            <Field label="중요도">
              <select className="select" value={d.priority} onChange={(e) => set('priority', e.target.value as Task['priority'])}>
                <option value="high">중요</option>
                <option value="normal">보통</option>
                <option value="low">낮음</option>
              </select>
            </Field>
          </div>
        ) : (
        <>
        <div className="grid-3">
          <Field label="마감일" hint={task ? '이 날까지 끝내요.' : '꼭 넣어 주세요. 그 전에 빈 시간에 넣어 드려요.'}>
            <DateInput className="input" value={d.deadline ?? ''} onChange={(e) => set('deadline', e.target.value || null)} required={!task && !d.start_time} />
          </Field>
          <Field label="걸리는 시간">
            <DurationInput value={d.duration_minutes ?? 30} onChange={(m) => set('duration_minutes', m)} />
          </Field>
          <Field label="중요도">
            <select className="select" value={d.priority} onChange={(e) => set('priority', e.target.value as Task['priority'])}>
              <option value="high">중요</option>
              <option value="normal">보통</option>
              <option value="low">낮음</option>
            </select>
          </Field>
        </div>
        <div className="grid-2">
          <Field label="할 날 (선택)" hint="비워 두면 알아서 정해요.">
            <DateInput className="input" value={d.due_date ?? ''} onChange={(e) => set('due_date', e.target.value)} required />
          </Field>
          <Field label="시작 시간 (선택)">
            <TimeInput className="input" value={d.start_time ?? ''} onChange={(e) => set('start_time', e.target.value || null)} />
          </Field>
        </div>
        {d.start_time ? (
          <label className="check">
            <input type="checkbox" checked={Boolean(d.fixed)} onChange={(e) => set('fixed', e.target.checked)} /> 시간 고정
          </label>
        ) : null}
        </>
        )}
        <OrderPicker task={task ?? null} value={d.after_ids ?? []} onChange={(v) => set('after_ids', v)} date={d.due_date ?? todayKST()} />
        <div className="stack-sm">
          <div className="field">
            <span className="label">자료함 자료 연결</span>
            {linkableMaterials.length ? (
              <div className="list" style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 12 }}>
                {linkableMaterials.map((material) => (
                  <label key={material.id} className="list-row" style={{ cursor: 'pointer' }}>
                    <input type="checkbox" checked={linkedBookIds.includes(material.id)} onChange={() => toggleBook(material.id)} />
                    <span className="grow"><span className="small muted">{material.kind === 'book' ? '책' : material.kind === 'print' ? '프린트' : '기타'}</span><br />{material.title}</span>
                    {linkedBookIds.includes(material.id) && <span className="small muted">연결됨</span>}
                  </label>
                ))}
              </div>
            ) : <p className="small muted">자료함에 등록된 자료가 없어요.</p>}
            {!!linkedBookIds.length && <p className="small muted">선택한 자료 {linkedBookIds.length}개가 연결돼요.</p>}
          </div>
          {!!selectedPageMaterial && <>
            <div className="grid-2">
              <Field label="시작 쪽"><input className="input" type="number" min={0} max={5000} value={d.material_page_from ?? ''} onChange={(e) => set('material_page_from', e.target.value === '' ? null : Number(e.target.value))} /></Field>
              <Field label="끝 쪽"><input className="input" type="number" min={0} max={5000} value={d.material_page_to ?? ''} onChange={(e) => set('material_page_to', e.target.value === '' ? null : Number(e.target.value))} /></Field>
            </div>
            <Field label="범위 / 단원 (선택)">
              <input className="input" value={d.material_range ?? ''} onChange={(e) => set('material_range', e.target.value)} maxLength={120} />
            </Field>
          </>}
        </div>
        <div className="grid-2">
          <Field label="반복">
            <select className="select" value={d.recurrence ?? ''} onChange={(e) => set('recurrence', (e.target.value || null) as Recurrence | null)}>
              <option value="">반복 안 함</option>
              {Object.entries(RECURRENCE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>
        <div className="stack-sm">
          <span className="label">체크리스트</span>
          {(d.subtasks ?? []).map((s, i) => (
            <div key={i} className="row">
              <input type="checkbox" checked={s.done} onChange={(e) => set('subtasks', (d.subtasks ?? []).map((x, j) => (j === i ? { ...x, done: e.target.checked } : x)))} aria-label="완료" style={{ width: 18, height: 18, accentColor: 'var(--ink)' }} />
              <input className="input input-sm grow" value={s.title} onChange={(e) => set('subtasks', (d.subtasks ?? []).map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} placeholder="세부 항목" maxLength={200}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); set('subtasks', [...(d.subtasks ?? []), { title: '', done: false }]); } }} />
              <button type="button" className="icon-btn sm" onClick={() => set('subtasks', (d.subtasks ?? []).filter((_, j) => j !== i))} aria-label="항목 삭제"><X /></button>
            </div>
          ))}
          <button type="button" className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={() => set('subtasks', [...(d.subtasks ?? []), { title: '', done: false }])}><Plus /> 항목 추가</button>
        </div>
        <Field label="메모">
          <textarea className="textarea" value={d.description ?? ''} onChange={(e) => set('description', e.target.value)} rows={3} />
        </Field>
      </form>
    </Dialog>
  );
}

/** Inline "type and press enter" adder. */
/** 마감 빠른 칩: 오늘 · 내일 · 모레 · 이번 주(금, 지났으면 다음 주 금). */
function deadlineChips() {
  const t = todayKST();
  const wd = new Date(`${t}T00:00:00+09:00`).getDay();
  const fri = addDays(t, ((5 - wd + 7) % 7) || 7);
  return [
    { label: '오늘', date: t },
    { label: '내일', date: addDays(t, 1) },
    { label: '모레', date: addDays(t, 2) },
    { label: wd >= 5 || wd === 0 ? '다음 주 금' : '이번 주 금', date: fri },
  ];
}

export function QuickAdd({ date, extra, placeholder }: { date?: string; extra?: Partial<Task>; placeholder?: string }) {
  const [title, setTitle] = useState('');
  const [deadline, setDeadline] = useState(date ?? '');
  const [minutes, setMinutes] = useState(30);
  const [err, setErr] = useState('');
  const [added, setAdded] = useState(false);
  const busy = useRef(false);
  const invalidate = useInvalidateTime();
  const run = useAction();
  const toast = useToast();
  return (
    <form
      className={`quick-add${title.trim() ? ' has-text' : ''}`}
      onSubmit={async (e) => {
        e.preventDefault();
        const t = parseQuick(title, todayKST()).title;
        if (!t || busy.current) return;
        if (!deadline) {
          setErr(minutes === 0 ? '하루 종일 할 날짜를 넣어 주세요.' : '마감일을 넣어 주세요. 그 전에 빈 시간에 넣어 드려요.');
          (e.currentTarget.querySelector('input[type=date]') as HTMLInputElement | null)?.focus();
          return;
        }
        setErr('');
        busy.current = true;
        setTimeout(() => { busy.current = false; }, 900);
        setTitle('');
        if (minutes === 0) {
          // 하루 종일: on that day, above the timeline, never placed into free time.
          if (await run(() => post<Task>('/api/tasks', { title: t, due_date: deadline, all_day: true, ...extra }))) toast(`${t} → ${shortDate(deadline)} 하루 종일`);
          invalidate();
          return;
        }
        const row = await run(() => post<Task>('/api/tasks', { title: t, due_date: todayKST() > deadline ? deadline : todayKST(), deadline, duration_minutes: minutes, ...extra }));
        if (row) {
          setAdded(true);
          setTimeout(() => setAdded(false), 1400);
          const r = await run(() => placeTask(row.id, deadline));
          if (r?.placed.length) toast(`${t} → ${shortDate(r.placed[0].date)} ${r.placed[0].start_time}${r.placed[0].parts > 1 ? ` 등 ${r.placed[0].parts}번` : ''}`);
          else toast('마감 전에 빈 시간이 없어 시간은 비워 뒀어요.');
        }
        invalidate();
      }}
    >
      <input className="input grow" value={title} onChange={(e) => { setTitle(e.target.value); const p = parseQuick(e.target.value, todayKST()); if (p.date) { setDeadline(p.date); setErr(''); } if (p.minutes) setMinutes(p.minutes); }} placeholder={placeholder ?? '할 일을 입력하고 Enter'} aria-label="빠른 할 일 추가" maxLength={220} />
      <DateInput className={`input quick-date ${err ? 'is-invalid' : ''}`} value={deadline} min={todayKST()} onChange={(e) => { setDeadline(e.target.value); setErr(''); }} aria-label="마감일" title="마감일" />
      <select className="select quick-min" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} aria-label="걸리는 시간">
        {[15, 30, 45, 60, 90, 120, 180, 240].map((m) => <option key={m} value={m}>{durationLabel(m)}</option>)}
        <option value={0}>하루 종일</option>
      </select>
      <button className={`btn quick-add__go ${added ? 'is-added' : ''}`} disabled={!title.trim() && !added}>
        {added ? <Check size={18} strokeWidth={3} aria-label="추가했어요" /> : '추가'}
      </button>
      <div className="quick-chips" role="group" aria-label="마감 빠르게 고르기">
        {deadlineChips().map((c) => (
          <button type="button" key={c.label} className={deadline === c.date ? 'on' : ''} aria-pressed={deadline === c.date} onClick={() => { setDeadline(c.date); setErr(''); }}>
            {c.label}
          </button>
        ))}
        <span className="quick-chips__sep" aria-hidden />
        {[15, 30, 60].map((m) => (
          <button type="button" key={m} className={minutes === m ? 'on' : ''} aria-pressed={minutes === m} onClick={() => setMinutes(m)}>{m === 60 ? '1시간' : `${m}분`}</button>
        ))}
      </div>
      {err && <span className="field-error" role="alert" style={{ flexBasis: '100%', gridColumn: '1 / -1' }}>{err}</span>}
    </form>
  );
}

function QuickSheet({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const card = useRef<HTMLDivElement>(null);
  const dim = useRef<HTMLDivElement>(null);
  useSheetDrag(card, onClose, { dim });
  return (
    <div ref={dim} className="quick-sheet" role="dialog" aria-label={label} onClick={onClose}>
      <div ref={card} className="quick-sheet__card" onClick={(e) => e.stopPropagation()}>
        <span className="sheet-grabber" aria-hidden />
        {children}
      </div>
    </div>
  );
}
