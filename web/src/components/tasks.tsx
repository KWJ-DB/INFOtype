import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Clock, Flag, Link2, Trash2 } from 'lucide-react';
import { del, patch, post } from '../lib/api';
import { dday, durationLabel, shortDate, todayKST } from '../lib/format';
import type { Task } from '../lib/types';
import { Dialog, Field, useAction, useConfirm, useToast } from './ui';

/** Invalidate every query that can show tasks or time. */
export function useInvalidateTime() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['tasks', 'week', 'dashboard', 'project', 'assessment', 'assessments', 'plans'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
    );
}

export function TaskRow({ task, onOpen, showDate }: { task: Task; onOpen: (t: Task) => void; showDate?: boolean }) {
  const invalidate = useInvalidateTime();
  const toast = useToast();
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const done = optimistic ?? task.completed;
  const today = todayKST();
  const overdue = !done && task.due_date < today;
  async function toggle() {
    setOptimistic(!done);
    try {
      await patch(`/api/tasks/${task.id}`, { completed: !done });
      await invalidate();
      if (!done) {
        toast('완료했어요.', 'ok', {
          label: '되돌리기',
          run: async () => {
            await patch(`/api/tasks/${task.id}`, { completed: false });
            invalidate();
          },
        });
      }
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setOptimistic(null);
    }
  }
  return (
    <div className={`task ${done ? 'done' : ''}`}>
      <button
        className={`task-check ${task.priority === 'high' && !done ? 'high' : ''}`}
        role="checkbox"
        aria-checked={done}
        aria-label={`${task.title} ${done ? '완료 취소' : '완료'}`}
        onClick={toggle}
      >
        {done && <Check strokeWidth={3} />}
      </button>
      <button className="task-main" onClick={() => onOpen(task)}>
        <span className="task-title">{task.title}</span>
        <span className="task-meta">
          {showDate && <span className={overdue ? 'danger-text' : ''}>{shortDate(task.due_date)} {overdue ? `(${dday(task.due_date)})` : ''}</span>}
          {task.start_time && (
            <span className="row" style={{ gap: 4 }}>
              <Clock size={12} />
              {task.start_time}
            </span>
          )}
          <span>{durationLabel(task.duration_minutes)}</span>
          {task.deadline && task.deadline !== task.due_date && <span className="warn-text">마감 {shortDate(task.deadline)}</span>}
          {task.priority === 'high' && (
            <span className="row danger-text" style={{ gap: 3 }}>
              <Flag size={12} /> 중요
            </span>
          )}
          {task.category && task.category !== '할 일' && <span>{task.category}</span>}
          {(task.project_id || task.assessment_id) && <Link2 size={12} />}
        </span>
      </button>
    </div>
  );
}

type Draft = Partial<Task> & { title: string };

export function TaskDialog({ task, preset, onClose }: { task?: Task | null; preset?: Partial<Task>; onClose: () => void }) {
  const invalidate = useInvalidateTime();
  const run = useAction();
  const confirm = useConfirm();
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

  async function save(e: FormEvent) {
    e.preventDefault();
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
      deadline: d.deadline ?? null,
    };
    const ok = await run(() => (task ? patch(`/api/tasks/${task.id}`, body) : post('/api/tasks', body)), task ? '저장했어요.' : '할 일을 추가했어요.');
    if (ok) {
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
          <button type="button" className="btn" onClick={onClose}>
            취소
          </button>
          <button className="btn btn-primary" form="task-form">
            {task ? '저장' : '추가'}
          </button>
        </>
      }
    >
      <form id="task-form" className="stack" onSubmit={save}>
        <Field label="할 일">
          <input className="input" value={d.title} onChange={(e) => set('title', e.target.value)} required maxLength={220} autoFocus placeholder="예: 2학년 수행평가 채점" />
        </Field>
        <div className="grid-3">
          <Field label="날짜">
            <input className="input" type="date" value={d.due_date ?? ''} onChange={(e) => set('due_date', e.target.value)} required />
          </Field>
          <Field label="시작 시간" hint="비워 두면 빈 시간에 자동 배치할 수 있어요.">
            <input className="input" type="time" value={d.start_time ?? ''} onChange={(e) => set('start_time', e.target.value || null)} />
          </Field>
          <Field label="걸리는 시간">
            <select className="select" value={d.duration_minutes} onChange={(e) => set('duration_minutes', Number(e.target.value))}>
              {[10, 15, 20, 30, 40, 45, 50, 60, 90, 120, 150, 180, 240].map((m) => (
                <option key={m} value={m}>
                  {durationLabel(m)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="grid-2">
          <Field label="중요도">
            <select className="select" value={d.priority} onChange={(e) => set('priority', e.target.value as Task['priority'])}>
              <option value="high">중요</option>
              <option value="normal">보통</option>
              <option value="low">낮음</option>
            </select>
          </Field>
          <Field label="마감일" hint="날짜와 다르면 마감을 따로 표시해요.">
            <input className="input" type="date" value={d.deadline ?? ''} onChange={(e) => set('deadline', e.target.value || null)} />
          </Field>
        </div>
        <Field label="메모">
          <textarea className="textarea" value={d.description ?? ''} onChange={(e) => set('description', e.target.value)} rows={3} />
        </Field>
      </form>
    </Dialog>
  );
}

/** Inline "type and press enter" adder. */
export function QuickAdd({ date, extra, placeholder }: { date?: string; extra?: Partial<Task>; placeholder?: string }) {
  const [title, setTitle] = useState('');
  const invalidate = useInvalidateTime();
  const run = useAction();
  return (
    <form
      className="quick-add"
      onSubmit={async (e) => {
        e.preventDefault();
        const t = title.trim();
        if (!t) return;
        setTitle('');
        await run(() => post('/api/tasks', { title: t, due_date: date ?? todayKST(), ...extra }));
        invalidate();
      }}
    >
      <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={placeholder ?? '할 일을 입력하고 Enter'} aria-label="빠른 할 일 추가" maxLength={220} />
      <button className="btn" disabled={!title.trim()}>
        추가
      </button>
    </form>
  );
}
