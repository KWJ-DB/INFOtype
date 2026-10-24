import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, CheckSquare, Plus, Sparkles } from 'lucide-react';
import { SplitDialog } from '../components/study';
import { get, post } from '../lib/api';
import { addDays, dday, longDate, todayKST } from '../lib/format';
import type { Task } from '../lib/types';
import { Empty, LoadError, Segmented, Skeleton, useAction } from '../components/ui';
import { QuickAdd, TaskDialog, TaskRow, useInvalidateTime } from '../components/tasks';

type Filter = 'upcoming' | 'week' | 'done' | 'all';

export default function Tasks() {
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('upcoming');
  const [editing, setEditing] = useState<Task | null>(null);
  const [creating, setCreating] = useState(params.get('new') === '1');
  const [splitting, setSplitting] = useState(false);
  const today = todayKST();
  const run = useAction();
  const invalidate = useInvalidateTime();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['tasks', 'all'], queryFn: () => get<Task[]>('/api/tasks') });

  useEffect(() => {
    const focus = params.get('focus');
    if (focus && data) {
      const t = data.find((x) => x.id === focus);
      if (t) setEditing(t);
      setParams({}, { replace: true });
    }
  }, [params, data, setParams]);

  const filtered = useMemo(() => {
    const all = data ?? [];
    switch (filter) {
      case 'upcoming': return all.filter((t) => !t.completed);
      case 'week': return all.filter((t) => t.due_date >= today && t.due_date <= addDays(today, 6));
      case 'done': return all.filter((t) => t.completed).reverse().slice(0, 200);
      default: return all;
    }
  }, [data, filter, today]);

  const groups = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const t of filtered) {
      const key = !t.completed && t.due_date < today ? 'overdue' : t.due_date;
      map.set(key, [...(map.get(key) ?? []), t]);
    }
    return [...map.entries()];
  }, [filtered, today]);

  const unscheduled = (data ?? []).filter((t) => !t.completed && !t.start_time && t.due_date >= today && t.due_date <= addDays(today, 13)).length;

  async function autoPlace() {
    const r = await run(() => post<{ message: string }>('/api/tasks/auto-place', { from: today, to: addDays(today, 13) }));
    if (r) {
      await invalidate();
      run(async () => r, r.message);
    }
  }

  return (
    <div className="page page-narrow tasks-page">
      <div className="page-head">
        <div>
          <h1>할 일</h1>
          <p>{unscheduled ? `시간이 정해지지 않은 할 일 ${unscheduled}개가 2주 안에 있어요.` : '날짜와 걸리는 시간을 적어 두면 빈 시간에 넣어 드려요.'}</p>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setSplitting(true)}><BookOpen /> 분량 나누기</button>
          <button className="btn" onClick={autoPlace} disabled={!unscheduled}><Sparkles /> 빈 시간에 배치</button>
          <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus /> 할 일</button>
        </div>
      </div>
      <Segmented<Filter>
        label="할 일 보기"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'upcoming', label: '남은 일' },
          { value: 'week', label: '이번 7일' },
          { value: 'done', label: '완료' },
          { value: 'all', label: '전체' },
        ]}
      />
      <section className="panel panel-flush">
        <QuickAdd />
        {isLoading ? (
          <div className="panel-pad"><Skeleton h={200} /></div>
        ) : error && !data ? (
          <LoadError title="할 일을 불러오지 못했어요" error={error} onRetry={() => void refetch()} />
        ) : groups.length === 0 ? (
          <Empty icon={<CheckSquare />} title={filter === 'done' ? '완료한 할 일이 없어요' : '할 일이 없어요'}>위 칸에 할 일과 마감일을 적고 Enter를 누르면, 마감 전 빈 시간에 넣어 드려요.</Empty>
        ) : (
          groups.map(([key, tasks]) => (
            <div key={key}>
              <div className={`date-group ${key === today ? 'today' : ''}`}>
                <span className={key === 'overdue' ? 'danger-text' : ''}>{key === 'overdue' ? '밀린 일' : `${longDate(key)}${key === today ? ' · 오늘' : ''}`}</span>
                <span className="faint">{key !== 'overdue' && key !== today && dday(key)}</span>
                {(key === 'overdue' || key === today) && (
                  <button className="btn btn-sm btn-ghost" onClick={async () => {
                    const r = await run(() => post<{ moved: number }>('/api/tasks/postpone', { ids: tasks.filter((t) => !t.completed).map((t) => t.id), to: addDays(today, 1) }), '내일로 미뤘어요.');
                    if (r) invalidate();
                  }}>내일로 미루기</button>
                )}
              </div>
              {tasks.map((t) => <TaskRow key={t.id} task={t} onOpen={setEditing} showDate={key === 'overdue'} />)}
            </div>
          ))
        )}
      </section>
      {(editing || creating) && (
        <TaskDialog
          task={editing}
          onClose={() => {
            setEditing(null);
            setCreating(false);
            if (params.get('new')) setParams({}, { replace: true });
          }}
        />
      )}
      {splitting && <SplitDialog onClose={() => setSplitting(false)} />}
    </div>
  );
}
