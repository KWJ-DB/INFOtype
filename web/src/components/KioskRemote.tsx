import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUp } from 'lucide-react';
import { get, post } from '../lib/api';

type Popup = { id: string; title?: string; buttons?: string[]; input?: boolean };

/** 폰으로 누르기: the popup up on the kiosk, answered from here (the kiosk presses what is tapped). */
export function KioskRemote() {
  const q = useQuery({
    queryKey: ['kiosk-remote'],
    queryFn: () => get<{ popup: Popup | null }>('/api/remote'),
    refetchInterval: () => (document.visibilityState === 'visible' ? 2000 : false),
    staleTime: 1000,
  });
  const p = q.data?.popup ?? null;
  const [done, setDone] = useState<string | null>(null);
  const [text, setText] = useState('');
  useEffect(() => { setText(''); }, [p?.id]);
  if (!p || done === p.id || (!p.buttons?.length && !p.input)) return null;
  const send = async (body: { index?: number; text?: string }) => {
    setDone(p.id);
    await post('/api/remote', { id: p.id, ...body }).catch(() => setDone(null));
    window.setTimeout(() => void q.refetch(), 1500);
  };
  return (
    <div className="kr" role="dialog" aria-label="키오스크">
      <div className="kr__card">
        <span className="kr__from">키오스크</span>
        {p.title && <h2>{p.title}</h2>}
        {p.input && (
          <form className="kr__ask" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send({ text: text.trim() }); }}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="사유" aria-label="사유" />
            <button className="round-send" disabled={!text.trim()} aria-label="보내기"><ArrowUp size={22} strokeWidth={2.6} /></button>
          </form>
        )}
        {(p.buttons ?? []).filter((b) => b && b !== '보내기' && b !== '시작').length > 0 && (
          <div className="kr__btns">
            {(p.buttons ?? []).map((b, i) => (b && b !== '보내기' && b !== '시작' ? <button key={`${i}-${b}`} type="button" onClick={() => void send({ index: i })}>{b}</button> : null))}
          </div>
        )}
      </div>
    </div>
  );
}
