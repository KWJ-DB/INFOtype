import { ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { useAction } from './ui';

type Pending = { date: string; n: number; no?: number; start: string; end: string; studied: number; cafe: number };

/** A 관리형 period that went by without study: the student writes why (the parents read it). */
export function ReasonPrompt({ dark = false, inline = false }: { dark?: boolean; inline?: boolean }) {
  const run = useAction();
  const q = useQuery({ queryKey: ['managed-pending'], queryFn: () => get<Pending[]>('/api/managed/pending'), refetchInterval: 60_000, staleTime: 30_000 });
  const [text, setText] = useState('');
  const p = q.data?.[0];
  if (!p) return null;
  const [, m, d] = p.date.split('-').map(Number);
  async function send() {
    if (!p || !text.trim()) return;
    if (await run(() => post('/api/managed/reason', { date: p.date, n: p.n, reason: text.trim() }), '보냈어요.')) { setText(''); void q.refetch(); }
  }
  return (
    <div className={`reason-prompt${dark ? ' is-dark' : ''}${inline ? ' is-inline' : ''}`} role="dialog" aria-label={`${p.no ?? p.n}교시 사유`}>
      <div className="reason-prompt__head">
        <b>{p.no ?? p.n}교시 사유</b>
        <span className="num">{m}/{d} {p.start}–{p.end}</span>
        {(q.data?.length ?? 0) > 1 && <em className="num">{q.data!.length}</em>}
      </div>
      <div className="reason-prompt__chips" role="group" aria-label="사유">
        {['학원', '학교', '병원', '집에서 공부', '이동 중', '다른 좌석 이용'].map((r) => (
          <button key={r} type="button" className={`chip${text === r ? ' is-on' : ''}`} aria-pressed={text === r} onClick={() => setText(r)}>{r}</button>
        ))}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="사유" aria-label="사유" />
        <button className="round-send" disabled={!text.trim()} aria-label="보내기"><ArrowUp size={20} strokeWidth={2.6} /></button>
      </form>
    </div>
  );
}
