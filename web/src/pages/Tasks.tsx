import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, CheckSquare, Plus, Repeat, Sparkles, Trash2, Hand } from 'lucide-react';
import { SplitDialog } from '../components/study';
import { del, get, patch, post } from '../lib/api';
import { addDays, dday, longDate, todayKST } from '../lib/format';
import type { Task } from '../lib/types';
import { Dialog, Empty, Field, LoadError, Segmented, Skeleton, useAction } from '../components/ui';
import { QuickAdd, TaskDialog, TaskRow, useInvalidateTime } from '../components/tasks';

type Filter = 'upcoming' | 'week' | 'done' | 'all';

export default function Tasks() {
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('upcoming');
  const [editing, setEditing] = useState<Task | null>(null);
  const [creating, setCreating] = useState(params.get('new') === '1');
  const [splitting, setSplitting] = useState(false);
  const [routinesOpen, setRoutinesOpen] = useState(false);
  const today = todayKST();
  const run = useAction();
  const invalidate = useInvalidateTime();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['tasks', 'all'], queryFn: () => get<Task[]>('/api/tasks') });

  // ?new=1 (단축키 N, 다른 화면의 "할 일 추가") opens the new-task sheet right away.
  useEffect(() => {
    if (params.get('new') === '1') { setCreating(true); setParams({}, { replace: true }); }
  }, [params, setParams]);
  useEffect(() => {
    const focus = params.get('focus');
    if (focus && data) {
      const t = data.find((x) => x.id === focus);
      if (t) setEditing(t);
      setParams({}, { replace: true });
    }
  }, [params, data, setParams]);

  // 가까운 순: 오늘에서 가까운 날부터 (앞으로 할 일은 빠른 날짜부터, 끝낸 일은 최근 것부터), 같은 날은 이른 시간부터.
  const filtered = useMemo(() => {
    const all = data ?? [];
    const day = (d: string) => Date.parse(d.slice(0, 10) + 'T00:00:00Z');
    const t0 = day(today);
    const time = (a: Task, b: Task) => (a.start_time ?? '99:99').localeCompare(b.start_time ?? '99:99');
    const soonest = (a: Task, b: Task) => a.due_date.localeCompare(b.due_date) || time(a, b);
    const latestDone = (a: Task, b: Task) => b.due_date.localeCompare(a.due_date) || time(a, b);
    const nearest = (a: Task, b: Task) => Math.abs(day(a.due_date) - t0) - Math.abs(day(b.due_date) - t0) || (day(b.due_date) - day(a.due_date)) || time(a, b);
    switch (filter) {
      case 'upcoming': return all.filter((t) => !t.completed).sort(soonest);
      case 'week': return all.filter((t) => t.due_date >= today && t.due_date <= addDays(today, 6)).sort(soonest);
      case 'done': return all.filter((t) => t.completed).sort(latestDone).slice(0, 200);
      default: return [...all].sort(nearest);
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
          <button className="btn" onClick={() => setRoutinesOpen(true)}><Repeat /> 반복 숙제</button>
          <button className="btn" onClick={() => setSplitting(true)}><BookOpen /> 분량 나누기</button>
          <button className="btn" onClick={autoPlace} disabled={!unscheduled}><Sparkles /> 빈 시간에 배치</button>
          <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus /> 할 일</button>
        </div>
      </div>
      <CoachMark id="task-gestures" text="오른쪽으로 밀면 완료, 왼쪽으로 밀면 삭제, 길게 누르면 메뉴가 열려요." />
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
      {routinesOpen && <RoutinesDialog onClose={() => setRoutinesOpen(false)} />}
      {splitting && <SplitDialog onClose={() => setSplitting(false)} />}
    </div>
  );
}

type Routine = { id: string; title: string; weekdays: number[]; duration_minutes: number; category: string; material_ids?: string[]; material_titles?: string[] };
const WD = ['일', '월', '화', '수', '목', '금', '토'];

/** 반복 숙제: the same homework on fixed weekdays. Each day's task is made a week ahead and placed into that day's free time. */
function RoutinesDialog({ onClose }: { onClose: () => void }) {
  const run = useAction();
  const invalidate = useInvalidateTime();
  const { data, refetch } = useQuery({ queryKey: ['routines'], queryFn: () => get<Routine[]>('/api/tasks/routines') });
  // 책을 연결하면: 그 책을 찍을 때 이번 숙제 범위를 적고, 거기까지 풀면 완료돼요.
  const { data: books } = useQuery({ queryKey: ['materials'], queryFn: () => get<{ id: string; title: string; kind: string; status: string }[]>('/api/materials'), staleTime: 60_000 });
  const bookList = (books ?? []).filter((m) => m.status !== 'filed');
  const [book, setBook] = useState<string[]>([]);
  const [booksFor, setBooksFor] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [days, setDays] = useState<number[]>([]);
  const [minutes, setMinutes] = useState(30);
  const toggle = (d: number) => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]));
  return (
    <Dialog title="반복 숙제" onClose={onClose}>
      <div className="stack">
        <p className="small muted">요일을 정해 두면 그날마다 할 일이 생기고, 그날 빈 시간에 알아서 들어가요.</p>
        <form className="stack" onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => post('/api/tasks/routines', { title, weekdays: days, duration_minutes: minutes, material_ids: book }), '반복 숙제를 만들었어요.')) {
            setTitle(''); setDays([]); setBook([]); refetch(); invalidate();
          }
        }}>
          <Field label="숙제"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="영어 단어 외우기" maxLength={120} required /></Field>
          <div className="field"><span>요일</span>
            <div className="row-wrap">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <button type="button" key={d} className={`btn btn-sm ${days.includes(d) ? 'btn-primary' : ''}`} aria-pressed={days.includes(d)} onClick={() => toggle(d)} style={{ minWidth: 44 }}>{WD[d]}</button>
              ))}
            </div>
          </div>
          <Field label="걸리는 시간">
            <select className="select" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} style={{ maxWidth: 160 }}>
              {[10, 15, 20, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m >= 60 ? `${m / 60}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`}</option>)}
            </select>
          </Field>
          <div className="field"><span>책 (여러 권 가능)</span><BookPicks list={bookList} value={book} onChange={setBook} /></div>
          <div><button className="btn btn-primary" disabled={!title.trim() || !days.length}>추가</button></div>
        </form>
        {!!data?.length && (
          <div className="list" style={{ margin: '0 -16px' }}>
            {data.map((r) => (
              <div key={r.id} className="list-row">
                <Repeat size={16} />
                <div className="grow"><div className="title">{r.title}</div><div className="meta">매주 {[1, 2, 3, 4, 5, 6, 0].filter((d) => r.weekdays.includes(d)).map((d) => WD[d]).join('·')} · {r.duration_minutes}분</div>
                  <button type="button" className="routine-books" onClick={() => setBooksFor(booksFor === r.id ? null : r.id)}>{r.material_titles?.length ? r.material_titles.join(', ') : '책 연결'}</button>
                  {booksFor === r.id && <BookPicks list={bookList} value={r.material_ids ?? []} onChange={async (ids) => { if (await run(() => patch(`/api/tasks/routines/${r.id}`, { material_ids: ids }), ids.length ? `책 ${ids.length}권 연결했어요. 책을 찍으면 그 책 숙제 범위를 적어요.` : '연결을 풀었어요.')) { refetch(); invalidate(); } }} />}
                </div>
                <button className="icon-btn sm" aria-label="삭제" onClick={async () => { if (await run(() => del(`/api/tasks/routines/${r.id}`), '삭제했어요. 앞으로의 숙제도 같이 지웠어요.')) { refetch(); invalidate(); } }}><Trash2 /></button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** Books to tie to a 반복 숙제: tap to add or remove (each book gets its own task every day). */
function BookPicks({ list, value, onChange }: { list: { id: string; title: string }[]; value: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState('');
  const shown = list.filter((m) => value.includes(m.id) || !q.trim() || m.title.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 40);
  return (
    <div className="book-picks">
      {list.length > 8 && <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="책 이름 찾기" />}
      <div className="chips">
        {shown.map((m) => <button type="button" key={m.id} className={value.includes(m.id) ? 'chip on' : 'chip'} onClick={() => onChange(value.includes(m.id) ? value.filter((x) => x !== m.id) : [...value, m.id])}>{m.title}</button>)}
        {!list.length && <span className="small muted">자료함에 책이 없어요.</span>}
      </div>
    </div>
  );
}

/** 코치마크: a one-time hint on touch screens, dismissed for good once closed. */
function CoachMark({ id, text }: { id: string; text: string }) {
  const key = `infotype.coach.${id}`;
  const [show, setShow] = useState(() => {
    try { return window.matchMedia('(pointer: coarse)').matches && !localStorage.getItem(key); } catch { return false; }
  });
  if (!show) return null;
  const close = () => { try { localStorage.setItem(key, '1'); } catch { /* ignore */ } setShow(false); };
  return (
    <div className="coach-mark" role="note">
      <span className="coach-mark__hand" aria-hidden><Hand size={18} /></span>
      <p>{text}</p>
      <button className="coach-mark__ok" onClick={close}>알겠어요</button>
    </div>
  );
}
