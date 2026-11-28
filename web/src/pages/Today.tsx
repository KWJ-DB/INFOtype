import { useSwipeNav } from '../lib/gestures';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { TodayPlanList, type TodayPlan } from './materials-common';
import { CalendarClock, ClipboardList, Moon, Sun } from 'lucide-react';
import { get, post } from '../lib/api';
import { addDays, dday, diffDays, durationLabel, fromMinutes, longDate, mondayOf, shortDate, todayKST, WEEKDAYS } from '../lib/format';
import { blockTitle, type Block, type Dashboard, type Day, type StudyStats, type Task } from '../lib/types';
import { DailyWrapUp, DdayDialog, QuickLinks, useDdays } from '../components/study';
import { Empty, LoadError, Progress, Skeleton, useAction } from '../components/ui';
import { useSession } from '../lib/session';
import { useAllDoneCelebration } from '../components/Confetti';
import { QuickAdd, TaskDialog, TaskRow, useInvalidateTime } from '../components/tasks';
import { AdjustDialog, blockColor, useNowMinutes } from '../components/timeline';
import { MemoThumb } from '../components/drawing';
import { TimetableChanges } from '../components/neis';

export default function Today() {

  const today = todayKST();
  const { settings } = useSession();
  const navigate = useNavigate();
  const run = useAction();
  const invalidate = useInvalidateTime();
  const now = useNowMinutes();
  const [picked, setPicked] = useState<string | null>(null);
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
  // Once everything today is over, tomorrow is what I want to see.
  const todayDay = weekDays.find((item) => item.date === today);
  const tomorrowDay = weekDays.find((item) => item.date === addDays(today, 1));
  const todayOver = Boolean(todayDay) && todayDay!.blocks.some((b) => !b.cancelled && b.end != null) && !todayDay!.blocks.some((b) => !b.cancelled && b.end != null && b.end > now);
  const selectedDate = picked ?? (todayOver && tomorrowDay?.blocks.some((b) => !b.cancelled) ? tomorrowDay.date : today);
  const setSelectedDate = setPicked;
  // Swipe the timetable sideways to see the next or previous day.
  const daySwipe = useRef<HTMLElement>(null);
  const stepDay = (n: number) => { const to = addDays(selectedDate, n); if (weekDays.some((x) => x.date === to)) setPicked(to); };
  useSwipeNav(daySwipe, () => stepDay(1), () => stepDay(-1));
  const day = weekDays.find((item) => item.date === selectedDate) ?? weekDays.find((item) => item.date === today) ?? weekDays[0];
  const d = dash.data;

  const [adjusting, setAdjusting] = useState<Block | null>(null);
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
  const isPast = (b: Block) => selectedDayOffset < 0 || (selectedDate === today && b.end != null && b.end <= now);
  const isNow = (b: Block) => selectedDate === today && b.start != null && b.end != null && b.start <= now && now < b.end;
  const lessons = visibleBlocks.filter((b) => b.kind === 'lesson');
  const others = visibleBlocks.filter((b) => b.kind !== 'lesson');
  // One short word beside the row that matters: what is on now, and what comes next.
  const nextOther = selectedDate === today && !visibleBlocks.some(isNow) ? visibleBlocks.find((b) => b.start != null && b.start > now) : undefined;
  const rowStatus = (b: Block) => isNow(b) ? `${durationLabel((b.end as number) - now)} 남음` : b === nextOther ? `${durationLabel((b.start as number) - now)} 뒤` : '';
  // The live status belongs to today only; a selected future/past day has no current-time chip.
  const timed = selectedDate === today ? visibleBlocks.filter((b) => b.start != null && b.end != null && b.kind !== 'lunch') : [];
  const current = timed.filter((b) => (b.start as number) <= now && now < (b.end as number)).sort((a, b) => (b.start as number) - (a.start as number))[0];
  const upNext = timed.filter((b) => (b.start as number) > now).sort((a, b) => (a.start as number) - (b.start as number))[0];
  // One quiet line: what is on now (or that the time is free) and how long until it changes.
  const prevEnd = timed.filter((b) => (b.end as number) <= now).reduce((m, b) => Math.max(m, b.end as number), upNext ? (upNext.start as number) - 120 : now);
  const nowChip = current
    ? { label: '지금', what: blockTitle(current), time: `${durationLabel((current.end as number) - now)} 남음`, p: (now - (current.start as number)) / Math.max(1, (current.end as number) - (current.start as number)) }
    : upNext
      ? { label: '다음', what: blockTitle(upNext), time: `${durationLabel((upNext.start as number) - now)} 뒤`, p: (now - prevEnd) / Math.max(1, (upNext.start as number) - prevEnd) }
      : null;
  const freeLeft = day?.free.reduce((sum, [s, e]) => {
    if (selectedDayOffset < 0) return sum;
    if (selectedDayOffset > 0) return sum + Math.max(0, e - s);
    return sum + Math.max(0, e - Math.max(s, now));
  }, 0) ?? 0;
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
            {nowChip && (
              <span className="home-now">
                <span className="home-now__row">
                  <b>{nowChip.label}</b>
                  <span className="home-now__what">{nowChip.what}</span>
                  <em>{nowChip.time}</em>
                </span>
                <i className="home-now__bar" aria-hidden><i style={{ width: `${Math.round(Math.max(0, Math.min(1, nowChip.p)) * 100)}%` }} /></i>
              </span>
            )}
            <button className="dday-chip" onClick={() => setDdayOpen(true)} title="D-day 관리">
              {pinned ? <><b>{dday(pinned.date).replace('오늘', 'D-Day')}</b> {pinned.title}</> : '+ D-day'}
            </button>
          </div>
          <h1>
            {`${Number(today.slice(5, 7))}월 ${Number(today.slice(8, 10))}일 ${WEEKDAYS[new Date(`${today}T00:00:00Z`).getUTCDay()]}요일`}
          </h1>
        </div>
        <div className="stats stats--line">
          <div className="stat">
            <span>{d && todayTotal > 0 && todayOpen === 0 ? '할 일 끝' : '남은 할 일'}</span>
            <b>{d ? <>{todayOpen ?? 0}<small>/{todayTotal}</small></> : '–'}</b>
          </div>
          <Link to="/study" className="stat">
            <span>오늘 공부</span>
            <b>{study.data ? <>{durationLabel(study.data.todayMinutes)}<small>/{durationLabel(study.data.goalMinutes)}</small></> : '–'}</b>
          </Link>
          <div className="stat">
            <span>빈 시간</span>
            <b>{day ? durationLabel(freeLeft) : '–'}</b>
          </div>
        </div>
      </header>

      <TimetableChanges limit={3} />

      <div className="layout-2">
        <div className="stack-lg">
        <TodayManaged today={today} />
        <section className="panel" aria-labelledby="tl-title" ref={daySwipe}>
          <div className="panel-head">
            <h2 id="tl-title">{selectedDate === today ? '오늘 시간표' : selectedDayOffset === 1 ? '내일 시간표' : `${longDate(selectedDate)} 시간표`}</h2>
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
                {lessons.length > 0 && (
                  <div className="day-periods" style={{ '--n': Math.min(lessons.length, 7), '--m': lessons.length > 4 ? Math.ceil(lessons.length / 2) : lessons.length } as React.CSSProperties}>
                    {lessons.map((b) => (
                      <button key={b.id} className={`day-period${isNow(b) ? ' is-now' : isPast(b) ? ' is-past' : b === nextOther ? ' is-next' : ''}${b.changed ? ' is-changed' : ''}`} onClick={() => openBlock(b)}>
                        <span>{b.period ?? ''}</span>
                        <b>{blockTitle(b)}</b>
                        <small>{rowStatus(b) || (b.start != null ? fromMinutes(b.start) : '')}</small>
                        {isNow(b) && <i style={{ width: `${Math.min(100, Math.max(0, ((now - (b.start as number)) / Math.max(1, (b.end as number) - (b.start as number))) * 100))}%` }} />}
                      </button>
                    ))}
                  </div>
                )}
                {others.length > 0 && (
                  <div className="day-rows">
                    {others.map((b) => (
                      <button key={`${b.kind}-${b.id}`} className={`day-row${isNow(b) ? ' is-now' : isPast(b) ? ' is-past' : ''}`} onClick={() => openBlock(b)}>
                        <span className="day-row__time">{b.start == null ? '종일' : fromMinutes(b.start)}{b.end != null && b.start != null ? <small>{fromMinutes(b.end)}</small> : null}</span>
                        <i className="day-row__bar" style={{ background: blockColor(b, settings) || 'var(--blue)' }} aria-hidden />
                        <b>{blockTitle(b)}</b>
                        <em>{rowStatus(b)}</em>
                      </button>
                    ))}
                  </div>
                )}
                {visibleBlocks.length === 0 && <Empty title="일정이 없어요" action={<Link to="/schedule" className="btn btn-sm">시간표 관리</Link>} />}
              </>
            )}
          </div>
        </section>
        <TodayStudy stats={study.data} today={today} />
        </div>

        <div className="stack-lg">
          <section className="panel panel-flush">
            <div className="panel-head">
              <h2>할 일</h2>
              <div className="row">
                <button className="btn btn-sm" onClick={autoPlace} title="시간이 정해지지 않은 오늘 할 일을 빈 시간에 넣어요">
                  <CalendarClock /> 빈 시간에 배치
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
            <li key={h.id}>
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

/** Today's study at a glance: time against the goal, focus from the camera, the last seven days. */
function TodayStudy({ stats, today }: { stats?: StudyStats; today: string }) {
  const sessions = useQuery({ queryKey: ['study', 'sessions', today, 1], queryFn: () => get<{ focus?: { seconds: number; focused: number } | null }[]>(`/api/study/sessions?from=${today}&to=${today}`) });
  const watched = (sessions.data ?? []).filter((x) => x.focus && x.focus.seconds >= 60);
  const focusPct = watched.length ? Math.round((watched.reduce((a, x) => a + x.focus!.focused, 0) / Math.max(1, watched.reduce((a, x) => a + x.focus!.seconds, 0))) * 100) : null;
  const goal = stats?.goalMinutes || 180, done = stats?.todayMinutes ?? 0;
  const pct = Math.min(1, done / Math.max(1, goal));
  const days = (stats?.days ?? []).slice(-7);
  const max = Math.max(goal, ...days.map((d) => d.minutes), 1);
  const R = 34, C = 2 * Math.PI * R;
  return (
    <section className="panel today-study">
      <div className="panel-head"><h2>오늘 공부</h2><Link to="/study" className="link-btn small">기록</Link></div>
      <div className="panel-body ts-body">
        <div className="ts-ring">
          <svg viewBox="0 0 84 84" aria-hidden>
            <circle cx="42" cy="42" r={R} className="ts-track" />
            <circle cx="42" cy="42" r={R} className="ts-val" style={{ strokeDasharray: `${pct * C} ${C}` }} />
          </svg>
          <div className="ts-ring__in"><b className="num">{Math.round(pct * 100)}</b><small>%</small></div>
        </div>
        <dl className="ts-figs">
          <div><dt>공부</dt><dd className="num">{durationLabel(done) || '0분'}</dd></div>
          <div><dt>목표</dt><dd className="num">{durationLabel(goal)}</dd></div>
          <div><dt>집중</dt><dd className="num">{focusPct == null ? '-' : `${focusPct}%`}</dd></div>
          <div><dt>연속</dt><dd className="num">{stats?.streak ?? 0}일</dd></div>
        </dl>
        {days.length > 0 && (
          <div className="ts-week" aria-label="최근 7일">
            {days.map((d) => (
              <div key={d.date} className={`ts-day${d.date === today ? ' is-today' : ''}`}>
                <div className="ts-day__bar"><i style={{ height: `${Math.max(4, (d.minutes / max) * 100)}%` }} /></div>
                <span>{['일', '월', '화', '수', '목', '금', '토'][new Date(`${d.date}T00:00:00+09:00`).getDay()]}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

type ManagedPeriod = { n: number; start: string; end: string; status: 'done' | 'missed' | 'school' | 'away' | 'upcoming' | 'now' | 'free'; studied: number; cafe: number; reason: string; note: string };
const MSTAT: Record<ManagedPeriod['status'], string> = { done: '공부함', missed: '안 함', school: '학교', away: '일정', upcoming: '', now: '지금', free: '' };
/** 관리형: today's periods at a glance (and the iPad's kiosk screen). */
function TodayManaged({ today }: { today: string }) {
  const q = useQuery({ queryKey: ['managed-day', today], queryFn: () => get<ManagedPeriod[]>(`/api/managed/day?date=${today}`), refetchInterval: 120_000, staleTime: 60_000 });
  const list = (q.data ?? []).filter((p) => p.status !== 'free');
  if (!list.length) return null;
  const counted = list.filter((p) => p.status === 'done' || p.status === 'missed');
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>관리 교시 <span className="muted num" style={{ fontWeight: 600 }}>{counted.filter((p) => p.status === 'done').length}/{counted.length}</span></h2>
        <a href="/kiosk" className="btn btn-sm">키오스크</a>
      </div>
      <div className="panel-body">
        <ul className="tm-periods">
          {list.map((p) => (
            <li key={p.n} className={`is-${p.status}`}>
              <b>{p.n}교시</b>
              <span className="num">{p.start}</span>
              <em>{MSTAT[p.status] || (p.status === 'upcoming' ? '예정' : '')}</em>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
