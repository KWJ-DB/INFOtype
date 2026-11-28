import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell, BellOff, BookOpen, CalendarDays, Check, Clock, DoorOpen, Flag, ListPlus, MessageCircle, Repeat, Send, ShieldCheck, Timer, X } from 'lucide-react';
import { disablePush, enablePush, pushOn } from '../lib/push';
import { NoticePopups, type Notice } from '../components/NoticePopups';

type Row = { title: string; start: string | null; end: string | null; minutes: number; status: 'done' | 'missed' | 'late' | 'open'; note?: string; studied?: number };
type Group = 'school' | 'academy' | 'home';
type Block = { start: string; end: string; title: string; period: number | null; group: Group; changed: boolean; meal?: boolean };
type Day = { date: string; tasks: Row[]; done: number; missed: number; visits: { in: string; out: string; minutes: number; error: number }[]; studied: number; managed: Period[]; cafe: number; schedule: Block[]; allDay: { title: string; group: Group }[] };
type Period = { n: number; start: string; end: string; status: 'done' | 'missed' | 'pending' | 'school' | 'away' | 'upcoming' | 'now' | 'free'; studied: number; cafe: number; reason: string; note: string };
const PSTAT: Record<Period['status'], string> = { done: '스카 있음', missed: '스카 없음', pending: '확인 중', school: '학교', away: '일정', upcoming: '예정', now: '지금', free: '자율' };
type Upcoming = { date: string; title: string; kind: 'exam' | 'performance' | 'national' | 'other'; done: boolean };
type Req = { id: string; summary: string; status: 'pending' | 'applied' | 'approved' | 'rejected' | 'cancelled' | 'failed' | 'reverted'; result: string; created_at: string };
type View = {
  name: string; today: string; days: Day[]; viewer: string; key: string; approver: boolean; claimed: boolean; requests: Req[];
  upcoming: Upcoming[]; routines: { title: string; weekdays: number[]; minutes: number }[];
  recurring: { title: string; category: string; weekday: number; start: string; end: string }[];
  vocab: { title: string; total: number; mastered: number; learning: number }[];
  managed: { times: [string, string][]; days: Record<string, number[]> } | null;
};
type Tab = 'day' | 'time' | 'week' | 'plan';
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

const SECRET_KEY = 'infotype.pa';
const secret = () => { try { return localStorage.getItem(SECRET_KEY) ?? ''; } catch { return ''; } };
async function call<T>(path: string, body?: unknown): Promise<T> {
  const s = secret();
  const headers: Record<string, string> = s ? { 'x-parent-approver': s } : {};
  const r = await fetch(path, body === undefined ? { headers } : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error ?? data?.message ?? '불러오지 못했어요.');
  return data as T;
}

/** 학부모 확인: read-only, opened by the link the student made. */
export default function Parent({ token }: { token: string }) {
  const q = useQuery({ queryKey: ['parent', token], queryFn: () => call<View>(`/api/parent-view/${token}`), refetchInterval: 60_000, refetchOnWindowFocus: true, retry: (n, e) => n < 1 && !/찾을 수 없/.test((e as Error).message) });
  const [pick, setPick] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('day');
  const [past, setPast] = useState(false);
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
  const [devices, setDevices] = useState(false);
  const [word, setWord] = useState('');
  const [sentWord, setSentWord] = useState(false);
  const [give, setGive] = useState({ title: '', date: '', start_time: '', minutes: 50 });
  async function sendWord() {
    if (!word.trim()) return;
    setMsg(null);
    try { await call(`/api/parent-view/${token}/message`, { body: word.trim() }); setWord(''); setSentWord(true); setTimeout(() => setSentWord(false), 2500); } catch (e) { setMsg((e as Error).message); }
  }
  async function giveTask() {
    if (!give.title.trim() || !v) return;
    setMsg(null);
    try { await call(`/api/parent-view/${token}/tasks`, { title: give.title.trim(), date: give.date || v.today, start_time: give.start_time || null, minutes: give.minutes }); setGive({ title: '', date: '', start_time: '', minutes: 50 }); setMsg('할 일을 보냈어요.'); await q.refetch(); } catch (e) { setMsg((e as Error).message); }
  }
  const loadNotices = useMemo(() => (after: string) => call<Notice[]>(`/api/parent-view/${token}/notices?after=${encodeURIComponent(after)}`).then((l) => { if (l.length) void q.refetch(); return l; }), [token]); // eslint-disable-line react-hooks/exhaustive-deps
  async function claim(withCode?: string) {
    setMsg(null);
    try {
      const r = await call<{ secret?: string }>(`/api/parent-view/${token}/approver`, withCode ? { code: withCode } : {});
      if (r.secret) { try { localStorage.setItem(SECRET_KEY, r.secret); } catch { /* storage off: the cookie still works */ } }
      setCode(''); await q.refetch();
    } catch (e) { setMsg((e as Error).message); }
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
          <h1>{v.name || '공부 확인'}</h1>
          <span>{now.top === '오늘' ? '오늘' : `${now.num} (${now.top})`}</span>
        </div>
        <div className="pv-head__tools">
          <button className={`pv-round${v.approver ? ' is-on' : ''}`} onClick={() => setDevices((x) => !x)} aria-label="승인 기기" aria-expanded={devices}><ShieldCheck /></button>
          <button className={`pv-round${push ? ' is-on' : ''}`} onClick={() => void toggle()} aria-label={push ? '알림 끄기' : '알림 받기'}>{push ? <Bell /> : <BellOff />}</button>
        </div>
      </header>
      {msg && <p className="pv-msg">{msg}</p>}
      <NoticePopups load={loadNotices} storeKey={`infotype.pnotice.${token}`} />

      {devices && (
        <section className="pv-card pv-approve">
          <h2><ShieldCheck /> 승인 기기</h2>
          {v.approver ? (
            <>
              <p className="pv-none">이 기기 승인 중</p>
              {shownCode
                ? <p className="pv-msg">다른 기기 코드 <b className="num">{shownCode}</b> · 10분</p>
                : <button className="btn" onClick={async () => { try { setShownCode((await call<{ code: string }>(`/api/parent-view/${token}/approver-code`, {})).code); } catch (e) { setMsg((e as Error).message); } }}>다른 기기 추가</button>}
            </>
          ) : !v.claimed ? (
            <button className="btn btn-primary" onClick={() => void claim()}>이 기기에서 승인하기</button>
          ) : (
            <form className="pv-code" onSubmit={(e) => { e.preventDefault(); void claim(code); }}>
              <input className="input" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="승인 기기의 코드 6자리" aria-label="코드" />
              <button className="btn" disabled={code.length !== 6}>등록</button>
            </form>
          )}
        </section>
      )}

      {v.requests.some((r) => r.status === 'pending' || r.status === 'applied') && (
        <section className="pv-card pv-approve">
          <h2><ShieldCheck /> 계획 변경</h2>
          <ul className="pv-reqs">
            {v.requests.filter((r) => r.status === 'pending' || r.status === 'applied').map((r) => (
              <li key={r.id} className={`is-${r.status}`}>
                <span className="pv-req__t">{r.summary}<small>{r.status === 'applied' ? '바뀜' : '승인 대기'}</small></span>
                {v.approver ? (
                  <span className="pv-req__go">
                    <button className="btn btn-sm" disabled={busy === r.id} onClick={() => void verdict(r.id, false)}>{r.status === 'applied' ? '되돌리기' : '거절'}</button>
                    <button className="btn btn-sm btn-primary" disabled={busy === r.id} onClick={() => void verdict(r.id, true)}>{r.status === 'applied' ? '확인' : '승인'}</button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {!v.approver && !v.claimed && <button className="btn btn-primary" onClick={() => void claim()}>이 기기에서 승인하기</button>}
        </section>
      )}

      <div className="pv-seg" role="tablist">
        {([['day', '할 일'], ['time', '시간표'], ['week', '일주일'], ['plan', '계획']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {(tab === 'day' || tab === 'time') && <nav className="pv-days" aria-label="날짜" ref={strip}>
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
        </nav>}

      {tab === 'day' && <>
        {day.date <= v.today && (
          <section className="pv-stats">
            <div><b>{day.done}<small>/{day.tasks.length}</small></b><span>완료</span></div>
            <div className={day.missed ? 'is-x' : ''}><b>{day.missed}</b><span>안 함</span></div>
            <div><b><Dur m={day.studied} /></b><span>공부</span></div>
          </section>
        )}
        <TaskList day={day} today={v.today} />
        <section className="pv-card">
          <h2><MessageCircle /> 한마디</h2>
          <form className="pv-code" onSubmit={(e) => { e.preventDefault(); void sendWord(); }}>
            <input className="input" value={word} onChange={(e) => setWord(e.target.value)} maxLength={300} placeholder="한마디" aria-label="한마디" />
            <button className="btn btn-primary" disabled={!word.trim()} aria-label="보내기">{sentWord ? <Check size={18} /> : <Send size={18} />}</button>
          </form>
        </section>
      </>}

      {tab === 'time' && <>
        <section className="pv-card">
          <h2><CalendarDays /> 하루 일정</h2>
          <Agenda day={day} today={v.today} />
        </section>

        {day.managed.length > 0 && (
          <section className="pv-card">
            <h2><Timer /> 관리 시간</h2>
            <ul className="pv-periods">
              {day.managed.filter((p) => p.status !== 'free' || p.cafe > 0 || p.studied > 0).map((p) => (
                <li key={p.n} className={`is-${p.status}`}>
                  <div className="pv-period__n"><b>{p.n}교시</b><span className="num">{p.start}–{p.end}</span></div>
                  <div className="pv-period__m">
                    {p.status === 'school' || p.status === 'away' ? <span>{p.note || '학교'}</span> : p.status === 'upcoming' || (p.status === 'free' && !p.studied && !p.cafe) ? null : <>
                      <span className={p.cafe ? 'is-on' : ''}>스카 <b className="num">{p.cafe}분</b></span>
                      <span className={p.studied ? 'is-on' : ''}>공부 <b className="num">{p.studied}분</b></span>
                    </>}
                  </div>
                  <span className="pv-period__s">{PSTAT[p.status]}</span>
                  {p.status === 'missed' && <p className={`pv-reason${p.reason ? '' : ' is-none'}`}>{p.reason ? <>사유 · {p.reason}</> : '사유 아직 없음'}</p>}
                </li>
              ))}
            </ul>
            {day.managed.some((p) => p.status === 'free' && !p.cafe && !p.studied) && <p className="pv-none small">자율 {day.managed.filter((p) => p.status === 'free' && !p.cafe && !p.studied).map((p) => p.n).join('·')}교시</p>}
          </section>
        )}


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

      </>}

      {tab === 'week' && <>
        <div className="pv-seg pv-seg--sm" role="tablist">
          <button role="tab" aria-selected={!past} className={!past ? 'is-on' : ''} onClick={() => setPast(false)}>앞으로 7일</button>
          <button role="tab" aria-selected={past} className={past ? 'is-on' : ''} onClick={() => setPast(true)}>지난 7일</button>
        </div>
        {past && (
          <section className="pv-card">
            <h2><Clock /> 공부 시간</h2>
            <Bars days={v.days.filter((d) => d.date <= v.today).slice(-7)} today={v.today} />
          </section>
        )}
        <WeekAgenda days={past ? v.days.filter((d) => d.date <= v.today).slice(-7).reverse() : v.days.filter((d) => d.date >= v.today).slice(0, 7)} today={v.today} />
        {v.managed && <ManagedGrid m={v.managed} />}
      </>}

      {tab === 'plan' && <>
        {v.approver && (
          <section className="pv-card">
            <h2><ListPlus /> 할 일 주기</h2>
            <form className="pv-give" onSubmit={(e) => { e.preventDefault(); void giveTask(); }}>
              <input className="input" value={give.title} onChange={(e) => setGive({ ...give, title: e.target.value })} maxLength={80} placeholder="할 일" aria-label="할 일" />
              <div className="pv-give__row">
                <input className="input" type="date" value={give.date || v.today} min={v.today} onChange={(e) => setGive({ ...give, date: e.target.value })} aria-label="날짜" />
                <input className="input" type="time" value={give.start_time} onChange={(e) => setGive({ ...give, start_time: e.target.value })} aria-label="시간" />
                <select className="input" value={give.minutes} onChange={(e) => setGive({ ...give, minutes: Number(e.target.value) })} aria-label="걸리는 시간">
                  {[20, 30, 50, 60, 90, 100, 120].map((m) => <option key={m} value={m}>{m}분</option>)}
                </select>
              </div>
              <button className="btn btn-primary" disabled={!give.title.trim()}>보내기</button>
            </form>
          </section>
        )}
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
              <th><b className="num">{i + 1}</b><span className="num">{s}</span></th>
              {WEEK.map((wd) => <td key={wd}><i className={(m.days[String(wd)] ?? []).includes(i + 1) ? 'is-on' : ''} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Dur({ m }: { m: number }) {
  if (m < 60) return <>{m}<small>분</small></>;
  return <>{Math.floor(m / 60)}<small>시간</small>{m % 60 ? <>{m % 60}<small>분</small></> : null}</>;
}

type Item = { start: string | null; end: string | null; title: string; tag: string; tone: string; mark?: React.ReactNode; sub?: string };
/** One day as "몇 시 · 무엇": classes, 학원, meals, tasks (with whether they were done then). */
function itemsOf(day: Day, today: string): Item[] {
  const out: Item[] = [];
  for (const b of day.schedule) {
    out.push({ start: b.start, end: b.end, title: `${b.period ? `${b.period}교시 ` : ''}${b.title}`, tag: b.meal ? '밥' : GROUP[b.group], tone: b.meal ? 'meal' : b.group, sub: b.changed ? '시간표 변경' : undefined });
  }
  for (const t of day.tasks) {
    const past = day.date <= today && t.status !== 'open';
    out.push({
      start: t.start, end: t.end, title: t.title, tag: '할 일', tone: `task is-${t.status}`,
      mark: t.status === 'done' ? <Check /> : t.status === 'missed' ? <X /> : t.status === 'late' ? <><X /><small>늦게</small></> : null,
      sub: (t.status === 'missed' || t.status === 'late') && t.note ? `사유 · ${t.note}` : past && t.start ? `그 시간 공부 ${t.studied ?? 0}분` : !t.start ? '시간 없음' : undefined,
    });
  }
  return out.sort((a, b) => String(a.start ?? '99').localeCompare(String(b.start ?? '99')));
}
function Agenda({ day, today }: { day: Day; today: string }) {
  const items = itemsOf(day, today);
  if (!items.length && !day.allDay.length) return <p className="pv-none">일정 없음</p>;
  return (
    <>
      {day.allDay.length > 0 && <div className="pv-chips">{day.allDay.map((a, i) => <span key={i} className={`g-${a.group}`}>{a.title}</span>)}</div>}
      <ul className="pv-agenda">
        {items.map((it, i) => (
          <li key={i} className={`t-${it.tone}`}>
            <span className="pv-agenda__time num">{it.start ?? ''}<small>{it.end ?? ''}</small></span>
            <span className="pv-agenda__what"><b>{it.title}</b>{it.sub && <small>{it.sub}</small>}</span>
            <span className="pv-agenda__tag">{it.mark ?? it.tag}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
function WeekAgenda({ days, today }: { days: Day[]; today: string }) {
  return (
    <div className="pv-week2">
      {days.map((d) => {
        const l = dayLabel(d.date, today);
        const mg = d.managed.filter((p) => p.status !== 'free' && p.status !== 'school' && p.status !== 'away');
        const bad = mg.filter((p) => p.status === 'missed').length;
        return (
          <section key={d.date} className={`pv-card pv-wday${d.date === today ? ' is-today' : ''}`}>
            <h2><span className="pv-wday__d">{l.top === '오늘' ? '오늘' : l.top}</span><span className="num pv-wday__n">{l.num}</span>
              {mg.length > 0 && <span className={`pv-wday__mg${bad ? ' is-x' : ''}`}>스카 {mg.map((p) => p.n).join('·')}교시{bad ? ` · 없음 ${bad}` : ''}</span>}
            </h2>
            <Agenda day={d} today={today} />
          </section>
        );
      })}
    </div>
  );
}

const TSTAT: Record<Row['status'], string> = { done: '완료', missed: '안 함', late: '늦게 완료', open: '예정' };
/** The day's tasks, one per line, with whether each was done at its time. */
function TaskList({ day, today }: { day: Day; today: string }) {
  const nowM = (() => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); })();
  const m = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : -1);
  const list = [...day.tasks].sort((a, b) => String(a.start ?? '99').localeCompare(String(b.start ?? '99')));
  return (
    <section className="pv-card">
      <h2><Clock /> 할 일</h2>
      {!list.length ? <p className="pv-none">할 일 없음</p> : (
        <ul className="pv-tl">
          {list.map((t, i) => {
            const now = day.date === today && t.status === 'open' && t.start && m(t.start) <= nowM && nowM < m(t.end);
            const label = now ? '지금' : TSTAT[t.status];
            const sub = (t.status === 'missed' || t.status === 'late') && t.note ? `사유 · ${t.note}` : t.status !== 'open' && t.start ? `그 시간 공부 ${t.studied ?? 0}분` : '';
            return (
              <li key={i} className={`is-${now ? 'now' : t.status}`}>
                <span className="pv-tl__time num">{t.start ?? '—'}{t.end ? <small>{t.end}</small> : null}</span>
                <span className="pv-tl__what"><b>{t.title}</b>{sub && <small>{sub}</small>}</span>
                <span className="pv-tl__s">{t.status === 'done' ? <Check /> : t.status === 'missed' || t.status === 'late' ? <X /> : null}{label}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
