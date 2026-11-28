import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell, BellOff, BookOpen, CalendarDays, Check, Clock, DoorOpen, Flag, Repeat, ShieldCheck, X } from 'lucide-react';
import { disablePush, enablePush, pushOn } from '../lib/push';
import { NoticePopups, type Notice } from '../components/NoticePopups';

type Row = { title: string; start: string | null; end: string | null; minutes: number; status: 'done' | 'missed' | 'late' | 'open'; note?: string };
type Group = 'school' | 'academy' | 'home';
type Block = { start: string; end: string; title: string; period: number | null; group: Group; changed: boolean };
type Day = { date: string; tasks: Row[]; done: number; missed: number; visits: { in: string; out: string; minutes: number; error: number }[]; studied: number; managed: [string, string][]; schedule: Block[]; allDay: { title: string; group: Group }[] };
type Upcoming = { date: string; title: string; kind: 'exam' | 'performance' | 'national' | 'other'; done: boolean };
type Req = { id: string; summary: string; status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'failed'; result: string; created_at: string };
type View = {
  name: string; today: string; days: Day[]; viewer: string; key: string; approver: boolean; claimed: boolean; requests: Req[];
  upcoming: Upcoming[]; routines: { title: string; weekdays: number[]; minutes: number }[];
  recurring: { title: string; category: string; weekday: number; start: string; end: string }[];
  vocab: { title: string; total: number; mastered: number; learning: number }[];
  managed: { times: [string, string][]; days: Record<string, number[]> } | null;
};
type Tab = 'day' | 'week' | 'plan';
const GROUP: Record<Group, string> = { school: '학교', academy: '학원', home: '집' };
const KIND: Record<Upcoming['kind'], string> = { exam: '지필고사', performance: '수행평가', national: '국가시험', other: '일정' };
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const between = (a: string, b: string) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5);

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const dayLabel = (d: string, today: string) => {
  const [y, m, dd] = d.split('-').map(Number);
  const wd = WD[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()];
  return { top: d === today ? '오늘' : wd, num: `${m}/${dd}` };
};
const dur = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);
const STATUS: Record<Row['status'], string> = { done: '완료', missed: '안 함', late: '늦게 완료', open: '예정' };

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error ?? data?.message ?? '불러오지 못했어요.');
  return data as T;
}

/** 학부모 확인: read-only, opened by the link the student made. */
export default function Parent({ token }: { token: string }) {
  const q = useQuery({ queryKey: ['parent', token], queryFn: () => call<View>(`/api/parent-view/${token}`), refetchInterval: 60_000, refetchOnWindowFocus: true, retry: (n, e) => n < 1 && !/찾을 수 없/.test((e as Error).message) });
  const [pick, setPick] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('day');
  const strip = useRef<HTMLElement>(null);
  const [push, setPush] = useState<boolean | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // its own home-screen app (the start page is this link)
  useEffect(() => {
    document.title = '공부 확인';
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) { link = document.createElement('link'); link.rel = 'manifest'; document.head.appendChild(link); }
    link.href = `/api/parent-view/${token}/manifest.webmanifest`;
    void pushOn().then(setPush);
  }, [token]);

  const [code, setCode] = useState('');
  const [shownCode, setShownCode] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const loadNotices = useMemo(() => (after: string) => call<Notice[]>(`/api/parent-view/${token}/notices?after=${encodeURIComponent(after)}`).then((l) => { if (l.length) void q.refetch(); return l; }), [token]); // eslint-disable-line react-hooks/exhaustive-deps
  async function claim(withCode?: string) {
    setMsg(null);
    try { await call(`/api/parent-view/${token}/approver`, withCode ? { code: withCode } : {}); setCode(''); await q.refetch(); } catch (e) { setMsg((e as Error).message); }
  }
  async function verdict(id: string, approve: boolean) {
    setBusy(id);
    try { const r = await call<{ status: string; error?: string }>(`/api/parent-view/${token}/requests/${id}/${approve ? 'approve' : 'reject'}`, {}); if (r.error) setMsg(r.error); await q.refetch(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(null); }
  }
  const v = q.data;
  const day = useMemo(() => v?.days.find((d) => d.date === (pick ?? v.today)) ?? v?.days[0], [v, pick]);
  useEffect(() => { strip.current?.querySelector<HTMLElement>('.is-today')?.scrollIntoView({ inline: 'center', block: 'nearest' }); }, [tab, Boolean(v)]);

  async function toggle() {
    if (!v) return;
    setMsg(null);
    if (push) { await disablePush((endpoint) => call(`/api/parent-view/${token}/unsubscribe`, { endpoint })); setPush(false); return; }
    const err = await enablePush(v.key, (sub) => call(`/api/parent-view/${token}/subscribe`, sub)).catch((e: Error) => e.message);
    if (err) setMsg(err); else setPush(true);
  }

  if (q.isLoading) return <div className="pv"><div className="pv-skel" /></div>;
  if (q.isError || !v || !day) return <div className="pv"><div className="pv-empty"><b>열 수 없는 링크예요</b><span>{(q.error as Error)?.message}</span></div></div>;

  const now = dayLabel(day.date, v.today);
  return (
    <div className="pv">
      <header className="pv-head">
        <div>
          <h1>{v.name}</h1>
          <span>{now.top === '오늘' ? '오늘' : `${now.num} (${now.top})`}</span>
        </div>
        <button className={`pv-bell${push ? ' is-on' : ''}`} onClick={() => void toggle()} aria-label={push ? '알림 끄기' : '알림 받기'}>
          {push ? <Bell /> : <BellOff />}<span>{push ? '알림 켜짐' : '알림 받기'}</span>
        </button>
      </header>
      {msg && <p className="pv-msg">{msg}</p>}
      <NoticePopups load={loadNotices} storeKey={`infotype.pnotice.${token}`} />

      {(v.requests.some((r) => r.status === 'pending') || !v.claimed || v.approver) && (
        <section className="pv-card pv-approve">
          <h2><ShieldCheck /> 계획 변경</h2>
          {!v.approver && (!v.claimed ? (
            <button className="btn btn-primary" onClick={() => void claim()}>이 기기에서 승인하기</button>
          ) : (
            <form className="pv-code" onSubmit={(e) => { e.preventDefault(); void claim(code); }}>
              <input className="input" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="승인 기기의 코드 6자리" aria-label="코드" />
              <button className="btn" disabled={code.length !== 6}>등록</button>
            </form>
          ))}
          {v.requests.length ? (
            <ul className="pv-reqs">
              {v.requests.map((r) => (
                <li key={r.id} className={`is-${r.status}`}>
                  <span className="pv-req__t">{r.summary}{r.status === 'failed' && r.result ? <small>{r.result}</small> : null}</span>
                  {r.status === 'pending' && v.approver ? (
                    <span className="pv-req__go">
                      <button className="btn btn-sm" disabled={busy === r.id} onClick={() => void verdict(r.id, false)}>거절</button>
                      <button className="btn btn-sm btn-primary" disabled={busy === r.id} onClick={() => void verdict(r.id, true)}>승인</button>
                    </span>
                  ) : <span className="pv-req__s">{{ pending: '대기', approved: '승인', rejected: '거절', cancelled: '취소', failed: '실패' }[r.status]}</span>}
                </li>
              ))}
            </ul>
          ) : v.approver ? <p className="pv-none">요청 없음</p> : null}
          {v.approver && (shownCode
            ? <p className="pv-msg">다른 기기 코드 <b className="num">{shownCode}</b> · 10분</p>
            : <button className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={async () => { try { setShownCode((await call<{ code: string }>(`/api/parent-view/${token}/approver-code`, {})).code); } catch (e) { setMsg((e as Error).message); } }}>다른 기기 추가</button>)}
        </section>
      )}

      <div className="pv-seg" role="tablist">
        {([['day', '하루'], ['week', '일주일'], ['plan', '계획']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === 'day' && <>
        <nav className="pv-days" aria-label="날짜" ref={strip}>
          {v.days.map((d) => {
            const l = dayLabel(d.date, v.today);
            const ahead = d.date > v.today;
            return (
              <button key={d.date} className={`pv-day${d.date === day.date ? ' is-on' : ''}${d.date === v.today ? ' is-today' : ''}${ahead ? ' is-ahead' : ''}`} onClick={() => setPick(d.date)} aria-pressed={d.date === day.date}>
                <small>{l.top}</small><b>{l.num.split('/')[1]}</b>
                <i className={d.missed ? 'is-x' : d.done && !ahead ? 'is-ok' : ''} />
              </button>
            );
          })}
        </nav>

        {day.date <= v.today && (
          <section className="pv-stats">
            <div><b>{day.done}</b><span>완료</span></div>
            <div className={day.missed ? 'is-x' : ''}><b>{day.missed}</b><span>안 함</span></div>
            <div><b>{dur(day.studied)}</b><span>공부</span></div>
          </section>
        )}

        <section className="pv-card">
          <h2><CalendarDays /> 시간표</h2>
          {day.allDay.length > 0 && <div className="pv-chips">{day.allDay.map((a, i) => <span key={i} className={`g-${a.group}`}>{a.title}</span>)}</div>}
          {day.schedule.length ? (
            <ul className="pv-sched">
              {day.schedule.map((b, i) => (
                <li key={i} className={`g-${b.group}`}>
                  <span className="pv-time">{b.start}<small>{b.end}</small></span>
                  <span className="pv-title">{b.period ? <em className="num">{b.period}교시</em> : null}{b.title}{b.changed ? <small className="pv-changed">변경</small> : null}</span>
                  <span className="pv-tag">{GROUP[b.group]}</span>
                </li>
              ))}
            </ul>
          ) : !day.allDay.length ? <p className="pv-none">일정 없음</p> : null}
        </section>

        <section className="pv-card">
          <h2><Clock /> 할 일</h2>
          {day.tasks.length ? (
            <ul className="pv-tasks">
              {day.tasks.map((t, i) => (
                <li key={i} className={`is-${t.status}`}>
                  <span className="pv-time">{t.start ? <>{t.start}<small>{t.end}</small></> : <small>시간 없음</small>}</span>
                  <span className="pv-title">{t.title}</span>
                  <span className="pv-mark" aria-label={STATUS[t.status]}>{t.status === 'done' ? <Check /> : t.status === 'missed' ? <X /> : t.status === 'late' ? <><X /><small>늦게</small></> : <small>예정</small>}</span>
                </li>
              ))}
            </ul>
          ) : <p className="pv-none">할 일 없음</p>}
        </section>

        {day.date <= v.today && (
          <section className="pv-card">
            <h2><DoorOpen /> 독서실</h2>
            {day.visits.length ? (
              <ul className="pv-visits">
                {day.visits.map((x, i) => (
                  <li key={i}><b>{x.in}</b><span className="pv-arrow" aria-hidden /><b>{x.out}</b><small>{dur(x.minutes)}</small></li>
                ))}
              </ul>
            ) : <p className="pv-none">기록 없음</p>}
          </section>
        )}

        {day.managed.length > 0 && (
          <section className="pv-card">
            <h2>관리 시간</h2>
            <div className="pv-slots">{day.managed.map(([s, e], i) => <span key={i}>{s}–{e}</span>)}</div>
          </section>
        )}
      </>}

      {tab === 'week' && <>
        <section className="pv-card">
          <h2><Clock /> 최근 7일 공부</h2>
          <Bars days={v.days.filter((d) => d.date <= v.today).slice(-7)} today={v.today} />
        </section>
        <section className="pv-card">
          <h2><Repeat /> 요일별 고정 일정</h2>
          {v.recurring.length || v.routines.length ? (
            <ul className="pv-week">
              {WEEK.map((wd) => {
                const fixed = v.recurring.filter((r) => r.weekday === wd);
                const hw = v.routines.filter((r) => r.weekdays.includes(wd));
                return (
                  <li key={wd}>
                    <b className={wd === 0 ? 'is-sun' : wd === 6 ? 'is-sat' : ''}>{WD[wd]}</b>
                    <div>
                      {fixed.map((r, i) => <span key={`f${i}`} className={`pv-fix g-${r.category === '학원' ? 'academy' : r.category === '학교' ? 'school' : 'home'}`}><em className="num">{r.start}–{r.end}</em>{r.title}</span>)}
                      {hw.map((r, i) => <span key={`h${i}`} className="pv-hw">{r.title}<em className="num">{r.minutes}분</em></span>)}
                      {!fixed.length && !hw.length && <span className="pv-none">없음</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : <p className="pv-none">고정 일정 없음</p>}
        </section>
        {v.managed && <ManagedGrid m={v.managed} />}
      </>}

      {tab === 'plan' && <>
        <section className="pv-card">
          <h2><Flag /> 다가오는 시험·평가</h2>
          {v.upcoming.length ? (
            <ul className="pv-up">
              {v.upcoming.map((u, i) => {
                const n = between(v.today, u.date);
                const [, m, dd] = u.date.split('-').map(Number);
                return (
                  <li key={i} className={`k-${u.kind}${u.done ? ' is-done' : ''}`}>
                    <span className="pv-dday num">{n === 0 ? 'D-day' : `D-${n}`}</span>
                    <span className="pv-title">{u.title}<small>{m}/{dd} · {KIND[u.kind]}{u.done ? ' · 제출함' : ''}</small></span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="pv-none">두 달 안에 없음</p>}
        </section>
        <section className="pv-card">
          <h2><Repeat /> 반복 숙제</h2>
          {v.routines.length ? (
            <ul className="pv-tasks">
              {v.routines.map((r, i) => (
                <li key={i} className="pv-routine">
                  <span className="pv-time num">{r.minutes}분</span>
                  <span className="pv-title">{r.title}</span>
                  <span className="pv-mark">{r.weekdays.length >= 7 ? '매일' : WEEK.filter((d) => r.weekdays.includes(d)).map((d) => WD[d]).join('')}</span>
                </li>
              ))}
            </ul>
          ) : <p className="pv-none">없음</p>}
        </section>
        {v.vocab.length > 0 && (
          <section className="pv-card">
            <h2><BookOpen /> 단어</h2>
            <ul className="pv-vocab">
              {v.vocab.map((b, i) => (
                <li key={i}>
                  <div><span className="pv-title">{b.title}</span><small className="num">{b.mastered} / {b.total}</small></div>
                  <div className="pv-bar" role="img" aria-label={`외움 ${b.mastered}, 공부 중 ${b.learning - b.mastered}, 전체 ${b.total}`}>
                    <i style={{ width: `${(b.mastered / b.total) * 100}%` }} />
                    <i className="is-soft" style={{ width: `${(Math.max(0, b.learning - b.mastered) / b.total) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </>}
    </div>
  );
}

function Bars({ days, today }: { days: Day[]; today: string }) {
  const max = Math.max(60, ...days.map((d) => d.studied));
  const total = days.reduce((a, d) => a + d.studied, 0);
  return (
    <div className="pv-bars-wrap">
      <div className="pv-bars">
        {days.map((d) => {
          const l = dayLabel(d.date, today);
          return (
            <div key={d.date} className={d.date === today ? 'is-today' : ''}>
              <span className="num">{d.studied ? (d.studied >= 60 ? `${Math.round(d.studied / 6) / 10}h` : `${d.studied}m`) : ''}</span>
              <i style={{ height: `${Math.max(2, (d.studied / max) * 100)}%` }} />
              <small>{l.top}</small>
            </div>
          );
        })}
      </div>
      <p className="small muted num">합계 {dur(total)} · 하루 평균 {dur(Math.round(total / Math.max(1, days.length)))}</p>
    </div>
  );
}

function ManagedGrid({ m }: { m: NonNullable<View['managed']> }) {
  return (
    <section className="pv-card">
      <h2>관리형 시간표</h2>
      <table className="pv-mg">
        <thead><tr><th />{WEEK.map((wd) => <th key={wd} className={wd === 0 ? 'is-sun' : wd === 6 ? 'is-sat' : ''}>{WD[wd]}</th>)}</tr></thead>
        <tbody>
          {m.times.map(([s], i) => (
            <tr key={i}>
              <th className="num">{s}</th>
              {WEEK.map((wd) => <td key={wd}><i className={(m.days[String(wd)] ?? []).includes(i + 1) ? 'is-on' : ''} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
