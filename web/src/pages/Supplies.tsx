import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Backpack, Check, FolderOpen, Search, Trash2 } from 'lucide-react';
import { del, get, post } from '../lib/api';
import { longDate } from '../lib/format';
import { Dialog, Empty, Field, Skeleton, useAction } from '../components/ui';
import { Scanner } from './Materials';
import { scanBurst } from '../components/ScanBurst';
import { DateInput } from '../components/DateTimeInput';

type Link = { id: string; kind: 'material' | 'folder'; name: string; code: string; location: string; packed: boolean };
type Item = { id: string; title: string; subject: string; academy?: string; weekdays?: number[]; packed?: boolean; date?: string | null; items?: Link[] };
type Pick = { id: string; title: string; sub: string; kind: 'material' | 'folder' };
type Data = { day: string; next: Item[]; today?: { day: string; items: Item[] }; all: Item[] };

/** 준비물: tell it once ("체육 → 체육복") and it shows up the day before that class. 자료 are packed by scanning each label. */
export default function Supplies() {
  const run = useAction();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['supplies'], queryFn: () => get<Data>('/api/supplies') });
  const [title, setTitle] = useState('');
  const [type, setType] = useState<'normal' | 'material'>('normal');
  const [subject, setSubject] = useState('');
  const [date, setDate] = useState('');
  const [when, setWhen] = useState<'subject' | 'academy' | 'weekday' | 'date'>('subject');
  const [days, setDays] = useState<number[]>([]);
  const [academy, setAcademy] = useState('');
  const { data: academies } = useQuery({ queryKey: ['recurring-events'], queryFn: () => get<{ id: string; title: string; category: string; weekday: number }[]>('/api/recurring-events').catch(() => []) });
  const academyNames = [...new Set((academies ?? []).map((a) => a.title))];
  const [picked, setPicked] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [scanFor, setScanFor] = useState<(Item & { day: string }) | null>(null);
  const [scanMsg, setScanMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const busy = useRef(false);
  const { data: picks } = useQuery({
    queryKey: ['supply-picks'],
    queryFn: async () => {
      const [m, f] = await Promise.all([get<{ id: string; title: string; code: string; subject: string }[]>('/api/materials'), get<{ id: string; name: string; code: string; subject: string }[]>('/api/materials/folders')]);
      return [...f.map((x): Pick => ({ id: 'f:' + x.id, title: x.name, sub: ['L자파일', x.subject].filter(Boolean).join(' · '), kind: 'folder' })), ...m.map((x): Pick => ({ id: 'm:' + x.id, title: x.title, sub: [x.subject, x.code].filter(Boolean).join(' · '), kind: 'material' }))];
    },
  });
  const shown = useMemo(() => (picks ?? []).filter((p) => !q.trim() || (p.title + p.sub).toLowerCase().includes(q.trim().toLowerCase())), [picks, q]);

  async function add(e: FormEvent) {
    e.preventDefault();
    const timing = { subject: when === 'subject' ? subject : '', academy: when === 'academy' ? academy : '', weekdays: when === 'weekday' ? days : [], date: when === 'date' ? date || null : null };
    const body = type === 'material' ? { title: title.trim(), ...timing, links: picked } : { title, ...timing };
    if (await run(() => post('/api/supplies', body), '준비물을 저장했어요.')) {
      setPicked([]); setQ(''); setTitle(''); setType('normal'); setSubject(''); setAcademy(''); setDays([]); setDate('');
      refetch();
    }
  }

  // The scan dialog follows the live list, so each scanned 자료 ticks off in place.
  const scanning = scanFor ? { ...([...(data?.next ?? []), ...(data?.today?.items ?? [])].find((x) => x.id === scanFor.id) ?? scanFor), day: scanFor.day } : null;
  const scanDay = scanFor?.day ?? '';
  const scanItems = scanning?.items ?? [];
  const scanDone = scanItems.filter((x) => x.packed).length;

  function renderList(list: Item[], day: string) {
    return (
        <div className="list">
            {list.map((x) => {
              const links = x.items ?? [];
              const done = links.filter((l) => l.packed).length;
              return (
                <label key={x.id} className="list-row supply-row" style={{ cursor: 'pointer' }}>
                  {links.length
                    ? <input type="checkbox" checked={Boolean(x.packed)} title="체크하면 카메라가 열려요. 자료 라벨을 하나씩 찍어요" onChange={(e) => { if (e.target.checked || !x.packed) { setScanMsg(null); setScanFor({ ...x, day }); } else void run(() => post(`/api/supplies/${x.id}/pack`, { day: day, packed: false })).then(() => refetch()); }} />
                    : <input type="checkbox" checked={Boolean(x.packed)} onChange={async (e) => { if (await run(() => post(`/api/supplies/${x.id}/pack`, { day: day, packed: e.target.checked }))) refetch(); }} />}
                  <div className="grow">
                    <div className="title" style={x.packed ? { textDecoration: 'line-through', opacity: .6 } : undefined}>{x.title}</div>
                    <div className="meta">{[x.subject || x.academy, links.length ? (x.packed ? '가방에 다 넣었어요' : `자료 ${done}/${links.length} · 체크하고 라벨 찍기`) : ''].filter(Boolean).join(' · ')}</div>
                    {links.length > 1 && <div className="supply-chips">{links.map((l) => <span key={l.id} data-on={l.packed || undefined}>{l.packed && <Check />}{l.name}</span>)}</div>}
                  </div>
                </label>
              );
            })}
          </div>
    );
  }

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <h1>준비물</h1>
          <p>스카에서 오늘 이따 쓸 것과 다음 등교일 것을 한 번에 챙겨요.</p>
        </div>
      </div>

      {/* 스카에서 한 번에: 오늘 이따 쓸 것(밤 10시 전까지만)과 다음 등교일 것을 같이 챙겨요 */}
      <section className="panel panel-flush">
        <div className="panel-head"><h2>스카에서 챙길 것</h2>{data && <span className="small muted">챙기면 위치가 ‘가방’으로 바뀌어요</span>}</div>
        {isLoading ? <div className="panel-pad"><Skeleton h={90} /></div> : !data?.next.length && !data?.today?.items.length ? (
          <Empty icon={<Backpack />} title="챙길 게 없어요">오늘 남은 일정과 다음 등교일 수업·학원에 맞는 준비물이 없어요.</Empty>
        ) : (
          <>
            {!!data?.today?.items.length && <><div className="supply-group"><b>오늘 이따</b><span>밤 10시 전까지</span></div>{renderList(data.today.items, data.today.day)}</>}
            {!!data?.next.length && <><div className="supply-group"><b>{longDate(data.day)}</b><span>내일 것도 지금 같이</span></div>{renderList(data.next, data.day)}</>}
          </>
        )}
      </section>

      <section className="panel panel-flush">
        <div className="panel-head"><h2>준비물 추가</h2></div>
        <form className="stack panel-body" onSubmit={add}>
          <Field label="종류">
            <div className="segmented" role="group" aria-label="종류">
              {([['normal', '일반 준비물'], ['material', '자료함 자료']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={type === v} onClick={() => setType(v)}>{l}</button>)}
            </div>
          </Field>
          {type === 'material' ? (
            <>
              <Field label={`자료 고르기${picked.length ? ` · ${picked.length}개` : ''}`} hint="여러 개 고를 수 있어요. 챙길 때 하나씩 찍어요">
                <div className="supply-pick">
                  <label className="supply-pick__search"><Search /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="자료 이름·과목·코드 검색" /></label>
                  <div className="supply-pick__list">
                    {shown.map((p) => {
                      const on = picked.includes(p.id);
                      return (
                        <button type="button" key={p.id} className="supply-pick__row" aria-pressed={on} onClick={() => setPicked((o) => on ? o.filter((x) => x !== p.id) : [...o, p.id])}>
                          <span className="supply-pick__box">{on && <Check />}</span>
                          {p.kind === 'folder' && <FolderOpen className="supply-pick__ic" />}
                          <span className="supply-pick__txt"><b>{p.title}</b>{p.sub && <small>{p.sub}</small>}</span>
                        </button>
                      );
                    })}
                    {!shown.length && <p className="small muted" style={{ padding: 12 }}>찾는 자료가 없어요.</p>}
                  </div>
                </div>
              </Field>
              <Field label="이름 (선택)"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={picked.length > 1 ? '예: 수학 학원 자료' : '비우면 자료 이름으로'} maxLength={80} /></Field>
            </>
          ) : <Field label="준비물"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="체육복, 미술 재료 …" maxLength={80} required /></Field>}
          <Field label="언제 챙길까요?">
            <div className="segmented" role="group" aria-label="언제">
              {([['subject', '과목 수업 전날'], ['academy', '학원 가기 전'], ['weekday', '요일마다'], ['date', '날짜 한 번']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={when === v} onClick={() => setWhen(v)}>{l}</button>)}
            </div>
          </Field>
          {when === 'subject' && <Field label="과목"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="체육" maxLength={30} /></Field>}
          {when === 'academy' && <Field label="학원" hint={academyNames.length ? '일정에 등록한 학원 가는 날 전에 떠요' : '일정 › 고정 일정에 학원을 먼저 등록해 주세요'}>
            {academyNames.length
              ? <select className="select" value={academy} onChange={(e) => setAcademy(e.target.value)}><option value="">고르세요</option>{academyNames.map((n) => <option key={n} value={n}>{n}</option>)}</select>
              : <input className="input" value={academy} onChange={(e) => setAcademy(e.target.value)} placeholder="수학 학원" maxLength={40} />}
          </Field>}
          {when === 'weekday' && <Field label="반복 요일" hint="고른 요일마다 그 전날 챙길 것으로 떠요">
            <div className="supply-days">{['일', '월', '화', '수', '목', '금', '토'].map((d, i) => <button key={d} type="button" aria-pressed={days.includes(i)} onClick={() => setDays((o) => o.includes(i) ? o.filter((x) => x !== i) : [...o, i])}>{d}</button>)}</div>
          </Field>}
          {when === 'date' && <Field label="날짜 (한 번만)"><DateInput className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>}
          <div><button className="btn btn-primary" disabled={(type === 'material' ? !picked.length : !title.trim()) || (when === 'subject' ? !subject.trim() : when === 'academy' ? !academy.trim() : when === 'weekday' ? !days.length : !date)}>추가</button></div>
        </form>
      </section>

      {!!data?.all.length && (
        <section className="panel panel-flush">
          <div className="panel-head"><h2>등록한 준비물</h2></div>
          <div className="list">
            {data.all.map((x) => (
              <div key={x.id} className="list-row">
                <div className="grow"><div className="title">{x.title}</div><div className="meta">{[x.date ? `${x.date.slice(5).replace('-', '/')} 한 번` : x.academy ? `${x.academy} 가기 전` : x.weekdays?.length ? `매주 ${[...x.weekdays].sort().map((d) => '일월화수목금토'[d]).join('·')}` : `${x.subject} 수업 전날`, x.items?.length ? `자료 ${x.items.length}개` : ''].filter(Boolean).join(' · ')}</div></div>
                <button className="icon-btn sm" aria-label="삭제" onClick={async () => { if (await run(() => del(`/api/supplies/${x.id}`), '삭제했어요.')) refetch(); }}><Trash2 /></button>
              </div>
            ))}
          </div>
        </section>
      )}
      {scanning && data && scanDay && (
        <Dialog title="자료 찍어서 챙기기" onClose={() => setScanFor(null)} className="pack-scan">
          <div className="pack-scan__head"><Backpack /><div><b>{scanning.title}</b><small>{scanItems.length > 1 ? `자료 ${scanItems.length}개를 하나씩 찍어요 · ${scanDone}/${scanItems.length} 챙김` : '라벨 QR을 비추면 챙기고, 위치를 ‘가방’으로 바꿔요'}</small></div></div>
          {scanItems.length > 1 && <div className="pack-scan__list">{scanItems.map((l) => <span key={l.id} data-on={l.packed || undefined}><i>{l.packed && <Check />}</i>{l.name}</span>)}</div>}
          <Scanner continuous manualEntry={false} scanSound hint="라벨 QR을 네모 안에 맞춰 주세요." onCode={async (code) => {
            if (busy.current) return;
            busy.current = true;
            try {
              const r = await post<{ complete: boolean; done: number; total: number; name: string }>(`/api/supplies/${scanning.id}/pack-scan`, { day: scanDay, code });
              await refetch();
              if (r.complete) { scanBurst(scanning.title, 'pack'); setScanFor(null); }
              else setScanMsg({ ok: true, text: `${r.name} 챙겼어요 · ${r.done}/${r.total}` });
            } catch (e) { setScanMsg({ ok: false, text: (e as Error).message || '라벨을 읽지 못했어요.' }); } finally { busy.current = false; }
          }} />
          {scanMsg && <p className={`small pack-scan__err${scanMsg.ok ? ' ok' : ' danger-text'}`} key={scanMsg.text}>{scanMsg.text}</p>}
        </Dialog>
      )}
    </div>
  );
}
