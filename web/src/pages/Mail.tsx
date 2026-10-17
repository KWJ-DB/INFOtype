import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckSquare, Mail as MailIcon, Paperclip, RefreshCw } from 'lucide-react';
import { get } from '../lib/api';
import { useSession } from '../lib/session';
import { bytes, relativeTime, todayKST } from '../lib/format';
import type { MailMessage, MailSummary } from '../lib/types';
import { Empty, Segmented, Skeleton } from '../components/ui';
import { TaskDialog } from '../components/tasks';

type Provider = 'gmail' | 'icloud';
const BASE: Record<Provider, string> = { gmail: '/api/integrations/gmail/messages', icloud: '/api/integrations/icloud-mail/messages' };

function sender(from: string) {
  const m = from.match(/^"?([^"<]+)"?\s*</);
  return (m ? m[1] : from).trim();
}

export default function Mail() {
  const { me } = useSession();
  const connected = { gmail: Boolean(me.integrations.gmail?.connected), icloud: Boolean(me.integrations.icloud_mail?.connected) };
  const [provider, setProvider] = useState<Provider>(connected.gmail || !connected.icloud ? 'gmail' : 'icloud');
  const [selected, setSelected] = useState<string | null>(null);
  const [toTask, setToTask] = useState<MailMessage | null>(null);
  const list = useQuery({ queryKey: ['mail', provider], queryFn: () => get<{ messages: MailSummary[] }>(BASE[provider]), enabled: connected[provider], staleTime: 60_000 });
  const message = useQuery({ queryKey: ['mail', provider, selected], queryFn: () => get<MailMessage>(`${BASE[provider]}/${selected}`), enabled: Boolean(selected) });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>메일</h1>
          <p>Gmail과 iCloud 메일을 읽기 전용으로 모아 봐요. 메일을 바로 할 일로 바꿀 수 있어요.</p>
        </div>
        <div className="row">
          <Segmented<Provider> label="메일 계정" value={provider} onChange={(p) => { setProvider(p); setSelected(null); }} options={[{ value: 'gmail', label: 'Gmail' }, { value: 'icloud', label: 'iCloud' }]} />
          {connected[provider] && <button className="icon-btn" onClick={() => list.refetch()} aria-label="새로고침"><RefreshCw /></button>}
        </div>
      </div>
      {!connected[provider] ? (
        <div className="panel">
          <Empty icon={<MailIcon />} title={`${provider === 'gmail' ? 'Gmail' : 'iCloud 메일'}이 연결되지 않았어요`} action={<Link to="/settings/connections" className="btn btn-primary btn-sm">연결하러 가기</Link>}>
            {provider === 'icloud' ? 'Apple 계정에서 앱 전용 암호를 만들어 연결해요. 암호는 암호화해서 보관해요.' : 'Google 계정으로 로그인해 읽기 권한만 허용해요.'}
          </Empty>
        </div>
      ) : (
        <div className="panel panel-flush mail">
          <div className="mail-list" style={selected ? undefined : {}}>
            {list.isLoading ? <div className="panel-pad"><Skeleton h={300} /></div> : list.error ? (
              <Empty title="메일을 불러오지 못했어요">{(list.error as Error).message}</Empty>
            ) : !list.data?.messages.length ? <Empty title="받은 메일이 없어요" /> : (
              list.data.messages.map((m) => (
                <button key={m.id} className={`mail-item ${m.unread ? 'unread' : ''}`} aria-current={selected === m.id} onClick={() => setSelected(m.id)}>
                  <div className="between small"><span className="strong ellipsis">{sender(m.from)}</span><span className="tiny muted" style={{ flex: 'none' }}>{m.date ? relativeTime(new Date(m.date).toISOString()) : ''}</span></div>
                  <span className="subj ellipsis">{m.subject}</span>
                  {m.snippet && <span className="tiny muted ellipsis">{m.snippet}</span>}
                </button>
              ))
            )}
          </div>
          <div className="mail-view">
            {!selected ? <Empty icon={<MailIcon />} title="메일을 고르면 여기에 보여요" /> : message.isLoading ? <Skeleton h={300} /> : message.data ? (
              <article className="stack">
                <button className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={() => setSelected(null)}><ArrowLeft /> 목록</button>
                <h2>{message.data.subject}</h2>
                <div className="between small muted" style={{ flexWrap: 'wrap' }}>
                  <span>{message.data.from}</span>
                  <span>{message.data.date && new Date(message.data.date).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</span>
                </div>
                <div><button className="btn btn-sm" onClick={() => setToTask(message.data!)}><CheckSquare /> 할 일로 만들기</button></div>
                {message.data.attachments.length > 0 && (
                  <div className="row-wrap">{message.data.attachments.map((a) => <span key={a.name} className="badge"><Paperclip size={12} /> {a.name} {a.size ? bytes(a.size) : ''}</span>)}</div>
                )}
                <div className="pre" style={{ lineHeight: 1.7, maxWidth: '75ch' }}>{message.data.body || '(본문 없음)'}</div>
              </article>
            ) : <Empty title="메일을 열지 못했어요" />}
          </div>
        </div>
      )}
      {toTask && <TaskDialog preset={{ title: toTask.subject.slice(0, 200), description: `${sender(toTask.from)} 메일에서 · ${toTask.body.slice(0, 600)}`, due_date: todayKST() }} onClose={() => setToTask(null)} />}
    </div>
  );
}
