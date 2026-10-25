import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Flame, Trash2 } from 'lucide-react';
import { del, get, post } from '../lib/api';
import { Empty, Skeleton, useAction, useConfirm } from '../components/ui';

type Habit = { id: string; title: string; doneToday: boolean; streak: number; total: number; week: boolean[] };

/** 습관: tick it once a day; the streak counts the days in a row. */
export default function Habits() {
  const run = useAction();
  const confirm = useConfirm();
  const { data, isLoading, refetch } = useQuery({ queryKey: ['habits'], queryFn: () => get<{ today: string; habits: Habit[] }>('/api/habits') });
  const [title, setTitle] = useState('');
  const doneCount = data?.habits.filter((h) => h.doneToday).length ?? 0;

  async function add(e: FormEvent) {
    e.preventDefault();
    if (await run(() => post('/api/habits', { title }), '습관을 만들었어요.')) {
      setTitle('');
      refetch();
    }
  }

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <h1>습관</h1>
          <p>{data?.habits.length ? `오늘 ${doneCount}/${data.habits.length}개 했어요.` : '매일 하고 싶은 작은 일을 적어 두고, 하나씩 체크해요.'}</p>
        </div>
      </div>

      <section className="panel panel-flush">
        <form className="quick-add is-simple" onSubmit={add}>
          <input className="input grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="영단어 10개, 물 마시기 …" maxLength={40} aria-label="새 습관" />
          <button className="btn" disabled={!title.trim()}>추가</button>
        </form>
        {isLoading ? <div className="panel-pad"><Skeleton h={120} /></div> : !data?.habits.length ? (
          <Empty icon={<Flame />} title="아직 습관이 없어요">위 칸에 적고 Enter를 누르면 만들어져요.</Empty>
        ) : (
          <div className="list">
            {data.habits.map((h) => (
              <div key={h.id} className="list-row">
                <button
                  className={`task-check ${h.doneToday ? 'is-done' : ''}`}
                  aria-label={h.doneToday ? `${h.title} 체크 해제` : `${h.title} 오늘 했어요`}
                  aria-pressed={h.doneToday}
                  style={h.doneToday ? { background: 'var(--ok)', borderColor: 'var(--ok)', color: '#fff' } : undefined}
                  onClick={async () => { if (await run(() => post(`/api/habits/${h.id}/toggle`, { done: !h.doneToday }))) refetch(); }}
                >
                  {h.doneToday && <Check size={18} />}
                </button>
                <div className="grow">
                  <div className="title">{h.title}</div>
                  <div className="meta" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span aria-label="최근 7일" style={{ display: 'inline-flex', gap: 3 }}>
                      {h.week.map((on, i) => <i key={i} style={{ width: 9, height: 9, borderRadius: 3, background: on ? 'var(--ok)' : 'var(--line-strong)', display: 'inline-block' }} />)}
                    </span>
                    {h.streak > 0 ? <span><Flame size={12} style={{ verticalAlign: -1 }} /> {h.streak}일 연속</span> : <span>총 {h.total}일</span>}
                  </div>
                </div>
                <button className="icon-btn sm" aria-label="삭제" onClick={async () => {
                  if (!(await confirm({ title: '습관을 지울까요?', body: '체크한 기록도 같이 지워져요.', confirm: '삭제', danger: true }))) return;
                  if (await run(() => del(`/api/habits/${h.id}`), '삭제했어요.')) refetch();
                }}><Trash2 /></button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
