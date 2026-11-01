import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Backpack, Trash2 } from 'lucide-react';
import { del, get, post } from '../lib/api';
import { longDate } from '../lib/format';
import { Empty, Field, Skeleton, useAction } from '../components/ui';

type Item = { id: string; title: string; subject: string; packed?: boolean; date?: string | null };
type Data = { day: string; next: Item[]; all: Item[] };

/** 준비물: tell it once ("체육 → 체육복") and it shows up the day before that class. */
export default function Supplies() {
  const run = useAction();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['supplies'], queryFn: () => get<Data>('/api/supplies') });
  const [title, setTitle] = useState('');
  const [type, setType] = useState<'normal' | 'worksheet'>('normal');
  const [subject, setSubject] = useState('');
  const [date, setDate] = useState('');

  async function add(e: FormEvent) {
    e.preventDefault();
    if (await run(() => post('/api/supplies', { title: type === 'worksheet' ? `학습지 · ${title}` : title, subject, date: date || null }), '준비물을 저장했어요.')) {
      setTitle('');
      setType('normal');
      setSubject('');
      setDate('');
      refetch();
    }
  }

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <h1>준비물</h1>
          <p>과목을 정해 두면 그 수업 전날에, 날짜를 정하면 그날 전에 챙길 것으로 떠요.</p>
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
                <input type="checkbox" checked={Boolean(x.packed)} onChange={async (e) => { if (await run(() => post(`/api/supplies/${x.id}/pack`, { day: data.day, packed: e.target.checked }))) refetch(); }} />
                <div className="grow"><div className="title" style={x.packed ? { textDecoration: 'line-through', opacity: .6 } : undefined}>{x.title}</div>{x.subject && <div className="meta">{x.subject}</div>}</div>
              </label>
            ))}
          </div>
        )}
      </section>

      <section className="panel panel-flush">
        <div className="panel-head"><h2>준비물 추가</h2></div>
        <form className="stack panel-body" onSubmit={add}>
          <Field label="종류"><select className="select" value={type} onChange={(e) => setType(e.target.value as 'normal' | 'worksheet')}><option value="normal">일반 준비물</option><option value="worksheet">학습지</option></select></Field>
          <Field label={type === 'worksheet' ? '학습지 이름' : '준비물'}><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={type === 'worksheet' ? '예: 수학 3단원 학습지' : '체육복, 미술 재료 …'} maxLength={80} required /></Field>
          <div className="row-wrap">
            <Field label="과목 (그 수업 전날마다)"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="체육" maxLength={30} /></Field>
            <Field label="또는 날짜 (한 번만)"><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </div>
          <div><button className="btn btn-primary" disabled={!title.trim() || (!subject.trim() && !date)}>추가</button></div>
        </form>
      </section>

      {!!data?.all.length && (
        <section className="panel panel-flush">
          <div className="panel-head"><h2>등록한 준비물</h2></div>
          <div className="list">
            {data.all.map((x) => (
              <div key={x.id} className="list-row">
                <div className="grow"><div className="title">{x.title}</div><div className="meta">{x.date ? `${x.date.slice(5).replace('-', '/')} 한 번` : `${x.subject} 수업 전날`}</div></div>
                <button className="icon-btn sm" aria-label="삭제" onClick={async () => { if (await run(() => del(`/api/supplies/${x.id}`), '삭제했어요.')) refetch(); }}><Trash2 /></button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
