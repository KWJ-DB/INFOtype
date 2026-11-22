import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Link2, Share2, Trash2, UserPlus, Users } from 'lucide-react';
import { del, get, post } from '../lib/api';
import { Dialog, useAction } from './ui';
import { TimetableWeek, type SharedWeek } from './TimetableWeek';

type Mine = { token: string | null; friends: { id: string; token: string; name: string; live: boolean }[] };
const linkOf = (token: string) => `${window.location.origin}/t/${token}`;

/** My timetable as a link friends can open any week, and the friends' timetables I keep. */
export function TimetableShareDialog({ onClose, addToken }: { onClose: () => void; addToken?: string | null }) {
  const qc = useQueryClient();
  const run = useAction();
  const { data } = useQuery({ queryKey: ['tt-share'], queryFn: () => get<Mine>('/api/timetable-share') });
  const [link, setLink] = useState('');
  const [open, setOpen] = useState<{ id: string; name: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['tt-share'] });
  const add = async (l: string) => {
    const r = await run(() => post<{ id: string; name: string }>('/api/timetable-share/friends', { link: l }), '친구 시간표를 추가했어요.');
    if (r) { setLink(''); void refresh(); setOpen({ id: r.id, name: r.name }); }
  };
  useEffect(() => { if (addToken) void add(addToken); }, [addToken]); // eslint-disable-line react-hooks/exhaustive-deps
  const share = async (token: string) => {
    const url = linkOf(token);
    if (navigator.share) { try { await navigator.share({ title: '내 시간표', url }); return; } catch { /* closed */ } }
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    void run(async () => true, '링크를 복사했어요.');
  };

  if (open) return <FriendWeek id={open.id} name={open.name} onBack={() => setOpen(null)} onClose={onClose} onRemove={async () => { await run(() => del(`/api/timetable-share/friends/${open.id}`), '지웠어요.'); setOpen(null); void refresh(); }} />;
  return (
    <Dialog title="시간표 공유" onClose={onClose}>
      <div className="tts">
        <section className="tts-mine">
          <h3><Link2 size={16} /> 내 시간표 링크</h3>
          {data?.token ? (
            <>
              <div className="tts-link"><span>{linkOf(data.token)}</span></div>
              <div className="tts-row">
                <button className="btn btn-primary" onClick={() => void share(data.token!)}><Share2 size={16} /> 보내기</button>
                <button className="btn" onClick={async () => { await navigator.clipboard?.writeText(linkOf(data.token!)).catch(() => undefined); void run(async () => true, '링크를 복사했어요.'); }}><Copy size={16} /> 복사</button>
                <button className="btn tts-stop" onClick={async () => { await run(() => del('/api/timetable-share'), '공유를 껐어요.'); void refresh(); }}>공유 끄기</button>
              </div>
            </>
          ) : <button className="btn btn-primary btn-block" onClick={async () => { await run(() => post('/api/timetable-share', {}), '링크를 만들었어요.'); void refresh(); }}><Link2 size={16} /> 링크 만들기</button>}
        </section>
        <section className="tts-friends">
          <h3><Users size={16} /> 친구 시간표</h3>
          {data?.friends.map((f) => (
            <button key={f.id} className={`tts-friend${f.live ? '' : ' is-off'}`} onClick={() => setOpen({ id: f.id, name: f.name })}>
              <b>{f.name || '친구'}</b><small>{f.live ? '' : '공유 끝남'}</small>
            </button>
          ))}
          <form className="tts-row" onSubmit={(e) => { e.preventDefault(); if (link.trim()) void add(link.trim()); }}>
            <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="친구가 보낸 링크" aria-label="친구 시간표 링크" />
            <button className="btn" disabled={!link.trim()}><UserPlus size={16} /> 추가</button>
          </form>
        </section>
      </div>
    </Dialog>
  );
}

function FriendWeek({ id, name, onBack, onClose, onRemove }: { id: string; name: string; onBack: () => void; onClose: () => void; onRemove: () => void }) {
  const [w, setW] = useState(0);
  const { data, error } = useQuery({ queryKey: ['tt-friend', id, w], queryFn: () => get<SharedWeek>(`/api/timetable-share/friends/${id}/week?w=${w}`), placeholderData: (p) => p });
  return (
    <Dialog title={`${data?.name || name || '친구'}의 시간표`} onClose={onClose}>
      {error ? <p className="muted">공유가 끝났거나 없는 링크예요.</p> : data ? <TimetableWeek data={data} w={w} onWeek={setW} /> : <p className="muted">불러오는 중</p>}
      <div className="tts-row tts-foot">
        <button className="btn" onClick={onBack}>목록</button>
        <button className="btn tts-stop" onClick={onRemove}><Trash2 size={16} /> 친구 지우기</button>
      </div>
    </Dialog>
  );
}

/** The friends tab: pick a friend, see their week right here; my own link and adding a friend sit below. */
export function FriendsTab({ addToken, onAdded }: { addToken?: string | null; onAdded?: () => void }) {
  const qc = useQueryClient();
  const run = useAction();
  const { data } = useQuery({ queryKey: ['tt-share'], queryFn: () => get<Mine>('/api/timetable-share') });
  const [link, setLink] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [w, setW] = useState(0);
  const refresh = () => qc.invalidateQueries({ queryKey: ['tt-share'] });
  const cur = pick ?? data?.friends[0]?.id ?? null;
  const friendQ = (id: string | null, k: number) => ({ queryKey: ['tt-friend', id, k], queryFn: () => get<SharedWeek>(`/api/timetable-share/friends/${id}/week?w=${k}`), staleTime: 5 * 60_000 });
  const week = useQuery({ ...friendQ(cur, w), enabled: !!cur, placeholderData: (p) => p, retry: false });
  // Neighbouring weeks, and the other friends' current week, come in behind so switching is instant.
  useEffect(() => {
    if (!week.data || !cur) return;
    for (const k of [w + 1, w - 1]) void qc.prefetchQuery(friendQ(cur, k));
    for (const f of data?.friends ?? []) if (f.id !== cur && f.live) void qc.prefetchQuery(friendQ(f.id, 0));
  }, [week.data, cur, w]); // eslint-disable-line react-hooks/exhaustive-deps
  const add = async (l: string) => {
    const r = await run(() => post<{ id: string; name: string }>('/api/timetable-share/friends', { link: l }), '친구 시간표를 추가했어요.');
    if (r) { setLink(''); await refresh(); setPick(r.id); setW(0); }
    onAdded?.();
  };
  useEffect(() => { if (addToken) void add(addToken); }, [addToken]); // eslint-disable-line react-hooks/exhaustive-deps
  const share = async (token: string) => {
    const url = linkOf(token);
    if (navigator.share) { try { await navigator.share({ title: '내 시간표', url }); return; } catch { /* closed */ } }
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    void run(async () => true, '링크를 복사했어요.');
  };
  const friend = data?.friends.find((f) => f.id === cur);
  return (
    <div className="ftab">
      {data && data.friends.length > 0 && (
        <div className="ftab-chips" role="tablist" aria-label="친구">
          {data.friends.map((f) => (
            <button key={f.id} role="tab" aria-selected={f.id === cur} className={`ftab-chip${f.id === cur ? ' is-on' : ''}${f.live ? '' : ' is-off'}`} onClick={() => { setPick(f.id); setW(0); }}>{f.name || '친구'}</button>
          ))}
        </div>
      )}
      {cur && (
        <section className="ftab-week">
          {week.error ? <p className="muted">공유가 끝났거나 없는 링크예요.</p> : week.data ? <TimetableWeek data={week.data} w={w} onWeek={setW} /> : <p className="muted">불러오는 중</p>}
          {friend && <div className="tts-row tts-foot"><span /><button className="btn tts-stop" onClick={async () => { await run(() => del(`/api/timetable-share/friends/${friend.id}`), '지웠어요.'); setPick(null); void refresh(); }}><Trash2 size={16} /> {friend.name || '친구'} 지우기</button></div>}
        </section>
      )}
      <div className="tts ftab-side">
        <section>
          <h3><UserPlus size={16} /> 친구 추가</h3>
          <form className="tts-row" onSubmit={(e) => { e.preventDefault(); if (link.trim()) void add(link.trim()); }}>
            <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="친구가 보낸 링크" aria-label="친구 시간표 링크" />
            <button className="btn" disabled={!link.trim()}><UserPlus size={16} /> 추가</button>
          </form>
        </section>
        <section className="tts-mine">
          <h3><Link2 size={16} /> 내 시간표 링크</h3>
          {data?.token ? (
            <>
              <div className="tts-link"><span>{linkOf(data.token)}</span></div>
              <div className="tts-row">
                <button className="btn btn-primary" onClick={() => void share(data.token!)}><Share2 size={16} /> 보내기</button>
                <button className="btn" onClick={async () => { await navigator.clipboard?.writeText(linkOf(data.token!)).catch(() => undefined); void run(async () => true, '링크를 복사했어요.'); }}><Copy size={16} /> 복사</button>
                <button className="btn tts-stop" onClick={async () => { await run(() => del('/api/timetable-share'), '공유를 껐어요.'); void refresh(); }}>공유 끄기</button>
              </div>
            </>
          ) : <button className="btn btn-primary" onClick={async () => { await run(() => post('/api/timetable-share', {}), '링크를 만들었어요.'); void refresh(); }}><Link2 size={16} /> 링크 만들기</button>}
        </section>
      </div>
    </div>
  );
}
