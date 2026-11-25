import type { WatchReport } from '../lib/studyWatch';
import { BookOmr, type AnswerData } from '../components/BookOmr';
import { StartStudyDialog } from '../components/StudyTimer';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Play, Star, Trash2 } from 'lucide-react';
import { del, get } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, diffDays, durationLabel, longDate, mondayOf, shortDate, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import type { StudySession, StudyStats } from '../lib/types';
import { Skeleton, useAction } from '../components/ui';
import { subjectColor } from '../lib/colors';
import { ConfettiBurst } from '../components/Confetti';


/** Study time as H:MM, the way study timers show it. */
const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

export default function Study() {
  const [starting, setStarting] = useState(false);
  const { settings } = useSession();
  const run = useAction();
  const qc = useQueryClient();
  const today = todayKST();
  const stats = useQuery({ queryKey: ['study', 'stats'], queryFn: () => get<StudyStats>('/api/study/stats?days=14') });
  const [month, setMonth] = useState(today.slice(0, 7));
  const [picked, setPicked] = useState(today);
  const first = `${month}-01`;
  const gridStart = mondayOf(first);
  const nextMonth = (() => { const d = new Date(`${first}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); })();
  const gridEnd = addDays(nextMonth, -1);
  const cells = Math.ceil((diffDays(gridStart, gridEnd) + 1) / 7) * 7;
  const sessions = useQuery({ queryKey: ['study', 'sessions', gridStart, cells], queryFn: () => get<StudySession[]>(`/api/study/sessions?from=${gridStart}&to=${addDays(gridStart, cells - 1)}`) });
  const byDay = new Map<string, StudySession[]>();
  for (const x of sessions.data ?? []) byDay.set(x.date, [...(byDay.get(x.date) ?? []), x]);
  const total = (d: string) => (byDay.get(d) ?? []).reduce((a, x) => a + x.minutes, 0);
  const monthTotal = Array.from({ length: cells }, (_, i) => addDays(gridStart, i)).filter((d) => d.startsWith(month)).reduce((a, d) => a + total(d), 0);
  const studiedDays = Array.from({ length: cells }, (_, i) => addDays(gridStart, i)).filter((d) => d.startsWith(month) && total(d) > 0).length;
  const shift = (n: number) => { const d = new Date(`${first}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); setMonth(d.toISOString().slice(0, 7)); };
  const [span, setSpan] = useState<'day' | 'week' | 'month'>('day');
  const hms = (m: number) => `${hm(m)}:00`;
  const spanDays = span === 'day' ? [picked] : span === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(mondayOf(picked), i)) : Array.from({ length: cells }, (_, i) => addDays(gridStart, i)).filter((d) => d.startsWith(month));
  const spanSessions = spanDays.flatMap((d) => byDay.get(d) ?? []);
  const spanTotal = spanSessions.reduce((a, x) => a + x.minutes, 0);
  const spanTitle = span === 'day' ? longDate(picked) : span === 'week' ? `${shortDate(spanDays[0])} – ${shortDate(spanDays[6])}` : `${Number(month.slice(5))}월`;
  const spanStats: [string, string][] = span === 'day'
    ? [
        ['총 공부 시간', hms(spanTotal)],
        ['최대 집중 시간', hms(Math.max(0, ...spanSessions.map((x) => x.minutes)))],
      ]
    : (() => {
        const per = spanDays.map((d) => total(d));
        const studied = per.filter((m) => m > 0).length;
        return [
          ['총 공부 시간', hms(spanTotal)],
          ['하루 평균', hms(studied ? Math.round(spanTotal / studied) : 0)],
          ['공부한 날', `${studied}일`],
          ['가장 많이 한 날', hms(Math.max(0, ...per))],
        ];
      })();
  const dayList = (byDay.get(picked) ?? []).slice().sort((a, b) => a.started_at.localeCompare(b.started_at));

  const s = stats.data;
  const todayTotal = s?.todayMinutes ?? 0;
  const goal = s?.goalMinutes ?? settings.dailyStudyGoal;
  const pct = Math.min(1, todayTotal / Math.max(1, goal));
  const maxDay = Math.max(goal, ...(s?.days.map((d) => d.minutes) ?? [0]));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>공부 기록</h1>
        </div>
        <div className="page-actions"><button className="btn btn-primary" onClick={() => setStarting(true)}><Play /> 공부 시작</button></div>
        {starting && <StartStudyDialog onClose={() => setStarting(false)} />}
      </div>

      <section className="panel panel-pad study-summary">
        <div className="study-today">
          <span className="small muted">오늘 공부</span>
          <b className="num">{hm(todayTotal)}</b>
          <div className="progress"><i style={{ width: `${pct * 100}%` }} /></div>
          <span className="tiny muted">목표 {durationLabel(goal)} · {Math.round(pct * 100)}%</span>
          <StreakBadge days={s?.streak ?? 0} />
        </div>
        <div className="study-figs">
          <div><span>이번 주</span><b className="num">{hm(s?.weekMinutes ?? 0)}</b></div>
          <div><span>{Number(month.slice(5))}월</span><b className="num">{hm(monthTotal)}</b></div>
          <div><span>공부한 날</span><b className="num">{studiedDays}일</b></div>
          <div><span>연속</span><b className="num">{s?.streak ?? 0}일</b></div>
        </div>
      </section>

      <div className="study-layout">
        <div className="stack-lg">
            <section className="panel">
              <div className="panel-head">
                <div className="row">
                  <button className="icon-btn sm" onClick={() => shift(-1)} aria-label="이전 달"><ChevronLeft /></button>
                  <h2 className="num">{month.slice(0, 4)}년 {Number(month.slice(5))}월</h2>
                  <button className="icon-btn sm" onClick={() => shift(1)} aria-label="다음 달"><ChevronRight /></button>
                </div>
                <span className="small muted">{month !== today.slice(0, 7) && <button className="link-btn" onClick={() => { setMonth(today.slice(0, 7)); setPicked(today); }}>이번 달</button>}</span>
              </div>
              <div className="panel-body">
                <div className="study-cal">
                  {[1, 2, 3, 4, 5, 6, 0].map((w) => <span key={w} className="study-cal-head">{WEEKDAYS[w]}</span>)}
                  {Array.from({ length: cells }, (_, i) => addDays(gridStart, i)).map((d) => {
                    const m = total(d);
                    // Darkness follows the minutes studied against the daily goal, continuously.
                    const inMonth = d.startsWith(month);
                    const p = m === 0 || !inMonth ? 0 : Math.round(4 + 18 * Math.min(1, m / Math.max(1, goal)));
                    return (
                      <button key={d} style={{ '--p': `${p}%` } as React.CSSProperties} className={`study-day ${d.startsWith(month) ? '' : 'is-out'} ${d === today ? 'is-today' : ''} ${d === picked ? 'is-picked' : ''}`} onClick={() => setPicked(d)} aria-label={`${d} ${durationLabel(m) || '기록 없음'}`}>
                        <b className="num"><span>{Number(d.slice(8))}</span></b>
                        <small className="num">{m > 0 && inMonth ? hm(m) : ''}</small>
                      </button>
                    );
                  })}
                </div>
                <div className="segmented study-span" role="tablist" aria-label="기간">
                  {(['day', 'week', 'month'] as const).map((k) => (
                    <button key={k} role="tab" aria-selected={span === k} onClick={() => setSpan(k)}>{{ day: '일', week: '주', month: '월' }[k]}</button>
                  ))}
                </div>
                <p className="study-span-title">{spanTitle}</p>
                <div className="study-stats">
                  {spanStats.map(([k, v]) => <div key={k}><span>{k}</span><b className="num">{v}</b></div>)}
                </div>
              </div>
            </section>
            <section className="panel">
              <div className="panel-head"><h2>이번 주 과목별</h2></div>
              <div className="panel-body stack-sm">
                {!s?.weekSubjects.length ? <p className="muted small">아직 기록이 없어요.</p> : s.weekSubjects.map((x) => (
                  <div key={x.subject} className="stack-sm" style={{ gap: 4 }}>
                    <div className="between small"><span className="row"><i className="dot" style={{ background: subjectColor(settings.subjects, x.subject) }} />{x.subject === '그린램프' ? '그린램프 (과목 미정)' : x.subject}</span><span className="num muted">{durationLabel(x.minutes)}</span></div>
                    <div className="progress"><i style={{ width: `${(x.minutes / s.weekSubjects[0].minutes) * 100}%`, background: subjectColor(settings.subjects, x.subject) }} /></div>
                  </div>
                ))}
              </div>
            </section>
            <section className="panel">
              <div className="panel-head"><h2>최근 2주</h2><span className="small muted">이번 주 {durationLabel(s?.weekMinutes ?? 0)}</span></div>
              <div className="panel-body">
                {!s ? <Skeleton h={160} /> : (
                  <div className="bars" role="img" aria-label="최근 2주 일별 공부 시간">
                    <div className="bar-goal" style={{ bottom: `calc(20px + (100% - 36px) * ${goal / maxDay})` }}><span>목표</span></div>
                    {s.days.map((d) => (
                      <div key={d.date} className={`bar ${d.date === today ? 'is-today' : ''}`} title={`${shortDate(d.date)} ${durationLabel(d.minutes)}`}>
                        <i style={{ height: `${(d.minutes / maxDay) * 100}%`, background: d.minutes >= goal ? 'var(--ok)' : undefined }} />
                        <span>{WEEKDAYS[weekdayOf(d.date)]}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
        </div>
        <div className="stack-lg">
          <section className="panel panel-flush">
            <div className="panel-head"><h2>{picked === today ? '오늘' : longDate(picked)} 기록</h2><span className="small muted num">{durationLabel(total(picked)) || '0분'}</span></div>
            {!dayList.length ? <p className="muted small" style={{ padding: '0 16px 16px' }}>이 날은 기록이 없어요.</p> : (
              <div className="sl-list">
                {dayList.map((x) => {
                  const hm = (v: string) => new Date(v).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
                  return (
                    <div key={x.id} className="sl-row">
                      <span className="sl-bar" style={{ background: subjectColor(settings.subjects, x.subject) }} />
                      <div className="sl-main">
                        <div className="sl-top">
                          <b className="sl-subject">{x.subject === '그린램프' ? '그린램프' : x.subject || '기타'}</b>
                          <span className="sl-dur num">{durationLabel(x.minutes)}</span>
                        </div>
                        <span className="sl-time num">{hm(x.started_at)} – {hm(x.ended_at)}</span>
                        {x.focus && <SessionFocus f={x.focus} start={x.started_at} end={x.ended_at} />}
                      </div>
                      <button className="icon-btn sm sl-del" aria-label="기록 삭제" onClick={async () => { if (await run(() => del(`/api/study/sessions/${x.id}`), '삭제했어요.')) { qc.invalidateQueries({ queryKey: ['study'] }); qc.invalidateQueries({ queryKey: ['planner'] }); } }}><Trash2 /></button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          <FocusStats sessions={sessions.data ?? []} />
        </div>
      </div>
      <StudyRecap />
      <BookStats />
    </div>
  );
}

const MILESTONES = [3, 7, 14, 30, 50, 100];
/** 배지 획득: 3일 이상 이어서 공부하면 배지가 보이고, 3·7·14·30일 같은 고비를 처음 넘은 날 한 번 축하해요. */
function StreakBadge({ days }: { days: number }) {
  const [burst, setBurst] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const hit = [...MILESTONES].reverse().find((m) => days >= m) ?? 0;
  useEffect(() => {
    if (!hit) return;
    const key = `infotype.streakBadge.${hit}`;
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, '1'); } catch { return; }
    const r = ref.current?.getBoundingClientRect();
    if (r) setBurst({ x: r.left + 22, y: r.top + 22 });
  }, [hit]);
  if (days < 3) return null;
  return (
    <div ref={ref} className="streak-badge" title={`${days}일 연속 공부`}>
      <span className="streak-badge__medal"><Star size={18} strokeWidth={2.2} /></span>
      <span><b>{days}일 연속</b><small>{hit >= 7 ? `${hit}일 배지를 얻었어요` : '이어서 공부하는 중'}</small></span>
      {burst && <ConfettiBurst x={burst.x} y={burst.y} onDone={() => setBurst(null)} />}
    </div>
  );
}

type Recap = { today: string; monday: string; heat: { date: string; minutes: number }[]; week: { date: string; minutes: number | null; done: number }[]; weekMinutes: number; lastWeekMinutes: number; tasksDone: number; homeworkDone: number; best: { date: string; minutes: number } | null; maxDay: number };

/** 이번 주 정리 + 공부 잔디(26주): how this week went against last week, and every day's study as a square. */
function StudyRecap() {
  const { data } = useQuery({ queryKey: ['study', 'recap'], queryFn: () => get<Recap>('/api/study/recap') });
  if (!data) return null;
  const diff = data.weekMinutes - data.lastWeekMinutes;
  const maxWeek = Math.max(60, ...data.week.map((w) => w.minutes ?? 0));
  const level = (m: number) => (m <= 0 ? 0 : m < 30 ? 1 : m < 90 ? 2 : m < 180 ? 3 : 4);
  // Columns are weeks (Monday on top), like a contribution graph.
  const cols: { date: string; minutes: number }[][] = [];
  data.heat.forEach((h, i) => { const c = Math.floor(i / 7); (cols[c] ??= []).push(h); });
  return (
    <section className="panel recap">
      <div className="panel-head"><h2>이번 주 정리</h2><span className="small muted">{shortDate(data.monday)}부터</span></div>
      <div className="panel-pad">
        <div className="recap-top">
          <div><b className="num">{durationLabel(data.weekMinutes)}</b><span>공부</span></div>
          <div><b className={`num ${diff >= 0 ? 'is-up' : 'is-down'}`}>{diff >= 0 ? '+' : '−'}{durationLabel(Math.abs(diff))}</b><span>지난주보다</span></div>
          <div><b className="num">{data.tasksDone}</b><span>끝낸 할 일</span></div>
          <div><b className="num">{data.homeworkDone}</b><span>끝낸 숙제</span></div>
        </div>
        <div className="recap-bars" aria-label="요일별 공부 시간">
          {data.week.map((w) => (
            <div key={w.date} className={`recap-bar ${w.date === data.today ? 'is-today' : ''} ${w.minutes == null ? 'is-future' : ''}`}>
              <i style={{ height: `${w.minutes ? Math.max(6, (w.minutes / maxWeek) * 100) : 4}%` }} title={w.minutes != null ? durationLabel(w.minutes) : ''} />
              <span>{WEEKDAYS[weekdayOf(w.date)]}</span>
            </div>
          ))}
        </div>
        {data.best && <p className="small muted recap-best">가장 많이 한 날 · {shortDate(data.best.date)} {durationLabel(data.best.minutes)}</p>}
        <h3 className="recap-h">공부 잔디</h3>
        <div className="heat" role="img" aria-label="지난 26주 공부 기록" ref={(el) => { if (el) el.scrollLeft = el.scrollWidth; }}>
          {cols.map((col, ci) => (
            <div className="heat-col" key={ci}>
              {col.map((h) => <i key={h.date} className={`heat-cell l${level(h.minutes)} ${h.date === data.today ? 'is-today' : ''}`} title={`${shortDate(h.date)} ${durationLabel(h.minutes)}`} />)}
            </div>
          ))}
        </div>
        <div className="heat-legend"><span>적게</span>{[0, 1, 2, 3, 4].map((l) => <i key={l} className={`heat-cell l${l}`} />)}<span>많이</span></div>
      </div>
    </section>
  );
}

type AnswerBook = { id: string; title: string; keys: number; last_at: string | null };
/** 문제집 채점 기록: pick a book, see how its 회차 went (marking happens where the book is studied). */
function BookStats() {
  const { data: books } = useQuery({ queryKey: ['answer-books'], queryFn: () => get<AnswerBook[]>('/api/materials/answer-books') });
  const [picked, setPicked] = useState<string>(() => { try { return localStorage.getItem('study.book') || ''; } catch { return ''; } });
  if (!books?.length) return null;
  const book = books.find((b) => b.id === picked) ?? books[0];
  const pick = (id: string) => { setPicked(id); try { localStorage.setItem('study.book', id); } catch { /* storage off */ } };
  return (
    <section className="panel book-stats">
      <div className="panel-head"><h2>문제집</h2></div>
      <div className="panel-body stack">
        <select className="input book-stats__select" value={book.id} onChange={(e) => pick(e.target.value)} aria-label="문제집">
          {books.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
        </select>
        <BookOmr key={book.id} readOnly api={{
          keys: () => get<AnswerData>(`/api/materials/${book.id}/answers`),
          mark: () => Promise.reject(new Error('')),
        }} />
      </div>
    </section>
  );
}

/* What the camera saw ------------------------------------------------------------- */
const LOST: { key: 'away' | 'phone' | 'drowsy' | 'looking' | 'stranger'; label: string; times: keyof WatchReport; color: string }[] = [
  { key: 'away', label: '자리 비움', times: 'awayTimes', color: '#ff3b30' },
  { key: 'phone', label: '폰', times: 'phoneTimes', color: '#ff9f0a' },
  { key: 'drowsy', label: '졸음', times: 'drowsyTimes', color: '#bf5af2' },
  { key: 'looking', label: '딴 곳', times: 'lookingTimes', color: '#ffd60a' },
  { key: 'stranger', label: '다른 사람', times: 'strangerTimes', color: '#8e8e93' },
];
const kindColor = (k: string) => LOST.find((l) => l.key === k || (k === 'asleep' && l.key === 'drowsy'))?.color ?? '#8e8e93';
const mins = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)}시간 ${Math.round((sec % 3600) / 60)}분` : sec >= 60 ? `${Math.round(sec / 60)}분` : `${Math.round(sec)}초`);

/** One sitting: its focus score, what broke it, and a bar along the sitting showing when. */
function SessionFocus({ f, start, end }: { f: WatchReport; start: string; end: string }) {
  const t0 = Date.parse(start), span = Math.max(1, Date.parse(end) - t0);
  const parts = LOST.filter((l) => Number(f[l.key] ?? 0) >= 5);
  return (
    <div className="sf">
      <div className="sf-bar" aria-hidden>
        {f.events.map((e, i) => {
          const left = Math.max(0, Math.min(100, ((e.at - t0) / span) * 100));
          const width = Math.max(0.8, Math.min(100 - left, ((e.sec * 1000) / span) * 100));
          return <i key={i} style={{ left: `${left}%`, width: `${width}%`, background: kindColor(e.kind) }} />;
        })}
      </div>
      <div className="sf-chips">
        {f.score != null && <span className={`sf-score${f.score < 70 ? ' is-low' : ''}`}>{f.score}%</span>}
        {parts.map((l) => <span key={l.key} className="sf-chip"><i style={{ background: l.color }} />{l.label} {mins(Number(f[l.key] ?? 0))}</span>)}
      </div>
    </div>
  );
}

/** The days shown: focus over all watched sittings, where the lost time went, and day by day. */
function FocusStats({ sessions }: { sessions: { date: string; focus?: WatchReport | null }[] }) {
  const watched = sessions.filter((x) => x.focus && x.focus.seconds >= 60);
  if (!watched.length) return null;
  const sum = (k: keyof WatchReport) => watched.reduce((a, x) => a + Number(x.focus![k] ?? 0), 0);
  const total = sum('seconds'), focused = sum('focused');
  const score = Math.round((focused / Math.max(1, total)) * 100);
  const longest = Math.max(...watched.map((x) => x.focus!.longestFocus));
  const lost = LOST.map((l) => ({ ...l, sec: sum(l.key), n: sum(l.times) })).filter((l) => l.sec >= 1 || l.n > 0);
  const lostTotal = Math.max(1, lost.reduce((a, l) => a + l.sec, 0));
  const days = new Map<string, { s: number; f: number }>();
  for (const x of watched) { const d = days.get(x.date) ?? { s: 0, f: 0 }; d.s += x.focus!.seconds; d.f += x.focus!.focused; days.set(x.date, d); }
  const dayList = [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).slice(-7);
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const R = 46, C = 2 * Math.PI * R;
  const tone = score >= 85 ? '#34c759' : score >= 70 ? '#0a84ff' : '#ff9f0a';
  return (
    <section className="panel focus-analysis">
      <div className="panel-head"><h2>집중 분석</h2></div>
      <div className="panel-body">
        <div className="fs-hero">
          <svg className="fs-ring" viewBox="0 0 120 120" aria-label={`집중 ${score}%`}>
            <circle cx="60" cy="60" r={R} className="fs-ring__track" />
            <circle cx="60" cy="60" r={R} className="fs-ring__value" style={{ stroke: tone, strokeDasharray: `${(score / 100) * C} ${C}` }} />
            <text x="60" y="60" textAnchor="middle" dominantBaseline="central" className="fs-ring__num">{score}<tspan className="fs-ring__pct">%</tspan></text>
          </svg>
          <dl className="fs-tiles">
            <div><dt>집중</dt><dd className="num">{mins(focused)}</dd></div>
            <div><dt>놓친 시간</dt><dd className="num">{mins(Math.max(0, total - focused))}</dd></div>
            <div><dt>최장 집중</dt><dd className="num">{mins(longest)}</dd></div>
            <div><dt>자동 정지</dt><dd className="num">{sum('autoPauses')}번</dd></div>
          </dl>
        </div>
        {lost.length > 0 && (
          <div className="fs-block">
            <div className="fs-stack" aria-hidden>{lost.map((l) => <i key={l.key} style={{ flexGrow: l.sec, background: l.color }} />)}</div>
            <ul className="fs-legend">
              {lost.map((l) => (
                <li key={l.key}>
                  <i style={{ background: l.color }} />
                  <span>{l.label}</span>
                  <span className="num muted">{l.n}번</span>
                  <b className="num">{mins(l.sec)}</b>
                  <span className="num muted fs-share">{Math.round((l.sec / lostTotal) * 100)}%</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {dayList.length > 1 && (
          <div className="fs-block fs-days" aria-label="날짜별 집중">
            {dayList.map(([d, v]) => {
              const p = Math.round((v.f / Math.max(1, v.s)) * 100);
              const wd = WD[new Date(`${d}T00:00:00+09:00`).getDay()];
              return (
                <div key={d} className="fs-day">
                  <span className="num fs-day__v">{p}</span>
                  <div className="fs-day__bar"><i style={{ height: `${Math.max(6, p)}%`, background: p >= 85 ? '#34c759' : p >= 70 ? '#0a84ff' : '#ff9f0a' }} /></div>
                  <span className="fs-day__d">{wd}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
