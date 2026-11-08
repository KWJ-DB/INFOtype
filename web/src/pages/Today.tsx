import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TodayPlanList, type TodayPlan } from './materials-common';
import { CalendarClock, CalendarDays, ClipboardList, Moon, Sparkles, Sun, Utensils, BookOpen, Calculator, Languages, FlaskConical, Globe2, Dumbbell, Music2, Palette, Laptop, GraduationCap, NotebookPen } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, dday, diffDays, durationLabel, fromMinutes, greeting, longDate, mondayOf, shortDate, todayKST, WEEKDAYS } from '../lib/format';
import { blockTitle, type Block, type Dashboard, type Day, type StudyStats, type Task } from '../lib/types';
import { DailyWrapUp, DdayDialog, QuickLinks, useDdays } from '../components/study';
import { Empty, LoadError, Progress, Skeleton, useAction, useToast } from '../components/ui';
import { CountUp } from '../components/CountUp';
import { ProgressRing, useAllDoneCelebration } from '../components/Confetti';
import { QuickAdd, TaskDialog, TaskRow, useInvalidateTime } from '../components/tasks';
import { AdjustDialog, useNowMinutes } from '../components/timeline';
import { MemoThumb } from '../components/drawing';
import { TimetableChanges } from '../components/neis';
import { publishAnimation } from '../lib/animations';

function subjectIcon(title: string, kind: string) {
  const value = title.toLowerCase();
  if (kind === 'meal' || kind === 'lunch' || /급식|점심/.test(value)) return <Utensils size={18} strokeWidth={1.9} />;
  if (kind === 'task' || /과제|할 일/.test(value)) return <NotebookPen size={18} strokeWidth={1.9} />;
  if (/수학|math|대수|기하/.test(value)) return <Calculator size={18} strokeWidth={1.9} />;
  if (/영어|english/.test(value)) return <Languages size={18} strokeWidth={1.9} />;
  if (/과학|물리|화학|생명|지구과학/.test(value)) return <FlaskConical size={18} strokeWidth={1.9} />;
  if (/사회|역사|한국사|세계사|윤리|경제/.test(value)) return <Globe2 size={18} strokeWidth={1.9} />;
  if (/체육|운동|스포츠/.test(value)) return <Dumbbell size={18} strokeWidth={1.9} />;
  if (/음악|합창/.test(value)) return <Music2 size={18} strokeWidth={1.9} />;
  if (/미술|디자인/.test(value)) return <Palette size={18} strokeWidth={1.9} />;
  if (/정보|컴퓨터|코딩|기술|가정/.test(value)) return <Laptop size={18} strokeWidth={1.9} />;
  if (/국어|문학|독서|언어/.test(value)) return <BookOpen size={18} strokeWidth={1.9} />;
  if (kind === 'recurring') return <GraduationCap size={18} strokeWidth={1.9} />;
  return <CalendarDays size={18} strokeWidth={1.9} />;
}

export default function Today() {
  const { me } = useSession();
  const today = todayKST();
  const navigate = useNavigate();
  const run = useAction();
  const invalidate = useInvalidateTime();
  const now = useNowMinutes();
  const [selectedDate, setSelectedDate] = useState(today);
  const [editing, setEditing] = useState<Task | null>(null);
  const [preset, setPreset] = useState<Partial<Task> | null>(null);
  const [ddayOpen, setDdayOpen] = useState(false);
  const [wrapUp, setWrapUp] = useState(false);
  const { data: ddays } = useDdays();
  const pinned = ddays?.find((x) => x.pinned && x.date >= today) ?? ddays?.find((x) => x.date >= today);
  const study = useQuery({ queryKey: ['study', 'stats'], queryFn: () => get<StudyStats>('/api/study/stats?days=14') });

  // The hub: show the last numbers at once, then always refresh (other devices, the phone scan link and routines change them).
  const dash = useQuery({ queryKey: ['dashboard', today], queryFn: () => get<Dashboard>('/api/dashboard'), staleTime: 0, refetchOnMount: 'always' });
  const weekFrom = mondayOf(today);
  const week = useQuery({ queryKey: ['week', weekFrom, 7], queryFn: () => get<{ days: Day[] }>(`/api/schedule/week?from=${weekFrom}&days=7`) });
  const weekDays = week.data?.days ?? [];
  const day = weekDays.find((item) => item.date === selectedDate) ?? weekDays.find((item) => item.date === today) ?? weekDays[0];
  const d = dash.data;

  const [adjusting, setAdjusting] = useState<Block | null>(null);
  const [showPast, setShowPast] = useState(false);
  const openBlock = (b: Block) => {
    if (b.kind === 'task') {
      const t = [...(d?.todayTasks ?? []), ...(d?.overdue ?? [])].find((x) => x.id === b.id);
      if (t) setEditing(t);
    } else if ((b.kind === 'session' || b.note) && b.assessmentId) navigate(`/assessments/${b.assessmentId}`);
    else if (b.kind === 'meal' || b.kind === 'lunch' || b.kind === 'trip') setAdjusting(b);
    else if (b.kind === 'lesson' || b.kind === 'recurring' || b.kind === 'change') navigate('/schedule');
  };

  const selectedDayOffset = diffDays(today, selectedDate);
  const visibleBlocks = [...(day?.blocks ?? [])].filter((b) => !b.cancelled).sort((a, b) => (a.start ?? -1) - (b.start ?? -1));
  // Finished plans of today fold away, so what is next is on screen first.
  const isPast = (b: Block) => selectedDate === today && b.end != null && b.end <= now;
  const pastCount = visibleBlocks.filter(isPast).length;
  const shownBlocks = showPast ? visibleBlocks : visibleBlocks.filter((b) => !isPast(b));
  const nextLesson = selectedDate === today ? visibleBlocks.find((b) => b.kind === 'lesson' && (b.end ?? 0) > now) : undefined;
  // The live status belongs to today only; a selected future/past day has no current-time chip.
  const timed = selectedDate === today ? visibleBlocks.filter((b) => b.start != null && b.end != null && b.kind !== 'lunch') : [];
  const current = timed.filter((b) => (b.start as number) <= now && now < (b.end as number)).sort((a, b) => (b.start as number) - (a.start as number))[0];
  const upNext = timed.filter((b) => (b.start as number) > now).sort((a, b) => (a.start as number) - (b.start as number))[0];
  const nextCountdown = upNext ? durationLabel((upNext.start as number) - now) : null;
  const nowChip = current
    ? { label: blockTitle(current), left: `${durationLabel((current.end as number) - now)} 남음` }
    : upNext
      ? { label: '빈 시간', left: `${blockTitle(upNext)}까지 ${durationLabel((upNext.start as number) - now)}` }
      : null;
  const freeLeft = day?.free.reduce((sum, [s, e]) => {
    if (selectedDayOffset < 0) return sum;
    if (selectedDayOffset > 0) return sum + Math.max(0, e - s);
    return sum + Math.max(0, e - Math.max(s, now));
  }, 0) ?? 0;
  const blockTimeStatus = (b: Block) => {
    if (b.start == null || b.end == null) {
      const delta = diffDays(today, selectedDate);
      return delta > 0 ? `${delta}일 후 일정` : delta < 0 ? '지난 일정' : '종일 일정';
    }
    if (selectedDayOffset > 0) return `${selectedDayOffset}일 후 · ${fromMinutes(b.start)} 시작`;
    if (selectedDayOffset < 0) return '지난 일정';
    if (now < b.start) return `${durationLabel(b.start - now)} 후 시작`;
    if (now < b.end) return `${durationLabel(b.end - now)} 남음`;
    return `종료 · ${durationLabel(now - b.end)} 전`;
  };


  async function autoPlace() {
    const r = await run(() => post<{ message: string }>('/api/tasks/auto-place', { from: today, to: today }));
    if (r) {
      await invalidate();
      run(async () => r, r.message);
    }
  }

  const todayOpen = d ? d.todayTasks.filter((t) => !t.completed).length : null;
  const todayTotal = d?.todayTasks.length ?? 0;
  const celebration = useAllDoneCelebration(today, todayOpen, todayTotal);

  return (
    <div className="page">
      {celebration}
      <header className="hello">
        <div>
          <div className="date row">
            {longDate(today)}
            {nowChip && (
              <span className="now-chip" title="지금 하는 일과 남은 시간">
                <i aria-hidden /> 지금 <b>{nowChip.label}</b> · {nowChip.left}
              </span>
            )}
            <button className="dday-chip" onClick={() => setDdayOpen(true)} title="D-day 관리">
              {pinned ? <><b>{dday(pinned.date).replace('오늘', 'D-Day')}</b> {pinned.title}</> : '+ D-day'}
            </button>
          </div>
          <h1>
            {greeting()}
            {me.name ? `, ${me.name}님` : ''}
          </h1>
        </div>
        <div className="stats">
          <div className="stat stat--ring">
            <b>{d ? <CountUp value={todayOpen ?? 0} /> : '–'}</b>
            <span>{d && todayTotal > 0 && todayOpen === 0 ? '오늘 할 일 끝' : '남은 할 일'}</span>
            {d && todayTotal > 0 && <ProgressRing done={todayTotal - (todayOpen ?? 0)} total={todayTotal} />}
          </div>
          <Link to="/study" className="stat">
            <b>{study.data ? `${durationLabel(study.data.todayMinutes).replace(' ', '')}` : '–'}</b>
            <span>오늘 공부 {study.data ? `/ 목표 ${durationLabel(study.data.goalMinutes).replace(' ', '')}` : ''}</span>
          </Link>
          <div className="stat">
            <b>{d ? <><CountUp value={d.counts.week_done} />/{d.counts.week_done + d.counts.week_open}</> : '–'}</b>
            <span>이번 주 완료</span>
          </div>
          <div className="stat">
            <b>{day ? durationLabel(freeLeft).replace(' ', '') : '–'}</b>
            <span>남은 빈 시간</span>
          </div>
        </div>
      </header>

      <TimetableChanges limit={3} />

      <div className="layout-2">
        <section className="panel" aria-labelledby="tl-title">
          <div className="panel-head">
            <div>
              <h2 id="tl-title">오늘 시간표</h2>
              <p className="tiny muted">
                {selectedDate !== today
                  ? `${visibleBlocks.filter((b) => b.kind === 'lesson').length}개 수업`
                  : nextLesson
                    ? (nextLesson.start ?? 0) <= now
                      ? `지금 ${nextLesson.title} 수업 중 · ${fromMinutes(nextLesson.end ?? 0)}에 끝나요`
                      : `다음 수업까지 ${durationLabel((nextLesson.start ?? now) - now)} · ${fromMinutes(nextLesson.start ?? 0)} ${nextLesson.title}`
                    : '남은 수업이 없어요'}
              </p>
            </div>
            <Link to="/schedule" className="btn btn-sm">
              주간 보기
            </Link>
          </div>
          <div className="panel-body home-schedule-body">
            <div className="home-week-strip" aria-label="이번 주 날짜">
              {Array.from({ length: 7 }, (_, index) => {
                const date = addDays(weekFrom, index);
                const dateDay = weekDays.find((item) => item.date === date);
                return (
                  <button key={date} className={`home-day-pill ${date === selectedDate ? 'selected' : ''} ${date === today ? 'today' : ''}`} onClick={() => setSelectedDate(date)} aria-pressed={date === selectedDate}>
                    <span>{WEEKDAYS[(index + 1) % 7]}</span>
                    <b>{Number(date.slice(8, 10))}</b>
                    {dateDay?.blocks.some((b) => !b.cancelled) ? <i /> : <i className="empty-dot" />}
                  </button>
                );
              })}
            </div>
            {week.isLoading && !day ? <Skeleton h={360} /> : week.error && !week.data ? (
              <LoadError title="시간표를 불러오지 못했어요" error={week.error} onRetry={() => void week.refetch()} />
            ) : !day ? <Empty title="표시할 일정이 없어요" action={<Link to="/schedule" className="btn btn-sm">시간표 관리</Link>} /> : (
              <>
                <div className="home-schedule-caption">
                  <span>{longDate(day.date)}</span>
                  <span>{day.blocks.filter((b) => b.start != null && b.end != null && !b.cancelled).length}개 일정{selectedDate === today && nextCountdown ? ` · 다음 일정까지 ${nextCountdown}` : '​'}</span>
                </div>
                <div className="home-agenda-list">
                  {selectedDate === today && !showPast && pastCount > 0 && (
                    <button className="home-past-toggle" onClick={() => setShowPast(true)}>지난 일정 {pastCount}개 보기</button>
                  )}
                  {shownBlocks.map((b) => (
                    <button key={`${b.kind}-${b.id}`} className={`home-agenda-row subject-${b.kind} ${b.changed ? 'is-changed' : ''} ${selectedDate === today && b.start != null && b.end != null && b.start <= now && now < b.end ? 'is-current' : ''}`} onClick={() => openBlock(b)}>
                      <span className="home-agenda-time">{b.start == null ? '종일' : fromMinutes(b.start)}{b.end != null ? ` – ${fromMinutes(b.end)}` : ''}</span>
                      <span className={`home-subject-icon kind-${b.kind}`} aria-hidden>{subjectIcon(blockTitle(b), b.kind)}</span>
                      <span className="home-agenda-main">
                        <b>{blockTitle(b)}</b>
                        <small>{b.kind === 'lesson' ? `수업 · ${b.period ? `${b.period}교시` : '학교'}` : b.kind === 'task' ? '할 일' : b.kind === 'lunch' ? '급식' : b.kind === 'meal' ? '식사' : b.category || b.location || '일정'}</small>
                        <span className={`home-countdown ${selectedDayOffset === 0 && b.start != null && b.end != null && b.start <= now && now < b.end ? 'active' : ''} `}>{blockTimeStatus(b)}</span>
                        {selectedDayOffset === 0 && b.start != null && b.end != null && b.start <= now && now < b.end && <span className="home-countdown-track"><i style={{ width: `${Math.min(100, Math.max(0, ((now - b.start) / Math.max(1, b.end - b.start)) * 100))}%` }} /></span>}
                      </span>
                      {b.changed && <span className="home-change-tag">변경</span>}
                    </button>
                  ))}
                  {visibleBlocks.length === 0 && <Empty title="등록된 일정이 없어요" action={<Link to="/schedule" className="btn btn-sm">시간표 관리</Link>}>학교 시간표와 일정을 연결하면 여기에 보여요.</Empty>}
                </div>
              </>
            )}
          </div>
        </section>

        <div className="stack-lg">
          <section className="panel panel-flush">
            <div className="panel-head">
              <h2>할 일</h2>
              <div className="row">
                <button className="btn btn-sm" onClick={autoPlace} title="시간이 정해지지 않은 오늘 할 일을 빈 시간에 넣어요">
                  <Sparkles /> 빈 시간에 배치
                </button>
                <button className="btn btn-sm" onClick={() => setWrapUp(true)} title="못 끝낸 일을 내일로 옮기고 하루를 돌아봐요"><Moon /> 마무리</button>
              </div>
            </div>
            <QuickAdd date={today} />
            {dash.isLoading && !d ? (
              <div className="panel-pad"><Skeleton h={80} /></div>
            ) : dash.error && !d ? (
              <div className="panel-pad"><LoadError title="오늘 할 일을 불러오지 못했어요" error={dash.error} onRetry={() => void dash.refetch()} /></div>
            ) : !d ? (
              <Empty title="오늘 요약이 없어요" action={<button className="btn btn-sm" onClick={() => void dash.refetch()}>다시 시도</button>} />
            ) : d.todayTasks.length + d.overdue.length === 0 ? (
              <Empty icon={<Sun />} title="오늘 할 일이 없어요">위 입력칸에 적고 Enter를 누르면 바로 추가돼요.</Empty>
            ) : (
              <div>
                {d.overdue.length > 0 && <div className="date-group"><span className="danger-text">밀린 일 {d.overdue.length}</span></div>}
                {d.overdue.map((t) => <TaskRow key={t.id} task={t} onOpen={setEditing} showDate />)}
                {d.overdue.length > 0 && d.todayTasks.length > 0 && <div className="date-group today"><span>오늘</span></div>}
                {d.todayTasks.map((t) => <TaskRow key={t.id} task={t} onOpen={setEditing} />)}
              </div>
            )}
          </section>

          <TodayMaterials />

          <section className="panel">
            <div className="panel-head">
              <h2>다가오는 마감</h2>
              <Link to="/assessments" className="btn btn-sm btn-ghost">전체</Link>
            </div>
            <div className="panel-body stack">
              {!d ? <Skeleton h={60} /> : d.upcoming.length === 0 ? (
                <p className="muted small">30일 안에 마감되는 평가가 없어요.</p>
              ) : (
                d.upcoming.slice(0, 5).map((a) => {
                  const n = diffDays(today, a.deadline as string);
                  return (
                    <Link to={`/assessments/${a.id}`} key={a.id} className="deadline">
                      <div className={`deadline-day ${n <= 3 ? 'soon' : ''}`}>
                        <b>{shortDate(a.deadline)}</b>
                        <span>{dday(a.deadline)}</span>
                      </div>
                      <div className="stack-sm" style={{ gap: 4 }}>
                        <span className="strong ellipsis">{a.title}</span>
                        <span className="tiny muted">{[a.subject, a.class_label].filter(Boolean).join(' ') || '평가'}</span>
                        <Progress value={a.progress} label="진행률" />
                      </div>
                    </Link>
                  );
                })
              )}
            </div>
          </section>

        </div>
      </div>

      {/* Everything else sits below in an even grid, so the right column never towers over the timeline. */}
      <div className="home-more">
        <AcademyHomework today={today} />
        {d && d.weekChanges.length > 0 && (
          <section className="panel">
            <div className="panel-head">
              <h2>이번 주 변동사항</h2>
              <Link to="/schedule/changes" className="btn btn-sm btn-ghost">관리</Link>
            </div>
            <div className="list">
              {d.weekChanges.slice(0, 5).map((c) => (
                <div key={c.id} className="list-row">
                  <CalendarClock size={16} className="muted" />
                  <div className="grow">
                    <div className="title ellipsis">{c.title}</div>
                    <div className="meta">{longDate(c.date)} {c.start_time && `${c.start_time}–${c.end_time}`} {c.category}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {d && d.projects.length > 0 && (
          <section className="panel">
            <div className="panel-head">
              <h2>진행 중인 프로젝트</h2>
              <Link to="/projects" className="btn btn-sm btn-ghost">전체</Link>
            </div>
            <div className="list">
              {d.projects.slice(0, 4).map((p) => (
                <Link key={p.id} to={`/projects/${p.id}`} className="list-row">
                  <div className="grow stack-sm" style={{ gap: 4 }}>
                    <div className="between">
                      <span className="title ellipsis">{p.title}</span>
                      <span className="tiny muted num">{p.progress}%</span>
                    </div>
                    <Progress value={p.progress} label={`${p.title} 진행률`} />
                  </div>
                </Link>
              ))}
            </div>
          </section>
        )}

        {d && d.memos.length > 0 && (
          <section className="panel">
            <div className="panel-head">
              <h2>최근 메모</h2>
              <Link to="/memos" className="btn btn-sm btn-ghost">전체</Link>
            </div>
            <div className="panel-body grid-2">
              {d.memos.map((m) => (
                <Link key={m.id} to={`/memos?open=${m.id}`} className={`memo memo-${m.color}`} style={{ marginBottom: 0 }}>
                  {m.title && <h3 className="ellipsis">{m.title}</h3>}
                  {m.drawing ? <MemoThumb drawing={m.drawing} /> : <p style={{ WebkitLineClamp: 3 }}>{m.body}</p>}
                </Link>
              ))}
            </div>
          </section>
        )}
        <QuickLinks />
        {d && d.upcoming.length === 0 && d.projects.length === 0 && (
          <Link to="/assessments" className="notice">
            <ClipboardList />
            <span>평가 일정을 등록하면 마감일까지 남은 날과 준비 단계가 여기에 보여요.</span>
          </Link>
        )}
      </div>

      {ddayOpen && <DdayDialog onClose={() => setDdayOpen(false)} />}
      {wrapUp && <DailyWrapUp onClose={() => setWrapUp(false)} />}
      {adjusting && day && <AdjustDialog block={adjusting} date={day.date} onClose={() => setAdjusting(null)} />}
      {(editing || preset) && (
        <TaskDialog
          task={editing}
          preset={preset ?? undefined}
          onClose={() => {
            setEditing(null);
            setPreset(null);
          }}
        />
      )}
    </div>
  );
}

/** 오늘 할 분량 from 자료함 (books and printouts with a target date); hidden when there are none. */
function TodayMaterials() {
  const { data } = useQuery({ queryKey: ['materials-today'], queryFn: () => get<TodayPlan>('/api/materials/today') });
  if (!data?.items.length) return null;
  return (
    <section className="panel panel-flush">
      <div className="panel-head">
        <h2>오늘 할 분량</h2>
        <Link to="/materials" className="btn btn-sm btn-ghost">자료함</Link>
      </div>
      <TodayPlanList data={data} />
    </section>
  );
}

type HomeworkItem = { id: string; title: string; due_date: string; material_title: string; material_page_from: number | null; material_page_to: number; progress_unit: string; academy: string | null; left: number; progress: number };

/** 학원 숙제 한눈에: what each academy gave that is not done yet — range, deadline, pages left. */
function AcademyHomework({ today }: { today: string }) {
  const { data } = useQuery({ queryKey: ['homework-overview'], queryFn: () => get<HomeworkItem[]>('/api/materials/homework-overview'), staleTime: 0, refetchOnMount: 'always' });
  const qc = useQueryClient();
  const toast = useToast();
  const [doneIds, setDoneIds] = useState<string[]>([]);
  // 숙제 끝: one tap on the row's circle, without opening the task list.
  async function finish(h: HomeworkItem) {
    setDoneIds((d) => [...d, h.id]);
    try {
      await patch(`/api/tasks/${h.id}`, { completed: true });
      publishAnimation(h.material_title, 'homework');
      toast('숙제를 끝냈어요.', 'ok', { label: '되돌리기', run: async () => { await patch(`/api/tasks/${h.id}`, { completed: false }); setDoneIds((d) => d.filter((x) => x !== h.id)); for (const k of ['homework-overview', 'tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); } });
      setTimeout(() => { for (const k of ['homework-overview', 'tasks', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); }, 450);
    } catch (e) {
      setDoneIds((d) => d.filter((x) => x !== h.id));
      toast((e as Error).message, 'error');
    }
  }
  if (!data?.length) return null;
  const unit = (h: HomeworkItem) => (h.progress_unit === 'round' ? '회차' : '쪽');
  const due = (d: string) => {
    const n = diffDays(today, d.slice(0, 10));
    return n < 0 ? { text: `${-n}일 지남`, tone: 'late' } : n === 0 ? { text: '오늘까지', tone: 'soon' } : n === 1 ? { text: '내일까지', tone: 'soon' } : { text: `${shortDate(d.slice(0, 10))}까지`, tone: '' };
  };
  return (
    <section className="panel panel-flush hw-overview">
      <div className="panel-head">
        <h2>학원 숙제</h2>
        <span className="small muted">{data.length}개 남음</span>
      </div>
      <ul className="hw-list">
        {data.slice(0, 6).map((h) => {
          const d = due(h.due_date);
          const from = h.material_page_from ?? h.material_page_to;
          return (
            <li key={h.id} className={doneIds.includes(h.id) ? 'is-done' : ''}>
              <button type="button" className="hw-row__check" aria-label={`${h.material_title} 숙제 끝`} onClick={() => void finish(h)}>
                <svg viewBox="0 0 24 24" aria-hidden><circle cx="12" cy="12" r="10" /><path d="M7.5 12.5l3 3 6-6.5" /></svg>
              </button>
              <Link to="/tasks" className="hw-row">
                <span className="hw-row__top">
                  {h.academy && <span className="hw-row__academy">{h.academy}</span>}
                  <span className={`hw-row__due ${d.tone ? `is-${d.tone}` : ''}`}>{d.text}</span>
                </span>
                <b className="hw-row__book">{h.material_title}</b>
                <span className="hw-row__meta">{from === h.material_page_to ? `${h.material_page_to}${unit(h)}까지` : `${from}–${h.material_page_to}${unit(h)}`}{h.left > 0 ? ` · ${h.left}${unit(h)} 남음` : ' · 거의 끝'}</span>
                <span className="hw-row__bar" aria-hidden><i style={{ width: `${h.progress}%` }} /></span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
