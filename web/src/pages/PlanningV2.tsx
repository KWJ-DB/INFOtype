import { useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Check, Clock3, Plus, RefreshCw, WandSparkles } from 'lucide-react';
import { get, patch, post, qs } from '../lib/api';
import { addDays, longDate, todayKST } from '../lib/format';

type V2Range = { kind: 'pages'|'questions'|'rounds'|'custom'; from?: string|null; to?: string|null; unit?: string; label?: string; values?: string[] };
type V2Item = { id: string; title: string; task_kind: string; duration_minutes: number; ranges: V2Range[]; completed_ranges: number[]; completed_at: string|null };
type V2Task = { id: string; title: string; task_kind: string; status: string; planned_date: string|null; start_time: string|null; duration_minutes: number; origin: string };
type V2Homework = { id: string; title: string; status: string; due_on: string|null; items: V2Item[] };
type V2Occurrence = { id: string; rule_id?: string|null; title: string; category: string; local_date: string; start_time: string|null; end_time: string|null; all_day: boolean; status: string };
type LegacyBlock = { id: string; title: string; kind: string; category?: string; start: number|null; end: number|null; cancelled?: boolean; period?: number|null };
type LegacyDay = { date: string; blocks: LegacyBlock[]; allDay?: { title: string; kind?: string; category?: string }[] };
type Overview = { from: string; to: string; tasks: V2Task[]; homework: V2Homework[]; occurrences: V2Occurrence[]; legacyDays?: LegacyDay[] };
type Placement = { taskId: string; date: string; start: string; end: string; title: string; reason: string };
type Assignment = { placements: Placement[]; unplaced: { taskId: string; reason: string }[] };

type DraftItem = { title: string; task_kind: string; duration: string; rangesText: string };
const hm = (minutes: number) => `${String(Math.floor((minutes % 1440) / 60)).padStart(2,'0')}:${String(minutes % 60).padStart(2,'0')}`;
const blankItem = (): DraftItem => ({ title: '', task_kind: 'normal', duration: '50', rangesText: '' });

function parseRanges(text: string): V2Range[] {
  const result: V2Range[] = [];
  for (const raw of text.split(/\n+/).map(x => x.trim()).filter(Boolean)) {
    const match = raw.match(/^([^:：]+)[:：]\s*(.+)$/);
    const label = match?.[1]?.trim() ?? '';
    const body = match?.[2]?.trim() ?? raw;
    const lower = label.toLowerCase();
    const kind: V2Range['kind'] = /쪽|페이지|page|p$/.test(lower) ? 'pages'
      : /문제|문항|번|question|q$/.test(lower) ? 'questions'
      : /회차|회|round/.test(lower) ? 'rounds' : 'custom';
    const unit = kind === 'pages' ? '쪽' : kind === 'questions' ? '번' : kind === 'rounds' ? '회' : '';
    for (const part of body.split(/[,，;；]+/).map(x => x.trim()).filter(Boolean)) {
      const pair = part.match(/^(\d+(?:\.\d+)?)\s*(?:-|~|〜|–|—)\s*(\d+(?:\.\d+)?)$/);
      if (pair) result.push({ kind, from: pair[1], to: pair[2], unit, label });
      else result.push({ kind, values: [part], unit, label });
    }
  }
  return result;
}
function rangeLabel(range: V2Range) {
  if (range.values?.length) return (range.label ? range.label + ' ' : '') + range.values.join(', ') + (range.unit ?? '');
  return (range.label ? range.label + ' ' : '') + [range.from, range.to].filter(Boolean).join('–') + (range.unit ?? '');
}

export default function PlanningV2() {
  const today = todayKST();
  const [offset, setOffset] = useState(0);
  const from = addDays(today, offset), to = addDays(from, 6);
  const queryKey = ['planning-v2', from, to];
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey, queryFn: async () => { const scheduleTo = addDays(to, 14); await post('/api/planning-v2/schedule/expand', { from, to: scheduleTo }); const generated = await post<{ homeworkCreated: number; taskCreated: number }>('/api/planning-v2/recurrence/expand', { from, to }); if (generated.homeworkCreated || generated.taskCreated) { try { await post('/api/planning-v2/assignment/apply', { from, to, allow_break_continuation: true }); } catch { /* leave generated work visible as unassigned if fresh passkey is required */ } } const [overview, legacy] = await Promise.all([get<Overview>('/api/planning-v2/overview' + qs({ from, to })), get<{ days: LegacyDay[] }>('/api/schedule/week' + qs({ from, days: 21 }))]); return { ...overview, legacyDays: (legacy.days ?? []).filter(day => day.date >= from && day.date <= to) }; },
    staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false,
  });
  const [taskTitle, setTaskTitle] = useState('');
  const [taskKind, setTaskKind] = useState('normal');
  const [taskDuration, setTaskDuration] = useState('50');
  const [homeworkTitle, setHomeworkTitle] = useState('');
  const [academyId, setAcademyId] = useState('');
  const [repeatWeekdays, setRepeatWeekdays] = useState<number[]>([]);
  const [draftItems, setDraftItems] = useState<DraftItem[]>([blankItem()]);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [assignment, setAssignment] = useState<Assignment|null>(null);
  const [assigning, setAssigning] = useState(false);
  const [allowBreak, setAllowBreak] = useState(true);

  const academies = useMemo(() => (data?.occurrences ?? []).filter(x => x.category === 'academy' && x.status !== 'cancelled'), [data]);
  const sortedTasks = useMemo(() => [...(data?.tasks ?? [])].sort((a,b) => (a.planned_date ?? '9999').localeCompare(b.planned_date ?? '9999') || (a.start_time ?? '99:99').localeCompare(b.start_time ?? '99:99')), [data]);
  const activeHomework = useMemo(() => data?.homework ?? [], [data]);
  const scheduleEvents = useMemo(() => {
    const current = data?.occurrences ?? [];
    const keys = new Set(current.map(x => [x.local_date, x.title, (x.start_time ?? '').slice(0,5)].join('|')));
    const legacyTimed = (data?.legacyDays ?? []).flatMap(day => day.blocks
      .filter(block => !block.cancelled && block.start != null && block.end != null && block.kind !== 'task')
      .map(block => ({ id: block.id + ':' + day.date, title: block.title, category: block.kind === 'lesson' ? 'school' : block.category === '학원' ? 'academy' : block.category === '학교' ? 'school' : block.category === '시험' ? 'exam' : 'other',
        local_date: day.date, start_time: hm(block.start!), end_time: hm(block.end!), all_day: false, status: 'scheduled' })));
    const legacyAllDay = (data?.legacyDays ?? []).flatMap(day => (day.allDay ?? [])
      .filter(item => item.kind !== 'task')
      .map((item,index) => ({ id: 'allday:' + day.date + ':' + index, title: item.title, category: item.category === '학원' ? 'academy' : item.category === '학교' ? 'school' : 'other',
        local_date: day.date, start_time: null, end_time: null, all_day: true, status: 'scheduled' })));
    const legacy = [...legacyTimed, ...legacyAllDay].filter(x => !keys.has([x.local_date, x.title, x.start_time ?? ''].join('|')));
    return [...current.filter(x => x.status !== 'cancelled'), ...legacy]
      .sort((a,b) => a.local_date.localeCompare(b.local_date) || (a.start_time ?? '').localeCompare(b.start_time ?? ''));
  }, [data]);

  async function refresh() { await refetch(); }
  async function autoAssignNewWork() {
    try {
      const result = await post<{ applied: unknown[]; unplaced: { taskId: string; reason: string }[] }>(
        '/api/planning-v2/assignment/apply',
        { from, to, allow_break_continuation: allowBreak },
      );
      await refresh();
      return result;
    } catch (err) {
      await refresh();
      setMessage('저장은 완료했지만 자동 배정은 실패했어. 배정 미리보기에서 원인을 확인할 수 있어. ' + (err instanceof Error ? err.message : ''));
      return null;
    }
  }
  async function addTask(e: FormEvent) {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    setSaving(true); setMessage('');
    try {
      await post('/api/planning-v2/tasks', { title: taskTitle.trim(), task_kind: taskKind, duration_minutes: Number(taskDuration) || 50 });
      setTaskTitle('');
      const plan = await autoAssignNewWork();
      if (plan) setMessage(plan.unplaced.length
        ? `할 일을 추가하고 ${plan.applied.length}개를 자동 배정했어. ${plan.unplaced.length}개는 빈 시간이 없어 배정하지 않았어.`
        : `할 일을 추가하고 ${plan.applied.length}개를 자동 배정했어.`);
    } catch (err) { setMessage(err instanceof Error ? err.message : '할 일을 저장하지 못했어.'); }
    finally { setSaving(false); }
  }
  async function addHomework(e: React.FormEvent) {
    e.preventDefault();
    const academy = academies.find(x => x.id === academyId);
    if (!academy) { setMessage('연결할 학원 수업을 선택해 줘.'); return; }
    const assignedOn = today;
    const dueOn = addDays(academy.local_date, -1);
    if (!repeatWeekdays.length && dueOn <= assignedOn) { setMessage('숙제 입력 다음 날부터 학원 전날까지 배정할 수 있는 날짜가 없어.'); return; }
    if (repeatWeekdays.length && !academy.rule_id) { setMessage('반복 숙제는 반복 학원 일정에만 연결할 수 있어.'); return; }
    const items = draftItems.map(item => {
      const ranges = parseRanges(item.rangesText);
      const first = ranges[0];
      return {
        title: item.title.trim(), task_kind: item.task_kind, duration_minutes: Number(item.duration) || 50,
        range_kind: first?.kind ?? 'none', range_from: first?.from ?? null, range_to: first?.to ?? null, ranges,
      };
    }).filter(item => item.title || item.ranges.length);
    if (!items.length) { setMessage('숙제 항목이나 범위를 하나 이상 입력해 줘.'); return; }
    setSaving(true); setMessage('');
    try {
      const title = homeworkTitle.trim() || academy.title + ' 숙제';
      if (repeatWeekdays.length) {
        const ruleItems = items.map(item => ({ ...item, start_times: {}, day_minutes: {}, material_id: null, target: {} }));
        await post('/api/planning-v2/homework-rules', { title, weekdays: repeatWeekdays, academy_schedule_rule_id: academy.rule_id, starts_on: today, items: ruleItems });
        const until = addDays(today, 30);
        await post('/api/planning-v2/schedule/expand', { from: today, to: addDays(until, 14) });
        const generated = await post<{ homeworkCreated: number; taskCreated: number }>('/api/planning-v2/recurrence/expand', { from: today, to: until });
        let placed = 0, unplaced = 0;
        if (generated.homeworkCreated || generated.taskCreated) {
          try {
            const plan = await post<{ applied: unknown[]; unplaced: { taskId: string; reason: string }[] }>('/api/planning-v2/assignment/apply', { from: today, to: until, allow_break_continuation: allowBreak });
            placed = plan.applied.length; unplaced = plan.unplaced.length;
          } catch { unplaced = generated.taskCreated; }
        }
        setMessage(`반복 숙제를 등록했어. ${generated.homeworkCreated}회 생성 · ${placed}개 자동 배정${unplaced ? ` · ${unplaced}개 배정 대기` : ''}.`);
      } else {
        await post('/api/planning-v2/homework', { title, academy_occurrence_id: academy.id, assigned_on: assignedOn, due_on: dueOn, items });
        const plan = await autoAssignNewWork();
        if (plan) setMessage(plan.unplaced.length
          ? `숙제를 등록하고 ${plan.applied.length}개를 자동 배정했어. ${plan.unplaced.length}개는 마감 전 빈 시간이 없어.`
          : `숙제와 연결된 할 일을 ${plan.applied.length}개 자동 배정했어.`);
      }
      setHomeworkTitle(''); setDraftItems([blankItem()]); setRepeatWeekdays([]);
      await refresh();
    } catch (err) { setMessage(err instanceof Error ? err.message : '숙제를 저장하지 못했어.'); }
    finally { setSaving(false); }
  }
  async function addNoHomework() {
    const academy = academies.find(x => x.id === academyId);
    if (!academy) { setMessage('학원 수업을 먼저 선택해 줘.'); return; }
    setSaving(true);
    try {
      await post('/api/planning-v2/homework', { title: academy.title + ' · 숙제없음', status: 'no_homework', academy_occurrence_id: academy.id, assigned_on: today, due_on: null, items: [] });
      await refresh(); setMessage('숙제없음으로 기록했어.');
    } catch (err) { setMessage(err instanceof Error ? err.message : '기록하지 못했어.'); }
    finally { setSaving(false); }
  }
  async function previewAssignment() {
    setAssigning(true); setMessage('');
    try {
      const result = await post<Assignment>('/api/planning-v2/assignment/preview', { from, to, allow_break_continuation: allowBreak });
      setAssignment(result);
    } catch (err) { setMessage(err instanceof Error ? err.message : '배정 미리보기를 만들지 못했어.'); }
    finally { setAssigning(false); }
  }
  async function applyAssignment() {
    setAssigning(true); setMessage('');
    try {
      const result = await post<{ applied: unknown[]; unplaced: {taskId:string;reason:string}[] }>('/api/planning-v2/assignment/apply', { from, to, allow_break_continuation: allowBreak });
      setAssignment(null); await refresh(); setMessage(result.applied.length + '개 할 일을 배정했어.' + (result.unplaced.length ? ' 배정하지 못한 항목은 사유를 표시했어.' : ''));
    } catch (err) { setMessage(err instanceof Error ? err.message : '배정을 적용하지 못했어.'); }
    finally { setAssigning(false); }
  }
  async function completeTask(task: V2Task) {
    try { await patch('/api/planning-v2/tasks/' + task.id + '/status', { status: 'completed', reason: '계획 화면에서 완료' }); await refresh(); }
    catch (err) { setMessage(err instanceof Error ? err.message : '완료 처리하지 못했어.'); }
  }
  async function toggleRange(item: V2Item, index: number) {
    const current = item.completed_ranges ?? [];
    const next = current.includes(index) ? current.filter(x => x !== index) : [...current, index];
    try { await patch('/api/planning-v2/homework-items/' + item.id + '/progress', { completed_ranges: next }); await refresh(); }
    catch (err) { setMessage(err instanceof Error ? err.message : '범위 진행 상황을 저장하지 못했어.'); }
  }
  async function completeItem(item: V2Item) {
    try { await patch('/api/planning-v2/homework-items/' + item.id + '/progress', { completed: true }); await refresh(); }
    catch (err) { setMessage(err instanceof Error ? err.message : '숙제 완료 처리하지 못했어.'); }
  }

  return (
    <main className="page planning-v2-page">
      <header className="page-head">
        <div><h1>통합 계획</h1><p>할 일 · 숙제 · 시간표를 한곳에서 정리하고 자동 배정해.</p></div>
        <button type="button" className="btn btn-secondary" onClick={() => void refresh()} disabled={isFetching}><RefreshCw size={16}/> 새로고침</button>
      </header>

      <section className="planning-v2-toolbar">
        <button type="button" className="icon-btn" onClick={() => { setOffset(x => x-7); setAssignment(null); }} aria-label="이전 주"><ChevronLeft/></button>
        <div className="planning-v2-range"><CalendarDays size={17}/><strong>{longDate(from)} – {longDate(to)}</strong></div>
        <button type="button" className="icon-btn" onClick={() => { setOffset(x => x+7); setAssignment(null); }} aria-label="다음 주"><ChevronRight/></button>
        <button type="button" className="btn btn-quiet" onClick={() => { setOffset(0); setAssignment(null); }}>오늘</button>
      </section>

      {message && <div className="planning-v2-message" role="status">{message}</div>}
      {error && <div className="error-card">계획을 불러오지 못했어. 잠시 후 다시 시도해 줘.</div>}
      {isLoading ? <div className="skeleton-block"/> : (
        <div className="planning-v2-layout">
          <section className="planning-v2-column">
            <div className="planning-v2-section-head"><div><h2>할 일</h2><span>{sortedTasks.filter(t=>t.status!=='completed').length}개 진행 중</span></div></div>
            <form className="planning-v2-add" onSubmit={addTask}>
              <input aria-label="할 일 이름" value={taskTitle} onChange={e=>setTaskTitle(e.target.value)} placeholder="새 할 일 입력"/>
              <select aria-label="할 일 유형" value={taskKind} onChange={e=>setTaskKind(e.target.value)}>
                <option value="normal">일반</option><option value="listening">듣기</option><option value="mae3bi">매3비</option><option value="vocabulary">단어</option>
              </select>
              <input aria-label="예상 소요 시간(분)" type="number" min="1" max="1440" value={taskDuration} onChange={e=>setTaskDuration(e.target.value)}/>
              <button className="btn btn-primary" disabled={saving || !taskTitle.trim()}><Plus size={16}/> 추가</button>
            </form>
            <div className="planning-v2-list">
              {sortedTasks.length ? sortedTasks.map(task => <article className="planning-v2-task" key={task.id}>
                <div className="planning-v2-task-main"><strong>{task.title}</strong><small>{task.planned_date ?? '미배정'} {task.start_time?.slice(0,5) ?? ''} · {task.duration_minutes}분</small></div>
                {task.status!=='completed' && <button className="icon-btn" aria-label={task.title+' 완료'} onClick={()=>void completeTask(task)}><Check size={17}/></button>}
              </article>) : <p className="planning-v2-empty">아직 등록된 할 일이 없어.</p>}
            </div>
          </section>

          <section className="planning-v2-column">
            <div className="planning-v2-section-head"><div><h2>숙제</h2><span>범위와 회차별 진행률</span></div></div>
            <form className="planning-v2-homework-form" onSubmit={addHomework}>
              <input aria-label="숙제 이름" value={homeworkTitle} onChange={e=>setHomeworkTitle(e.target.value)} placeholder="숙제 이름 (예: 전국연합 영어)"/>
              <select aria-label="연결할 학원 수업" value={academyId} onChange={e=>setAcademyId(e.target.value)}>
                <option value="">학원 수업 선택</option>{academies.map(a=><option key={a.id} value={a.id}>{a.local_date} · {a.title}</option>)}
              </select>
              <div className="planning-v2-repeat-days">
                <span>매주 반복 (선택 사항)</span>
                {'일월화수목금토'.split('').map((day,index)=><label key={index}><input type="checkbox" checked={repeatWeekdays.includes(index)} onChange={e=>setRepeatWeekdays(days=>e.target.checked?[...days,index]:days.filter(x=>x!==index))}/>{day}</label>)}
              </div>
              {draftItems.map((item,index)=><div className="planning-v2-item-editor" key={index}>
                <input aria-label="숙제 항목 이름" value={item.title} onChange={e=>setDraftItems(items=>items.map((x,i)=>i===index?{...x,title:e.target.value}:x))} placeholder={'항목 '+(index+1)+' (예: 1회, 독해)'} />
                <div className="planning-v2-item-meta">
                  <select aria-label="항목 유형" value={item.task_kind} onChange={e=>setDraftItems(items=>items.map((x,i)=>i===index?{...x,task_kind:e.target.value}:x))}>
                    <option value="normal">일반</option><option value="listening">듣기</option><option value="mae3bi">매3비</option><option value="vocabulary">단어</option>
                  </select>
                  <input aria-label="항목 예상 시간" type="number" min="1" max="1440" value={item.duration} onChange={e=>setDraftItems(items=>items.map((x,i)=>i===index?{...x,duration:e.target.value}:x))}/>
                  {draftItems.length>1 && <button type="button" className="btn btn-quiet" onClick={()=>setDraftItems(items=>items.filter((_,i)=>i!==index))}>삭제</button>}
                </div>
                <textarea aria-label="여러 숙제 범위" value={item.rangesText} onChange={e=>setDraftItems(items=>items.map((x,i)=>i===index?{...x,rangesText:e.target.value}:x))} placeholder={'범위를 줄마다 입력\n쪽: 81-85, 90-92\n문제: 1, 3, 7, 12\n회차: 2-3'} rows={3}/>
              </div>)}
              <div className="planning-v2-form-actions">
                <button type="button" className="btn btn-quiet" onClick={()=>setDraftItems(items=>[...items,blankItem()])}><Plus size={15}/> 항목 추가</button>
                <button type="submit" className="btn btn-primary" disabled={saving || !academies.length}>숙제 등록</button>
                <button type="button" className="btn btn-quiet" disabled={saving || !academyId} onClick={()=>void addNoHomework()}>숙제없음</button>
              </div>
            </form>
            <div className="planning-v2-list">
              {activeHomework.length ? activeHomework.map(homework=><article className="planning-v2-homework" key={homework.id}>
                <div className="planning-v2-homework-head"><strong>{homework.title}</strong><span>{homework.status==='completed'?'완료':homework.status==='no_homework'?'숙제없음':homework.due_on?'마감 '+homework.due_on:'미정'}</span></div>
                {homework.items.map(item=><div className="planning-v2-range-item" key={item.id}>
                  <div className="planning-v2-range-title"><strong>{item.title || '숙제 항목'}</strong><small>{item.duration_minutes}분</small></div>
                  {item.ranges?.length ? <div className="planning-v2-range-list">{item.ranges.map((range,i)=><button type="button" key={i} className={'planning-v2-range-chip '+(item.completed_ranges?.includes(i)?'is-done':'')} onClick={()=>void toggleRange(item,i)}>{item.completed_ranges?.includes(i)?'✓ ':''}{rangeLabel(range)}</button>)}</div> : <button type="button" className="btn btn-quiet" onClick={()=>void completeItem(item)} disabled={!!item.completed_at}>{item.completed_at?'완료':'완료 처리'}</button>}
                  {item.completed_at && <small className="planning-v2-done-label">항목 완료</small>}
                </div>)}
              </article>) : <p className="planning-v2-empty">등록된 숙제가 없어.</p>}
            </div>
          </section>

          <section className="planning-v2-column planning-v2-schedule">
            <div className="planning-v2-section-head"><div><h2>시간표</h2><span>학원·학교·개인 일정</span></div></div>
            {scheduleEvents.length ? scheduleEvents.map(event=><article className="planning-v2-event" key={event.id}>
              <time>{event.local_date} {event.all_day?'종일':(event.start_time??'').slice(0,5)}</time><strong>{event.title}</strong><small>{event.category==='academy'?'학원':event.category==='school'?'학교':'일정'}</small>
            </article>) : <p className="planning-v2-empty">등록된 일정이 없어. 시간표에서 학원·학교 일정을 먼저 연결해 줘.</p>}
          </section>
        </div>
      )}

      <section className="planning-v2-auto">
        <div><h2><WandSparkles size={18}/> 자동 배정</h2><p>50분 과제는 빠른 교시부터, 듣기·매3비·단어는 고정 규칙을 우선해. 집중도 통계는 남은 시간대에만 적용해.</p></div>
        <label className="planning-v2-break"><input type="checkbox" checked={allowBreak} onChange={e=>setAllowBreak(e.target.checked)}/> 쉬는 시간까지 이어서 공부 허용</label>
        <div className="planning-v2-form-actions">
          <button className="btn btn-secondary" onClick={()=>void previewAssignment()} disabled={assigning}><Clock3 size={16}/> 배정 미리보기</button>
          {assignment && <button className="btn btn-primary" onClick={()=>void applyAssignment()} disabled={assigning}>배정 적용</button>}
        </div>
        {assignment && <div className="planning-v2-preview">
          <strong>배정 후보 {assignment.placements.length}개 · 배정 불가 {assignment.unplaced.length}개</strong>
          {assignment.placements.map(p=><div key={p.taskId} className="planning-v2-preview-row"><span>{p.date} {p.start}–{p.end}</span><strong>{p.title}</strong></div>)}
          {assignment.unplaced.map(u=><div key={u.taskId} className="planning-v2-unplaced">{u.taskId}: {u.reason}</div>)}
        </div>}
      </section>
    </main>
  );
}
