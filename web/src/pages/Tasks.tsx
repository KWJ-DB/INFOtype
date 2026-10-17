import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, CheckSquare, Plus, Sparkles, Wand2 } from 'lucide-react';
import { SplitDialog } from '../components/study';
import { get, post } from '../lib/api';
import { addDays, dday, longDate, todayKST } from '../lib/format';
import type { Task } from '../lib/types';
import { Empty, Segmented, Skeleton, useAction } from '../components/ui';
import { QuickAdd, TaskDialog, TaskRow, useInvalidateTime } from '../components/tasks';
import { PlanDialog } from '../components/plans';

type Filter = 'upcoming' | 'week' | 'done' | 'all';

export default function Tasks() {
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('upcoming');
  const [editing, setEditing] = useState<Task | null>(null);
  const [creating, setCreating] = useState(params.get('new') === '1');
  const [planning, setPlanning] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const today = todayKST();
  const run = useAction();
  const invalidate = useInvalidateTime();
  const { data, isLoading } = useQuery({ queryKey: ['tasks', 'all'], queryFn: () => get<Task[]>('/api/tasks') });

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
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <h1>할 일</h1>
          <p>{unscheduled ? `시간이 정해지지 않은 할 일 ${unscheduled}개가 2주 안에 있어요.` : '날짜와 걸리는 시간을 적어 두면 빈 시간에 넣어 드려요.'}</p>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setSplitting(true)}><BookOpen /> 분량 나누기</button>
          <button className="btn" onClick={() => setPlanning(true)}><Wand2 /> 역산 계획</button>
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
        ) : groups.length === 0 ? (
          <Empty icon={<CheckSquare />} title={filter === 'done' ? '완료한 할 일이 없어요' : '할 일이 없어요'}>위 칸에 적고 Enter를 누르면 오늘 할 일로 들어가요.</Empty>
        ) : (
          groups.map(([key, tasks]) => (
            <div key={key}>
              <div className={`date-group ${key === today ? 'today' : ''}`}>
                <span className={key === 'overdue' ? 'danger-text' : ''}>{key === 'overdue' ? '밀린 일' : `${longDate(key)}${key === today ? ' · 오늘' : ''}`}</span>
                <span className="faint">{key !== 'overdue' && key !== today && dday(key)}</span>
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
      {planning && <PlanDialog onClose={() => setPlanning(false)} />}
      {splitting && <SplitDialog onClose={() => setSplitting(false)} />}
    </div>
  );
}
