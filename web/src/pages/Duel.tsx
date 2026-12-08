import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Swords } from 'lucide-react';
import { get, post, put } from '../lib/api';
import { useToast } from '../components/ui';

type Grid = Record<string, number[]>;
type Plan = { id: string; grid: Grid; seat: string; status: string; created_at: string; valid_from: string | null } | null;
type Side = { name: string; plan: Plan; pending: Plan; cans: number };
type Result = { who: 'me' | 'friend'; date: string; n: number; result: 'sat' | 'missed'; seat_seen: string; paid_at: string | null };
type View = {
  duel: null | { id: string; status: 'pending' | 'active'; invite: string | null; endBy: 'me' | 'friend' | null };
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
  const mine = v?.me?.pending ?? v?.me?.plan ?? null;
  useEffect(() => { if (mine && draft === null) { setDraft(mine.grid); setSeat(mine.seat); } }, [mine, draft]);
  const today = useMemo(() => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), []);
  if (q.isLoading || !v) return <div className="page du"><div className="page-head"><div><h1>겨루기</h1></div></div></div>;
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
      <div className="page-head"><div><h1>겨루기</h1></div></div>
      {!v.duel && (
        <section className="du-card du-start">
          <Swords size={36} />
          <h2>친구랑 겨루기</h2>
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
          <section className="du-score" aria-label="몬스터">
            <div><span>내가 갚을 몬스터</span><b className="num">{v.me.cans}캔</b></div>
            <div><span>{v.friend.name}에게 받을 몬스터</span><b className="num">{v.friend.cans}캔</b>
              {v.friend.cans > 0 && (
                <div className="du-give">
                  <select className="select" value={give} onChange={(e) => setGive(Number(e.target.value))}>{Array.from({ length: v.friend.cans }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}캔</option>)}</select>
                  <button className="btn btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/paid', { count: Math.min(give, v.friend!.cans) }))}>받았어요</button>
                </div>
              )}
            </div>
          </section>

          {todays.length > 0 && (
            <section className="du-card">
              <h2>오늘</h2>
              <ul className="du-today">
                {todays.map((r) => <li key={`${r.who}-${r.n}`} className={r.result === 'missed' ? 'is-miss' : 'is-sat'}><b>{r.who === 'me' ? '나' : v.friend!.name}</b><span>{periods.find((p) => p.n === r.n)?.name}</span><em>{r.result === 'sat' ? `${r.seat_seen} 착석` : `부재${r.seat_seen ? ` · ${r.seat_seen}` : ''} · 몬스터 +1`}</em></li>)}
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
            <label className="du-seat">지정석<input className="input" value={seat} onChange={(e) => setSeat(e.target.value.toUpperCase())} placeholder="C.S05" maxLength={12} /></label>
            <Table periods={periods} grid={draft ?? undefined} edit onToggle={toggle} />
            <div className="row">
              <button className="btn btn-primary" disabled={!dirty || !seat.trim()} onClick={() => act.mutate(() => put<View>('/api/duel/plan', { grid: draft ?? {}, seat }))}>{v.me.plan ? '변경 요청' : '저장'}</button>
              {v.me.pending && <button className="btn btn-ghost" onClick={() => { act.mutate(() => post<View>(`/api/duel/plan/${v.me!.pending!.id}/cancel`)); setDraft(v.me!.plan?.grid ?? {}); setSeat(v.me!.plan?.seat ?? ''); }}>요청 취소</button>}
            </div>
          </section>

          <section className="du-card">
            <h2>{v.friend.name}의 시간표{v.friend.plan ? ` · ${v.friend.plan.seat}` : ''}</h2>
            {v.friend.plan ? <Table periods={periods} grid={v.friend.plan.grid} /> : <p className="muted">아직 안 정했어요.</p>}
          </section>

          <section className="du-card du-end">
            {v.duel.endBy === 'friend' && <p>{v.friend.name}님이 끝내자고 했어요.</p>}
            {v.duel.endBy === 'me'
              ? <button className="btn btn-ghost btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/end/cancel'))}>끝내기 요청 취소</button>
              : <button className="btn btn-ghost btn-sm" onClick={() => act.mutate(() => post<View>('/api/duel/end'))}>{v.duel.endBy === 'friend' ? '끝내기 동의' : '겨루기 끝내기'}</button>}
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
  return <div className="page du"><div className="page-head"><div><h1>겨루기</h1></div></div>{err && <p className="du-card">{err}</p>}</div>;
}
