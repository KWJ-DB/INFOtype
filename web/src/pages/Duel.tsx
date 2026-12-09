import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Swords } from 'lucide-react';
import { get, post, put } from '../lib/api';
import { useToast } from '../components/ui';
import { SeatMap, hasSeatChart } from '../components/SeatMap';
import { SquareMap, isSquareSeat } from '../components/SquareMap';

type Grid = Record<string, number[]>;
type Plan = { id: string; grid: Grid; seat: string; status: string; created_at: string; valid_from: string | null; source?: string } | null;
type Live = { n: number | null; checked: boolean; seat: string; atSeat: boolean; where: string; todayChecked: number; todaySat: number; todayMissed: number } | null;
type Side = { name: string; plan: Plan; pending: Plan; cans: number; live?: Live };
type Result = { who: 'me' | 'friend'; date: string; n: number; result: 'sat' | 'missed'; seat_seen: string; paid_at: string | null };
type View = {
  duel: null | { id: string; status: 'pending' | 'active'; invite: string | null; endBy: 'me' | 'friend' | null; links?: { me: string; friend: string }; payPending: { count: number; by: 'me' | 'friend' } | null; bet: string; unit: string; betPending: { bet: string; by: 'me' | 'friend' } | null };
  me?: Side; friend?: Side | null; results?: Result[]; periods?: { n: number; name: string; time: string }[];
};

// 월 … 일 (the weekday keys are 0 = 일 … 6 = 토)
const DAYS: [string, string][] = [['1', '월'], ['2', '화'], ['3', '수'], ['4', '목'], ['5', '금'], ['6', '토'], ['0', '일']];
const has = (g: Grid | undefined, d: string, n: number) => Boolean(g?.[d]?.includes(n));
const same = (a: Grid | undefined, b: Grid | undefined) => DAYS.every(([d]) => JSON.stringify([...(a?.[d] ?? [])].sort()) === JSON.stringify([...(b?.[d] ?? [])].sort()));

function Table({ periods, grid, edit, base, onToggle }: { periods: NonNullable<View['periods']>; grid: Grid | undefined; edit?: boolean; base?: Grid; onToggle?: (d: string, n: number) => void }) {
  return (
    <div className="du-grid" role="grid">
      <div className="du-row du-head" role="row"><span role="columnheader" />{DAYS.map(([d, w]) => <span key={d} role="columnheader">{w}</span>)}</div>
      {periods.map((p) => (
        <div key={p.n} className="du-row" role="row">
          <span role="rowheader"><b>{p.name}</b><small className="num">{p.time.slice(0, 5)}</small></span>
          {DAYS.map(([d]) => {
            const on = has(grid, d, p.n);
            const changed = base ? on !== has(base, d, p.n) : false;
            return edit
              ? <button key={d} role="gridcell" type="button" aria-pressed={on} className={`du-cell${on ? ' is-on' : ''}`} onClick={() => onToggle?.(d, p.n)} aria-label={`${p.name} ${d}`} />
              : <span key={d} role="gridcell" className={`du-cell${on ? ' is-on' : ''}${changed ? (on ? ' is-add' : ' is-drop') : ''}`} />;
          })}
        </div>
      ))}
    </div>
  );
}

/** Where the two sit, on the 독서실's own charts: both on one 클래스룸1 chart when both are there. */
function Maps({ me, friend }: { me: Side; friend: Side }) {
  const a = me.live?.seat ?? '', b = friend.live?.seat ?? '';
  const one = (who: string, seat: string) => (isSquareSeat(seat)
    ? <figure key={who} className="du-map"><figcaption>{who} · 스퀘어 {seat}</figcaption><SquareMap mine={seat} /></figure>
    : hasSeatChart(seat) ? <figure key={who} className="du-map"><figcaption>{who} · {seat}</figcaption><SeatMap landscape mine={seat} /></figure> : null);
  if (hasSeatChart(a) && hasSeatChart(b)) {
    return <section className="du-card"><figure className="du-map"><figcaption>나 {a} · {friend.name} {b}</figcaption><SeatMap landscape mine={a} lit={b} /></figure></section>;
  }
  const maps = [one('나', a), one(friend.name, b)].filter(Boolean);
  return maps.length ? <section className="du-card du-maps">{maps}</section> : null;
}

function LinkRow({ value, onSave }: { value: string; onSave: (url: string) => void }) {
  const [url, setUrl] = useState(value);
  useEffect(() => setUrl(value), [value]);
  return (
    <form className="row du-link" onSubmit={(e) => { e.preventDefault(); onSave(url.trim()); }}>
      <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="그린램프 시간표 링크" inputMode="url" />
      <button className="btn btn-sm" disabled={url.trim() === value}>{url.trim() ? '연결' : '해제'}</button>
    </form>
  );
}

function LiveCard({ side, periods }: { side: Side; periods: NonNullable<View['periods']> }) {
  const l = side.live;
  const now = l?.n ? periods.find((p) => p.n === l.n)?.name : '';
  const state = !l ? '' : l.n && l.checked ? (l.atSeat ? '지정석 착석' : '지정석 아님') : l.n ? '체크 안 한 교시' : '';
  return (
    <div className={`du-live${l?.n && l.checked ? (l.atSeat ? ' is-ok' : ' is-bad') : ''}`}>
      <span>{side.name}</span>
      <b>{l?.where || '부재'}</b>
      {state && <em>{now} · {state}</em>}
      {l && <small>오늘 착석 {l.todaySat} · 부재 {l.todayMissed} / 체크 {l.todayChecked}</small>}
    </div>
  );
}

type History = { bet: string; unit: string; me: Stat; friend: Stat; days: { date: string; list: { who: 'me' | 'friend'; n: number; name: string; result: 'sat' | 'missed'; seat: string; paid: boolean }[] }[] };
type Stat = { name: string; checked: number; sat: number; missed: number; rate: number; paid: number; owed: number; streak: number; best: number } | null;
const WD2 = ['일', '월', '화', '수', '목', '금', '토'];

function HistoryView() {
  const q = useQuery({ queryKey: ['duel-history'], queryFn: () => get<History>('/api/duel/history') });
  const h = q.data;
  if (!h) return null;
  const stat = (x: Stat) => x && (
    <div className="du-stat">
      <h3>{x.name}</h3>
      <dl>
        <div><dt>착석률</dt><dd className="num">{x.rate}%</dd></div>
        <div><dt>착석</dt><dd className="num">{x.sat}</dd></div>
        <div><dt>부재</dt><dd className="num">{x.missed}</dd></div>
        <div><dt>지금 연속</dt><dd className="num">{x.streak}교시</dd></div>
        <div><dt>최장 연속</dt><dd className="num">{x.best}교시</dd></div>
        <div><dt>{h.bet} 갚음</dt><dd className="num">{x.paid}{h.unit}</dd></div>
        <div><dt>{h.bet} 남음</dt><dd className="num">{x.owed}{h.unit}</dd></div>
      </dl>
    </div>
  );
  return (
    <>
      <div className="du-stats">{stat(h.me)}{stat(h.friend)}</div>
      <ol className="du-hist">
        {h.days.map((d) => {
          const k = new Date(`${d.date}T12:00:00+09:00`);
          return (
            <li key={d.date}>
              <h3>{k.getUTCMonth() + 1}/{k.getUTCDate()} {WD2[k.getUTCDay()]}</h3>
              <ul className="du-today">
                {d.list.map((r) => <li key={`${r.who}-${r.n}`} className={r.result === 'missed' ? 'is-miss' : 'is-sat'}><b>{r.who === 'me' ? '나' : h.friend?.name}</b><span>{r.name}</span><em>{r.result === 'sat' ? `${r.seat} 착석` : `부재${r.seat ? ` · ${/^G/.test(r.seat) ? `스퀘어 ${r.seat}` : r.seat}` : ''}${r.paid ? ' · 갚음' : ''}`}</em></li>)}
              </ul>
            </li>
          );
        })}
      </ol>
    </>
  );
}

export default function Duel() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['duel'], queryFn: () => get<View>('/api/duel'), refetchInterval: 30_000 });
  const v = q.data;
  const set = (d: View) => qc.setQueryData(['duel'], d);
  const act = useMutation({ mutationFn: (f: () => Promise<View>) => f(), onSuccess: set, onError: (e: Error) => toast(e.message) });
  const [draft, setDraft] = useState<Grid | null>(null);
  const [seat, setSeat] = useState('');
  const [give, setGive] = useState(1);
  const [bet, setBet] = useState('');
  const [hist, setHist] = useState(false);
  const mine = v?.me?.pending ?? v?.me?.plan ?? null;
  useEffect(() => { if (mine && draft === null) { setDraft(mine.grid); setSeat(mine.seat); } }, [mine, draft]);
  const today = useMemo(() => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), []);
  if (q.isLoading || !v) return <div className="page du"><div className="page-head"><div><h1>경쟁</h1></div></div></div>;
  const periods = v.periods ?? [];
  const toggle = (d: string, n: number) => setDraft((g) => {
    const cur = new Set(g?.[d] ?? []);
    if (cur.has(n)) cur.delete(n); else cur.add(n);
    return { ...(g ?? {}), [d]: [...cur].sort((a, b) => a - b) };
  });
  const dirty = draft && (!v.me?.plan || !same(draft, v.me.plan.grid) || seat.trim().toUpperCase() !== v.me.plan.seat) && !(v.me?.pending && same(draft, v.me.pending.grid) && seat.trim().toUpperCase() === v.me.pending.seat);
  const todays = (v.results ?? []).filter((r) => r.date === today);
  return (
    <div className="page du">
      <div className="page-head"><div><h1>경쟁</h1></div></div>
      {!v.duel && (
        <section className="du-card du-start">
          <Swords size={36} />
          <h2>경쟁 시작</h2>
          <button className="btn btn-primary" onClick={() => act.mutate(() => post<View>('/api/duel'))}>친구 초대 링크 만들기</button>
        </section>
      )}
      {v.duel?.status === 'pending' && v.duel.invite && (
        <section className="du-card">
          <h2>초대 링크</h2>
          <div className="row">
            <input className="input" readOnly value={`${location.origin}${v.duel.invite}`} onFocus={(e) => e.target.select()} />
            <button className="icon-btn" aria-label="복사" onClick={async () => { await navigator.clipboard.writeText(`${location.origin}${v.duel!.invite}`); toast('복사했어요.'); }}><Copy /></button>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/end'))}>초대 취소</button>
        </section>
      )}
      {v.duel?.status === 'active' && v.me && v.friend && (
        <>
          <section className="du-lives" aria-label="지금">
            <LiveCard side={v.me} periods={periods} />
            <LiveCard side={v.friend} periods={periods} />
          </section>

          <Maps me={v.me} friend={v.friend} />

          <section className="du-score" aria-label="내기">
            <div><span>내가 갚을 {v.duel.bet}</span><b className="num">{v.me.cans}{v.duel.unit}</b>
              {v.duel.payPending?.by === 'me'
                ? <div className="du-give"><span>{v.duel.payPending.count}{v.duel.unit} 확인 기다리는 중</span><button className="btn btn-ghost btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/bought/cancel'))}>취소</button></div>
                : v.me.cans > 0 && !v.duel.payPending && (
                  <div className="du-give">
                    <select className="select" value={Math.min(give, v.me.cans)} onChange={(e) => setGive(Number(e.target.value))}>{Array.from({ length: v.me.cans }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}{v.duel!.unit}</option>)}</select>
                    <button className="btn btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/bought', { count: Math.min(give, v.me!.cans) }))}>샀어요</button>
                  </div>
                )}
            </div>
            <div><span>{v.friend.name}에게 받을 {v.duel.bet}</span><b className="num">{v.friend.cans}{v.duel.unit}</b>
              {v.duel.payPending?.by === 'friend' && (
                <div className="du-give du-give--ask">
                  <span>{v.duel.payPending.count}{v.duel.unit} 샀대요</span>
                  <button className="btn btn-primary btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/bought/confirm'))}>확인</button>
                  <button className="btn btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/bought/reject'))}>아니에요</button>
                </div>
              )}
            </div>
          </section>

          {todays.length > 0 && (
            <section className="du-card">
              <h2>오늘</h2>
              <ul className="du-today">
                {todays.map((r) => <li key={`${r.who}-${r.n}`} className={r.result === 'missed' ? 'is-miss' : 'is-sat'}><b>{r.who === 'me' ? '나' : v.friend!.name}</b><span>{periods.find((p) => p.n === r.n)?.name}</span><em>{r.result === 'sat' ? `${r.seat_seen} 착석` : `부재${r.seat_seen ? ` · ${/^G/.test(r.seat_seen) ? `스퀘어 ${r.seat_seen}` : r.seat_seen}` : ''} · ${v.duel!.bet} +1`}</em></li>)}
              </ul>
            </section>
          )}

          {v.friend.pending && (
            <section className="du-card du-ask">
              <h2>{v.friend.name}의 시간표 변경 요청</h2>
              <p>지정석 {v.friend.pending.seat}{v.friend.plan && v.friend.plan.seat !== v.friend.pending.seat ? ` (지금 ${v.friend.plan.seat})` : ''}</p>
              <Table periods={periods} grid={v.friend.pending.grid} base={v.friend.plan?.grid} />
              <div className="row">
                <button className="btn btn-primary" onClick={() => act.mutate(() => post<View>(`/api/duel/plan/${v.friend!.pending!.id}/agree`))}>동의</button>
                <button className="btn" onClick={() => act.mutate(() => post<View>(`/api/duel/plan/${v.friend!.pending!.id}/reject`))}>거절</button>
              </div>
            </section>
          )}

          <section className="du-card">
            <h2>내 시간표{v.me.pending ? ' · 동의 기다리는 중' : ''}</h2>
            <LinkRow value={v.duel.links?.me ?? ''} onSave={(url) => act.mutate(() => put<View>('/api/duel/link', { side: 'me', url }))} />
            <label className="du-seat">지정석<input className="input" value={seat} onChange={(e) => setSeat(e.target.value.toUpperCase())} placeholder="C.S05" maxLength={12} /></label>
            <Table periods={periods} grid={draft ?? undefined} edit onToggle={toggle} />
            <div className="row">
              <button className="btn btn-primary" disabled={!dirty || !seat.trim()} onClick={() => act.mutate(() => put<View>('/api/duel/plan', { grid: draft ?? {}, seat }))}>{v.me.plan ? '변경 요청' : '저장'}</button>
              {v.me.pending && <button className="btn btn-ghost" onClick={() => { act.mutate(() => post<View>(`/api/duel/plan/${v.me!.pending!.id}/cancel`)); setDraft(v.me!.plan?.grid ?? {}); setSeat(v.me!.plan?.seat ?? ''); }}>요청 취소</button>}
            </div>
          </section>

          <section className="du-card">
            <h2>{v.friend.name}의 시간표{v.friend.plan ? ` · ${v.friend.plan.seat}` : ''}</h2>
            <LinkRow value={v.duel.links?.friend ?? ''} onSave={(url) => act.mutate(() => put<View>('/api/duel/link', { side: 'friend', url }))} />
            {v.friend.plan ? <Table periods={periods} grid={v.friend.plan.grid} /> : <p className="muted">아직 안 정했어요.</p>}
          </section>

          <section className="du-card">
            <h2>내기 · {v.duel.bet}</h2>
            {v.duel.betPending?.by === 'friend' && (
              <div className="du-ask">
                <p>{v.friend.name}님이 {v.duel.betPending.bet}(으)로 바꾸자고 했어요.</p>
                <div className="row">
                  <button className="btn btn-primary" onClick={() => act.mutate(() => post<View>('/api/duel/bet/agree'))}>동의</button>
                  <button className="btn" onClick={() => act.mutate(() => post<View>('/api/duel/bet/reject'))}>거절</button>
                </div>
              </div>
            )}
            {v.duel.betPending?.by === 'me'
              ? <div className="row"><span className="muted">{v.duel.betPending.bet} · 동의 기다리는 중</span><button className="btn btn-ghost btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/bet/cancel'))}>요청 취소</button></div>
              : !v.duel.betPending && (
                <div className="row">
                  <input className="input" value={bet} onChange={(e) => setBet(e.target.value)} placeholder={v.duel.bet} maxLength={30} />
                  <button className="btn" disabled={!bet.trim() || bet.trim() === v.duel.bet} onClick={() => { act.mutate(() => post<View>('/api/duel/bet', { bet: bet.trim() })); setBet(''); }}>변경 요청</button>
                </div>
              )}
          </section>

          <section className="du-card">
            <button className="btn btn-ghost du-hist-toggle" aria-expanded={hist} onClick={() => setHist((x) => !x)}>전체 기록</button>
            {hist && <HistoryView />}
          </section>

          <section className="du-card du-end">
            {v.duel.endBy === 'friend' && <p>{v.friend.name}님이 끝내자고 했어요.</p>}
            {v.duel.endBy === 'me'
              ? <button className="btn btn-ghost btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/end/cancel'))}>끝내기 요청 취소</button>
              : <button className="btn btn-ghost btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/end'))}>{v.duel.endBy === 'friend' ? '끝내기 동의' : '경쟁 끝내기'}</button>}
          </section>
        </>
      )}
    </div>
  );
}

/** /duel/join/:token — the friend's side of the invite link. */
export function DuelJoin() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [err, setErr] = useState('');
  useEffect(() => {
    post<View>('/api/duel/join', { token }).then((d) => { qc.setQueryData(['duel'], d); nav('/duel', { replace: true }); }).catch((e: Error) => setErr(e.message));
  }, [token, nav, qc]);
  return <div className="page du"><div className="page-head"><div><h1>경쟁</h1></div></div>{err && <p className="du-card">{err}</p>}</div>;
}
