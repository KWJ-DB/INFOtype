import { useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Backpack, Trash2 } from 'lucide-react';
import { del, get, post } from '../lib/api';
import { longDate } from '../lib/format';
import { Dialog, Empty, Field, Skeleton, useAction } from '../components/ui';
import { Scanner } from './Materials';
import { scanBurst } from '../components/ScanBurst';
import { DateInput } from '../components/DateTimeInput';

type Item = { id: string; title: string; subject: string; academy?: string; weekdays?: number[]; packed?: boolean; date?: string | null; material_id?: string | null; folder_id?: string | null };
type Pick = { id: string; title: string; kind: 'material' | 'folder' };
type Data = { day: string; next: Item[]; all: Item[] };

/** 준비물: tell it once ("체육 → 체육복") and it shows up the day before that class. */
export default function Supplies() {
  const run = useAction();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['supplies'], queryFn: () => get<Data>('/api/supplies') });
  const [title, setTitle] = useState('');
  const [type, setType] = useState<'normal' | 'worksheet'>('normal');
  const [subject, setSubject] = useState('');
  const [date, setDate] = useState('');
  const [when, setWhen] = useState<'subject' | 'academy' | 'weekday' | 'date'>('subject');
  const [days, setDays] = useState<number[]>([]);
  const [academy, setAcademy] = useState('');
  const { data: academies } = useQuery({ queryKey: ['recurring-events'], queryFn: () => get<{ id: string; title: string; category: string; weekday: number }[]>('/api/recurring-events').catch(() => []) });
  const academyNames = [...new Set((academies ?? []).map((a) => a.title))];
  const [pick, setPick] = useState('');
  const [scanFor, setScanFor] = useState<Item | null>(null);
  const [scanErr, setScanErr] = useState('');
  const busy = useRef(false);
  const { data: picks } = useQuery({
    queryKey: ['supply-picks'],
    queryFn: async () => {
      const [m, f] = await Promise.all([get<{ id: string; title: string; code: string }[]>('/api/materials'), get<{ id: string; name: string; code: string }[]>('/api/materials/folders')]);
      return [...f.map((x): Pick => ({ id: 'f:' + x.id, title: `L자파일 · ${x.name}`, kind: 'folder' })), ...m.map((x): Pick => ({ id: 'm:' + x.id, title: x.title, kind: 'material' }))];
    },
  });

  async function add(e: FormEvent) {
    e.preventDefault();
    const linked = type === 'worksheet' ? pick : '';
    const timing = { subject: when === 'subject' ? subject : '', academy: when === 'academy' ? academy : '', weekdays: when === 'weekday' ? days : [], date: when === 'date' ? date || null : null };
    const body = linked
      ? { title: '', ...timing, ...(linked.startsWith('f:') ? { folder_id: linked.slice(2) } : { material_id: linked.slice(2) }) }
      : { title, ...timing };
    if (await run(() => post('/api/supplies', body), '준비물을 저장했어요.')) {
      setPick('');
      setTitle('');
      setType('normal');
      setSubject('');
      setAcademy('');
      setDays([]);
      setDate('');
      refetch();
    }
  }

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <h1>준비물</h1>
          <p>과목이나 학원을 정해 두면 그 전날에, 날짜를 정하면 그날 전에 챙길 것으로 떠요.</p>
        </div>
      </div>

      <section className="panel panel-flush">
        <div className="panel-head"><h2>{data ? `${longDate(data.day)} 챙길 것` : '다음 등교일 챙길 것'}</h2></div>
        {isLoading ? <div className="panel-pad"><Skeleton h={90} /></div> : !data?.next.length ? (
          <Empty icon={<Backpack />} title="챙길 게 없어요">다음 등교일 수업과 날짜에 맞는 준비물이 없어요.</Empty>
        ) : (
          <div className="list">
            {data.next.map((x) => (
              <label key={x.id} className="list-row" style={{ cursor: 'pointer' }}>
                {x.material_id || x.folder_id
                  ? <input type="checkbox" checked={Boolean(x.packed)} title="체크하면 카메라가 열려요. 라벨 QR을 찍으면 챙겨져요" onChange={(e) => { if (e.target.checked) { setScanErr(''); setScanFor(x); } else void run(() => post(`/api/supplies/${x.id}/pack`, { day: data.day, packed: false })).then(() => refetch()); }} />
                  : <input type="checkbox" checked={Boolean(x.packed)} onChange={async (e) => { if (await run(() => post(`/api/supplies/${x.id}/pack`, { day: data.day, packed: e.target.checked }))) refetch(); }} />}
                <div className="grow"><div className="title" style={x.packed ? { textDecoration: 'line-through', opacity: .6 } : undefined}>{x.title}</div><div className="meta">{[x.subject || x.academy, (x.material_id || x.folder_id) && (x.packed ? '가방에 넣었어요' : '체크하고 라벨 QR 찍기')].filter(Boolean).join(' · ')}</div></div>
              </label>
            ))}
          </div>
        )}
      </section>

      <section className="panel panel-flush">
        <div className="panel-head"><h2>준비물 추가</h2></div>
        <form className="stack panel-body" onSubmit={add}>
          <Field label="종류"><select className="select" value={type} onChange={(e) => setType(e.target.value as 'normal' | 'worksheet')}><option value="normal">일반 준비물</option><option value="worksheet">학습지</option></select></Field>
          {type === 'worksheet'
            ? <Field label="자료함에서 고르기"><select className="select" value={pick} onChange={(e) => setPick(e.target.value)} required><option value="">고르세요</option>{(picks ?? []).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></Field>
            : <Field label="준비물"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="체육복, 미술 재료 …" maxLength={80} required /></Field>}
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
          <div><button className="btn btn-primary" disabled={(type === 'worksheet' ? !pick : !title.trim()) || (when === 'subject' ? !subject.trim() : when === 'academy' ? !academy.trim() : when === 'weekday' ? !days.length : !date)}>추가</button></div>
        </form>
      </section>

      {!!data?.all.length && (
        <section className="panel panel-flush">
          <div className="panel-head"><h2>등록한 준비물</h2></div>
          <div className="list">
            {data.all.map((x) => (
              <div key={x.id} className="list-row">
                <div className="grow"><div className="title">{x.title}</div><div className="meta">{x.date ? `${x.date.slice(5).replace('-', '/')} 한 번` : x.academy ? `${x.academy} 가기 전` : x.weekdays?.length ? `매주 ${[...x.weekdays].sort().map((d) => '일월화수목금토'[d]).join('·')}` : `${x.subject} 수업 전날`}</div></div>
                <button className="icon-btn sm" aria-label="삭제" onClick={async () => { if (await run(() => del(`/api/supplies/${x.id}`), '삭제했어요.')) refetch(); }}><Trash2 /></button>
              </div>
            ))}
          </div>
        </section>
      )}
      {scanFor && data && (
        <Dialog title="라벨 찍어서 챙기기" onClose={() => setScanFor(null)} className="pack-scan">
          <div className="pack-scan__head"><Backpack /><div><b>{scanFor.title}</b><small>라벨 QR을 비추면 챙긴 것으로 표시하고, 위치를 ‘가방’으로 바꿔요</small></div></div>
          <Scanner continuous manualEntry={false} scanSound hint="라벨 QR을 네모 안에 맞춰 주세요." onCode={async (code) => {
            if (busy.current) return;
            busy.current = true;
            try {
              await post(`/api/supplies/${scanFor.id}/pack-scan`, { day: data.day, code });
              scanBurst(scanFor.title, 'pack');
              setScanFor(null);
              refetch();
            } catch (e) { setScanErr((e as Error).message || '라벨을 읽지 못했어요.'); } finally { busy.current = false; }
          }} />
          {scanErr && <p className="small danger-text pack-scan__err">{scanErr}</p>}
        </Dialog>
      )}
    </div>
  );
}
