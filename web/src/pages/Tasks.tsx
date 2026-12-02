import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, CalendarClock, CheckSquare, Plus, Repeat, RotateCcw, Trash2 } from 'lucide-react';
import { SplitDialog } from '../components/study';
import { del, get, patch, post } from '../lib/api';
import { addDays, dday, longDate, todayKST } from '../lib/format';
import type { Task } from '../lib/types';
import { Dialog, DurationInput, Empty, Field, LoadError, Segmented, Skeleton, useAction, useConfirm } from '../components/ui';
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
    // same time (or none): the homework that comes first (먼저 할 숙제) is listed above
    const before = (a: Task, b: Task) => ((b.after_ids ?? []).includes(a.id) ? -1 : (a.after_ids ?? []).includes(b.id) ? 1 : (a.after_ids?.length ?? 0) - (b.after_ids?.length ?? 0));
    const time = (a: Task, b: Task) => (a.start_time ?? '99:99').localeCompare(b.start_time ?? '99:99') || before(a, b);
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

  const confirm = useConfirm();
  // 다시 배정: the coming two weeks laid out afresh (what is past, happening now or 시간 고정 stays)
  async function runPlanning(replan = false) {
    const range = { from: today, to: addDays(today, 13) };
    const r = await run(async () => {
      await post('/api/planning-v2/schedule/expand', range);
      await post('/api/planning-v2/recurrence/expand', range);
      return post<{ message: string }>('/api/planning-v2/assignment/apply', { ...range, replan });
    });
    if (r) {
      await invalidate();
      run(async () => r, r.message);
    }
  }
  async function replan() {
    if (!(await confirm({ title: '할 일을 다시 배정할까요?', body: '앞으로 2주의 할 일 시간을 새로 정해요. 시간 고정한 할 일은 그대로예요.', confirm: '다시 배정' }))) return;
    await runPlanning(true);
  }
  async function autoPlace() {
    await runPlanning(false);
  }

  return (
    <div className="page tasks-page">
      <div className="page-head">
        <div>
          <h1>할 일</h1>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setRoutinesOpen(true)}><Repeat /> 매주 숙제</button>
          <button className="btn" onClick={() => setSplitting(true)}><BookOpen /> 나눠서 하기</button>
          <button className="btn" onClick={autoPlace} disabled={!unscheduled}><CalendarClock /> 빈 시간에 넣기</button>
          <button className="btn" onClick={() => void replan()}><RotateCcw /> 다시 배정</button>
          <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus /> 할 일</button>
        </div>
      </div>
      <div className="tasks-layout">
      <div className="stack">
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
          <Empty icon={<CheckSquare />} title={filter === 'done' ? '완료한 할 일이 없어요' : '할 일이 없어요'} />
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
      </div>
      <TaskSummary tasks={data ?? []} today={today} />
      </div>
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

type Routine = { id: string; title: string; weekdays: number[]; duration_minutes: number; category: string; material_ids?: string[]; material_titles?: string[]; books?: { id: string; title: string }[]; book_minutes?: Record<string, number>; start_time?: string | null; start_times?: Record<string, string>; day_minutes?: Record<string, number>; items?: RItem[]; vocab_book_id?: string | null; after_routine_ids?: string[] };
type RItem = { id: string; title: string; minutes: number; after?: string | null; pos?: 'first' | 'last' | null };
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
  const [startAt, setStartAt] = useState('');
  const [timesFor, setTimesFor] = useState<string | null>(null);
  const [itemsFor, setItemsFor] = useState<string | null>(null);
  const toggle = (d: number) => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]));
  return (
    <Dialog title="반복 숙제" onClose={onClose}>
      <div className="stack">
        <form className="stack" onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => post('/api/tasks/routines', { title, weekdays: days, duration_minutes: minutes, material_ids: book, start_time: startAt || null }), '반복 숙제를 만들었어요.')) {
            setTitle(''); setDays([]); setBook([]); setStartAt(''); refetch(); invalidate();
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
          <div className="grid-2">
            <div className="field"><span>걸리는 시간</span><DurationInput value={minutes} onChange={setMinutes} /></div>
            <div className="field"><span>시작 시간</span>
              <div className="row"><input className="input" type="time" value={startAt} onChange={(e) => setStartAt(e.target.value)} aria-label="시작 시간" />{startAt && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setStartAt('')}>빈 시간에</button>}</div>
            </div>
          </div>
          <div className="field"><span>책 (여러 권 가능)</span><BookPicks list={bookList} value={book} onChange={setBook} /></div>
          <div><button className="btn btn-primary" disabled={!title.trim() || !days.length}>추가</button></div>
        </form>
        {!!data?.length && (
          <div className="list" style={{ margin: '0 -16px' }}>
            {data.map((r) => (
              <div key={r.id} className="list-row">
                <Repeat size={16} />
                <div className="grow"><div className="title">{r.title}</div><div className="meta">매주 {[1, 2, 3, 4, 5, 6, 0].filter((d) => r.weekdays.includes(d)).map((d) => WD[d]).join('·')} · {r.duration_minutes}분 · {r.start_time ? `${r.start_time} 시작` : '빈 시간에'}</div>
                  <button type="button" className="routine-books" onClick={() => { setItemsFor(itemsFor === r.id ? null : r.id); setTimesFor(null); }}>{r.items?.length ? `숙제 ${r.items.length}개` : '숙제 추가'}</button>
                  <button type="button" className="routine-books" onClick={() => { setTimesFor(timesFor === r.id ? null : r.id); setItemsFor(null); }}>요일·시간</button>
                  {!r.vocab_book_id && <button type="button" className="routine-books" onClick={() => setBooksFor(booksFor === r.id ? null : r.id)}>{r.material_titles?.length ? r.material_titles.join(', ') : '책 연결'}</button>}
                  {(data?.length ?? 0) > 1 && (
                    <select className="routine-after" aria-label={`${r.title} 먼저 할 숙제`} value={r.after_routine_ids?.[0] ?? ''}
                      onChange={async (e) => { const v = e.target.value; if (await run(() => patch(`/api/tasks/routines/${r.id}`, { after_routine_ids: v ? [v] : [] }), v ? '순서를 정했어요.' : '순서를 풀었어요.')) { refetch(); invalidate(); } }}>
                      <option value="">먼저 할 숙제 없음</option>
                      {data!.filter((x) => x.id !== r.id && !(x.after_routine_ids ?? []).includes(r.id)).map((x) => <option key={x.id} value={x.id}>먼저 {x.title}</option>)}
                    </select>
                  )}
                  {(r.books?.length ?? 0) > 1 && (
                    <div className="routine-times">
                      {r.books!.map((bk) => (
                        <div key={bk.id} className="routine-time">
                          <span className="ellipsis">{bk.title}</span>
                          <DurationInput label={`${bk.title} 시간`} value={r.book_minutes?.[bk.id] ?? r.duration_minutes}
                            onChange={async (m) => { const next = { ...(r.book_minutes ?? {}), [bk.id]: m }; if (await run(() => patch(`/api/tasks/routines/${r.id}`, { book_minutes: next }), '시간을 바꿨어요.')) { refetch(); invalidate(); } }} />
                        </div>
                      ))}
                    </div>
                  )}
                  {booksFor === r.id && <BookPicks list={bookList} value={r.material_ids ?? []} onChange={async (ids) => { if (await run(() => patch(`/api/tasks/routines/${r.id}`, { material_ids: ids }), ids.length ? `책 ${ids.length}권 연결했어요. 책을 찍으면 그 책 숙제 범위를 적어요.` : '연결을 풀었어요.')) { refetch(); invalidate(); } }} />}
                </div>
                <button className="icon-btn sm" aria-label="삭제" onClick={async () => { if (await run(() => del(`/api/tasks/routines/${r.id}`), '삭제했어요. 앞으로의 숙제도 같이 지웠어요.')) { refetch(); invalidate(); } }}><Trash2 /></button>
                {timesFor === r.id && <RoutineTimes r={r} onSaved={() => { refetch(); invalidate(); }} />}
                {itemsFor === r.id && <RoutineItems r={r} onSaved={() => { refetch(); invalidate(); }} />}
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


/** Beside the list: how much is left, what is overdue, and the week ahead day by day. */
function TaskSummary({ tasks, today }: { tasks: Task[]; today: string }) {
  const open = tasks.filter((t) => !t.completed);
  const overdue = open.filter((t) => t.due_date < today).length;
  const dueToday = tasks.filter((t) => t.due_date === today);
  const doneToday = dueToday.filter((t) => t.completed).length;
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i)).map((d) => ({ d, open: open.filter((t) => t.due_date === d).length, done: tasks.filter((t) => t.completed && t.due_date === d).length }));
  const max = Math.max(1, ...week.map((w) => w.open + w.done));
  const pct = dueToday.length ? Math.round((doneToday / dueToday.length) * 100) : 0;
  const R = 34, C = 2 * Math.PI * R;
  return (
    <aside className="stack tasks-side">
      <section className="panel">
        <div className="panel-body ts-body">
          <div className="ts-ring">
            <svg viewBox="0 0 84 84" aria-hidden><circle cx="42" cy="42" r={R} className="ts-track" /><circle cx="42" cy="42" r={R} className="ts-val" style={{ strokeDasharray: `${(pct / 100) * C} ${C}`, stroke: '#34c759' }} /></svg>
            <div className="ts-ring__in"><b className="num">{doneToday}</b><small>/{dueToday.length}</small></div>
          </div>
          <dl className="ts-figs tsum-figs">
            <div><dt>남은 일</dt><dd className="num">{open.length}</dd></div>
            <div><dt>밀린 일</dt><dd className={`num${overdue ? ' danger-text' : ''}`}>{overdue}</dd></div>
          </dl>
        </div>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>앞으로 7일</h2></div>
        <div className="panel-body">
          <div className="ts-week tsum-week">
            {week.map((w) => (
              <div key={w.d} className={`ts-day${w.d === today ? ' is-today' : ''}`}>
                <span className="num tsum-n">{w.open || ''}</span>
                <div className="ts-day__bar tsum-bar">
                  <i style={{ height: `${(w.done / max) * 100}%`, background: 'rgba(52, 199, 89, .7)' }} />
                  <i style={{ height: `${(w.open / max) * 100}%` }} />
                </div>
                <span>{['일', '월', '화', '수', '목', '금', '토'][new Date(`${w.d}T00:00:00+09:00`).getDay()]}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </aside>
  );
}

/** A 반복 숙제's times in detail: how long and when, and for each weekday its own. */
function RoutineTimes({ r, onSaved }: { r: Routine; onSaved: () => void }) {
  const run = useAction();
  const [min, setMin] = useState(r.duration_minutes);
  const [start, setStart] = useState(r.start_time ?? '');
  const [perDay, setPerDay] = useState<Record<string, { start: string; min: number | null }>>(() => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), { start: r.start_times?.[String(d)] ?? '', min: r.day_minutes?.[String(d)] ?? null }])));
  const [wds, setWds] = useState<number[]>(r.weekdays);
  const days = [1, 2, 3, 4, 5, 6, 0].filter((d) => wds.includes(d));
  async function save() {
    const start_times: Record<string, string> = {};
    const day_minutes: Record<string, number> = {};
    for (const [d, v] of Object.entries(perDay)) { if (!wds.includes(Number(d))) continue; if (v.start) start_times[d] = v.start; if (v.min) day_minutes[d] = v.min; }
    const sameDays = [...wds].sort().join() === [...r.weekdays].sort().join();
    if (await run(() => patch(`/api/tasks/routines/${r.id}`, { ...(sameDays ? {} : { weekdays: wds }), duration_minutes: min, start_time: start || null, start_times, day_minutes }), '저장했어요.')) onSaved();
  }
  return (
    <div className="routine-times-edit">
      <div className="rt-days" role="group" aria-label="요일">
        {[1, 2, 3, 4, 5, 6, 0].map((d) => (
          <button type="button" key={d} className={`btn btn-sm ${wds.includes(d) ? 'btn-primary' : ''}`} aria-pressed={wds.includes(d)}
            onClick={() => setWds((x) => (x.includes(d) ? (x.length > 1 ? x.filter((y) => y !== d) : x) : [...x, d]))}>{WD[d]}</button>
        ))}
      </div>
      <div className="rt-row rt-row--all">
        <b>기본</b>
        <DurationInput value={min} onChange={setMin} />
        <input className="input" type="time" value={start} onChange={(e) => setStart(e.target.value)} aria-label="기본 시작 시간" />
      </div>
      {days.map((d) => {
        const v = perDay[String(d)] ?? { start: '', min: null };
        return (
          <div key={d} className="rt-row">
            <b className={d === 0 ? 'is-sun' : d === 6 ? 'is-sat' : ''}>{WD[d]}</b>
            <DurationInput value={v.min ?? min} onChange={(m) => setPerDay((x) => ({ ...x, [String(d)]: { ...v, min: m === min ? null : m } }))} />
            <input className="input" type="time" value={v.start} placeholder={start} onChange={(e) => setPerDay((x) => ({ ...x, [String(d)]: { ...v, start: e.target.value } }))} aria-label={`${WD[d]} 시작 시간`} />
          </div>
        );
      })}
      <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()}>저장</button>
    </div>
  );
}

/** Homeworks by name inside one 학원's repeating homework: each its own time, and their order (after one, first, last). */
function RoutineItems({ r, onSaved }: { r: Routine; onSaved: () => void }) {
  const run = useAction();
  const [items, setItems] = useState<RItem[]>(r.items ?? []);
  const [name, setName] = useState('');
  const [mins, setMins] = useState(30);
  const upd = (id: string, patchIt: Partial<RItem>) => setItems((l) => l.map((x) => (x.id === id ? { ...x, ...patchIt } : x)));
  const add = () => { if (!name.trim()) return; setItems((l) => [...l, { id: Math.random().toString(36).slice(2, 10), title: name.trim(), minutes: mins }]); setName(''); };
  const order = (x: RItem) => (x.pos === 'first' ? 'first' : x.pos === 'last' ? 'last' : x.after ? `after:${x.after}` : '');
  async function save() {
    const clean = items.map((x) => ({ ...x, after: x.after && items.some((y) => y.id === x.after) ? x.after : null }));
    if (await run(() => patch(`/api/tasks/routines/${r.id}`, { items: clean }), '숙제를 저장했어요.')) onSaved();
  }
  return (
    <div className="routine-times-edit routine-items">
      {items.map((x) => (
        <div key={x.id} className="ri-row">
          <input className="input" value={x.title} onChange={(e) => upd(x.id, { title: e.target.value })} maxLength={60} aria-label="숙제 이름" />
          <DurationInput value={x.minutes} onChange={(m) => upd(x.id, { minutes: m })} />
          <select className="select" value={order(x)} aria-label={`${x.title} 순서`} onChange={(e) => {
            const v = e.target.value;
            upd(x.id, v === 'first' ? { pos: 'first', after: null } : v === 'last' ? { pos: 'last', after: null } : v.startsWith('after:') ? { pos: null, after: v.slice(6) } : { pos: null, after: null });
          }}>
            <option value="">순서 없음</option>
            <option value="first">맨 먼저</option>
            <option value="last">맨 마지막</option>
            {items.filter((y) => y.id !== x.id && y.after !== x.id).map((y) => <option key={y.id} value={`after:${y.id}`}>{y.title} 다음에</option>)}
          </select>
          <button type="button" className="icon-btn sm" aria-label={`${x.title} 빼기`} onClick={() => setItems((l) => l.filter((y) => y.id !== x.id).map((y) => (y.after === x.id ? { ...y, after: null } : y)))}><Trash2 /></button>
        </div>
      ))}
      <form className="ri-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="숙제 이름" maxLength={60} aria-label="새 숙제 이름" />
        <DurationInput value={mins} onChange={setMins} />
        <button className="btn" disabled={!name.trim()}><Plus size={16} /> 추가</button>
      </form>
      <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()}>저장</button>
    </div>
  );
}
