import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell, Copy, MonitorSmartphone, Smartphone } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { pushOn, studentPush } from '../lib/push';
import { SwitchRow, useAction, useToast } from '../components/ui';

type Managed = { on: boolean; times: [string, string][]; days: Record<string, number[]>; duty?: Record<string, number[]>; dutyUrl?: string };
const WD = [1, 2, 3, 4, 5, 6, 0];
const WD_NAME = ['일', '월', '화', '수', '목', '금', '토'];
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** 관리형 시간표: the periods (rows) ticked for each weekday (columns), as on the paper timetable. */
export function ManagedTimetable() {
  const { settings, refresh } = useSession();
  const run = useAction();
  const [m, setM] = useState<Managed>(settings.managed as Managed);
  useEffect(() => { setM(settings.managed as Managed); }, [settings.managed]);
  const has = (wd: number, n: number) => (m.days[String(wd)] ?? []).includes(n);
  const isDuty = (wd: number, n: number) => (m.duty?.[String(wd)] ?? []).includes(n);
  const [link, setLink] = useState((settings.managed as Managed).dutyUrl ?? '');
  useEffect(() => { setLink((settings.managed as Managed).dutyUrl ?? ''); }, [(settings.managed as Managed).dutyUrl]);
  const flip = (wd: number, n: number) => setM((x) => {
    const cur = x.days[String(wd)] ?? [];
    return { ...x, days: { ...x.days, [String(wd)]: cur.includes(n) ? cur.filter((y) => y !== n) : [...cur, n].sort((a, b) => a - b) } };
  });
  const changed = JSON.stringify(m) !== JSON.stringify(settings.managed);
  const save = async (next: Managed) => { if (await run(() => patch('/api/settings', { managed: next }), '저장했어요.')) refresh(); };
  // 0교시: a short first slot before 09:00
  const zero = m.times.length > 0 && mins(m.times[0][1]) - mins(m.times[0][0]) < 40 && mins(m.times[0][0]) < 9 * 60 ? 1 : 0;
  const total = WD.reduce((a, wd) => a + (m.days[String(wd)]?.length ?? 0), 0);
  return (
    <section className="panel">
      <div className="panel-head"><div><h2>관리형 시간표</h2></div>
        <div className="row">{changed && <button className="btn btn-sm btn-primary" onClick={() => void save(m)}>저장</button>}</div>
      </div>
      <div className="panel-body stack">
        <SwitchRow checked={m.on} onChange={(v) => { const next = { ...m, on: v }; setM(next); void save(next); }}>할 일은 체크한 시간에만 넣기</SwitchRow>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void save({ ...m, dutyUrl: link.trim() }); }}>
          <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="그린램프 시간표 링크" inputMode="url" aria-label="그린램프 시간표 링크" />
          <button className="btn btn-sm" disabled={link.trim() === (settings.managed as Managed).dutyUrl?.trim() || (!link.trim() && !(settings.managed as Managed).dutyUrl)}>{link.trim() ? '연결' : '해제'}</button>
        </form>
        <div className="mg-wrap" aria-disabled={!m.on}>
          <table className="mg">
            <thead><tr><th scope="col" /><th scope="col" className="mg-time" />{WD.map((wd) => <th key={wd} scope="col" className={wd === 0 ? 'is-sun' : wd === 6 ? 'is-sat' : ''}>{WD_NAME[wd]}</th>)}</tr></thead>
            <tbody>
              {m.times.map(([s, e], i) => (
                <tr key={i} className={i > 0 && mins(s) - mins(m.times[i - 1][1]) >= 30 ? 'mg-gap' : ''}>
                  <th scope="row">{i + 1 - zero}</th>
                  <td className="mg-time">{s}<small>{e}</small></td>
                  {WD.map((wd) => (
                    <td key={wd}>
                      <button type="button" className={`mg-cell${has(wd, i + 1) ? ' is-on' : ''}${isDuty(wd, i + 1) ? ' is-duty' : ''}`} aria-pressed={has(wd, i + 1)} aria-label={`${WD_NAME[wd]} ${i + 1 - zero}교시`} onClick={() => flip(wd, i + 1)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted num">일주일 {total}교시 · {Math.round((total * 50) / 60)}시간</p>
        <EntryExceptions />
      </div>
    </section>
  );
}

/** 입실 예외 시간: a 교시 has begun, yet one may come in quietly (10:00–10:20, 16:00–16:20 at first). */
function EntryExceptions() {
  const { settings, refresh } = useSession();
  const run = useAction();
  const saved = ((settings as { entryExceptions?: [string, string][] }).entryExceptions ?? [['10:00', '10:20'], ['16:00', '16:20']]);
  const [list, setList] = useState<[string, string][]>(saved);
  useEffect(() => { setList(saved); }, [JSON.stringify(saved)]);
  const changed = JSON.stringify(list) !== JSON.stringify(saved);
  const set = (i: number, k: 0 | 1, v: string) => setList((l) => l.map((x, j) => (j === i ? (k === 0 ? [v, x[1]] : [x[0], v]) : x)));
  return (
    <div className="mg-ex">
      <div className="mg-ex__head"><b>입실 예외 시간</b>
        {changed && <button className="btn btn-sm btn-primary" onClick={async () => { if (await run(() => patch('/api/settings', { entryExceptions: list.filter(([a, b]) => a && b && a < b) }), '저장했어요.')) refresh(); }}>저장</button>}
      </div>
      {list.map(([a, b], i) => (
        <div key={i} className="mg-ex__row">
          <input className="input num" type="time" value={a} onChange={(e) => set(i, 0, e.target.value)} aria-label="시작" />
          <span>–</span>
          <input className="input num" type="time" value={b} onChange={(e) => set(i, 1, e.target.value)} aria-label="끝" />
          <button type="button" className="btn btn-sm" onClick={() => setList((l) => l.filter((_, j) => j !== i))}>빼기</button>
        </div>
      ))}
      {list.length < 6 && <button type="button" className="btn btn-sm" onClick={() => setList((l) => [...l, ['22:00', '22:20']])}>추가</button>}
    </div>
  );
}

/** This browser's notifications (할 일 시간, X, 독서실 입퇴실). */
export function SitePush() {
  const toast = useToast();
  const run = useAction();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { void pushOn().then(setOn); }, []);
  async function toggle(v: boolean) {
    if (!v) { await studentPush.off(); setOn(false); return; }
    const { key } = await get<{ key: string }>('/api/push/key');
    const err = await studentPush.on(key).catch((e: Error) => e.message);
    if (err) toast(err, 'error'); else { setOn(true); void run(() => post('/api/push/test')); }
  }
  return (
    <section className="panel">
      <div className="panel-head"><div><h2>사이트 알림</h2></div></div>
      <div className="panel-body stack">
        <SwitchRow checked={Boolean(on)} onChange={(v) => void toggle(v)}>이 기기에서 알림 받기</SwitchRow>
      </div>
    </section>
  );
}

type Link = { id: string; name: string; token: string; devices: number; approvers: number };
type Req = { id: string; summary: string; status: 'pending' | 'applied' | 'approved' | 'rejected' | 'cancelled' | 'failed' | 'reverted'; result: string; created_at: string };

/** Plan changes waiting for (or decided by) a parent. */
export function PlanRequests() {
  const run = useAction();
  const q = useQuery({ queryKey: ['plan-requests'], queryFn: () => get<Req[]>('/api/plan-requests'), refetchInterval: 30_000 });
  useEffect(() => { const on = () => void q.refetch(); window.addEventListener('infotype:plan-pending', on); return () => window.removeEventListener('infotype:plan-pending', on); }, [q]);
  // only what is still open (processed ones are not kept on screen)
  const open = (q.data ?? []).filter((r) => r.status === 'pending' || r.status === 'applied');
  if (!open.length) return null;
  const label = { pending: '승인 대기', applied: '바뀜 · 학부모 확인 전', approved: '승인됨', rejected: '거절됨', cancelled: '취소함', failed: '실패', reverted: '학부모가 되돌림' } as const;
  return (
    <section className="panel">
      <div className="panel-head"><div><h2>계획 변경 요청</h2></div></div>
      <div className="list">
        {open.map((r) => (
          <div key={r.id} className={`list-row plan-req is-${r.status}`}>
            <div className="grow"><div className="title">{r.summary}</div><div className="meta">{label[r.status]}{r.status === 'failed' && r.result ? ` · ${r.result}` : ''}</div></div>
            {r.status === 'pending' && <button className="btn btn-sm" onClick={async () => { if (await run(() => post(`/api/plan-requests/${r.id}/cancel`), '요청을 취소했어요.')) void q.refetch(); }}>취소</button>}
          </div>
        ))}
      </div>
    </section>
  );
}

/** 학부모 링크: one link the parents open without signing in; whoever has it sees everything and approves plan changes. */
export function ParentLinks() {
  const run = useAction();
  const toast = useToast();
  const links = useQuery({ queryKey: ['parent-links'], queryFn: () => get<Link[]>('/api/parent-links') });
  const l = links.data?.[0];
  const url = (x: Link) => `${window.location.origin}/parent/${x.token}`;
  async function share(x: Link) {
    if (navigator.share) { await navigator.share({ title: '공부 확인', url: url(x) }).catch(() => undefined); return; }
    try { await navigator.clipboard.writeText(url(x)); toast('링크를 복사했어요.'); } catch { toast(url(x)); }
  }
  return (
    <section className="panel">
      <div className="panel-head"><div><h2>학부모 링크</h2></div></div>
      <div className="panel-body stack">
        {l ? (
          <div className="row">
            <Bell size={16} />
            <div className="grow"><div className="title">{url(l).replace(/^https?:\/\//, '').slice(0, 34)}…</div><div className="meta">{l.devices ? `알림 ${l.devices}대` : '알림 꺼짐'}</div></div>
            <button className="btn btn-sm btn-primary" onClick={() => void share(l)}><Copy size={15} /> 보내기</button>
          </div>
        ) : (
          <button className="btn btn-primary" onClick={async () => { const r = await run(() => post<Link>('/api/parent-links', {}), '링크를 만들었어요.'); if (r) { await links.refetch(); void share(r); } }}>링크 만들기</button>
        )}
      </div>
    </section>
  );
}

/** 키오스크: the iPad left on the study café desk. */
export function KioskLink() {
  const toast = useToast();
  const run = useAction();
  const q = useQuery({ queryKey: ['student-link'], queryFn: () => get<{ token: string | null }>('/api/student-link') });
  const token = q.data?.token ?? null;
  // one secret for both: the 학생 app and the kiosk open signed in by their address (no passkey); a new one retires the old
  const rows = [
    { path: 'k', title: '키오스크', icon: <MonitorSmartphone size={18} /> },
    { path: 's', title: '학생 앱', icon: <Smartphone size={18} /> },
  ];
  async function make() {
    if (await run(() => post('/api/student-link', {}), token ? '새 주소를 만들었어요. 예전 주소는 이제 안 열려요.' : '주소를 만들었어요.')) void q.refetch();
  }
  return (
    <section className="panel">
      <div className="panel-head"><h2>내 주소</h2><button className="btn btn-sm" onClick={() => void make()}>{token ? '새 주소' : '주소 만들기'}</button></div>
      {token && rows.map((r) => {
        const url = `${window.location.origin}/${r.path}/${token}`;
        return (
          <div key={r.path} className="list-row">
            {r.icon}
            <a className="grow" href={url} style={{ textDecoration: 'none', color: 'inherit', minWidth: 0 }}>
              <div className="title">{r.title}</div>
              <div className="meta num" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{url.replace(/^https?:\/\//, '')}</div>
            </a>
            <button className="btn btn-sm" onClick={() => { void navigator.clipboard?.writeText(url).then(() => toast('주소를 복사했어요.')).catch(() => toast('복사하지 못했어요.', 'error')); }}>복사</button>
          </div>
        );
      })}
    </section>
  );
}

