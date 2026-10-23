import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckSquare, Mail as MailIcon, Paperclip, RefreshCw, Send, X } from 'lucide-react';
import { get, post } from '../lib/api';
import { useSession } from '../lib/session';
import { bytes, relativeTime, todayKST } from '../lib/format';
import type { MailMessage, MailSummary } from '../lib/types';
import { Empty, Field, Segmented, Skeleton } from '../components/ui';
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
  const [compose, setCompose] = useState(false);
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sendSuccess, setSendSuccess] = useState('');
  const list = useQuery({ queryKey: ['mail', provider], queryFn: () => get<{ messages: MailSummary[] }>(BASE[provider]), enabled: connected[provider], staleTime: 60_000 });
  const message = useQuery({ queryKey: ['mail', provider, selected], queryFn: () => get<MailMessage>(`${BASE[provider]}/${selected}`), enabled: Boolean(selected) });

  async function sendMail(e: FormEvent) {
    e.preventDefault(); setSending(true); setSendError(''); setSendSuccess('');
    try {
      const attachments = await Promise.all(files.map(async (file) => {
        if (file.size > 2 * 1024 * 1024) throw new Error('파일 하나당 2MB 이하로 첨부해 주세요.');
        const raw = new Uint8Array(await file.arrayBuffer()); let binary = '';
        for (let i = 0; i < raw.length; i += 0x8000) binary += String.fromCharCode(...raw.subarray(i, i + 0x8000));
        return { name: file.name, mime: file.type || 'application/octet-stream', data: btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') };
      }));
      await post('/api/integrations/gmail/send', { to, subject, body, attachments });
      setSendSuccess('메일을 보냈어요.'); setCompose(false); setTo(''); setSubject(''); setBody(''); setFiles([]); await list.refetch();
    } catch (err) { setSendError((err as Error).message || '메일을 보내지 못했어요.'); }
    finally { setSending(false); }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>메일</h1>
          <p>Gmail과 iCloud 메일을 모아 보고, 첨부파일을 받고 Gmail에서 새 메일을 보낼 수 있어요.</p>
        </div>
        <div className="row">
          <Segmented<Provider> label="메일 계정" value={provider} onChange={(p) => { setProvider(p); setSelected(null); }} options={[{ value: 'gmail', label: 'Gmail' }, { value: 'icloud', label: 'iCloud' }]} />
          {connected[provider] && <button className="icon-btn" onClick={() => list.refetch()} aria-label="새로고침"><RefreshCw /></button>}
          {connected.gmail && <button className="btn btn-primary btn-sm" onClick={() => { setProvider('gmail'); setSelected(null); setCompose(true); }}><Send size={15}/> 새 메일</button>}
        </div>
      </div>
      <div className="notice mail-setup-note" role="note">
        <MailIcon />
        <div>
          <strong>{provider === 'gmail' ? 'Gmail 보내기 준비' : 'iCloud 메일 보내기 안내'}</strong>
          <p>{provider === 'gmail'
            ? 'Google Cloud에서 Gmail API와 OAuth를 설정하고, Gmail 연결을 다시 승인하면 이 화면에서 메일을 보낼 수 있어요. 기존 연결이 읽기 권한만 승인했다면 설정 → 계정 연결에서 Gmail을 끊고 다시 연결하세요.'
            : '현재 INFOtype의 iCloud 메일은 받은 메일 읽기만 지원해요. 발신을 추가하려면 서버에 smtp.mail.me.com:587(STARTTLS) 전송 기능과 작성 화면 연결이 필요해요. Apple 앱 전용 암호는 IMAP과 SMTP에 공통으로 사용합니다.'}</p>
        </div>
      </div>
      {sendSuccess && <div className="notice notice-ok" role="status">{sendSuccess}</div>}
      {compose && <form className="panel panel-pad stack" onSubmit={sendMail}>
        <div className="between"><h2>새 메일 · Gmail</h2><button type="button" className="icon-btn" onClick={() => setCompose(false)} aria-label="작성 닫기"><X /></button></div>
        <Field label="받는 사람" hint="여러 명은 쉼표로 구분해 주세요."><input className="input" type="text" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com" required /></Field>
        <Field label="제목"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={500} /></Field>
        <Field label="내용"><textarea className="input" value={body} onChange={(e) => setBody(e.target.value)} rows={7} style={{ resize: 'vertical' }} /></Field>
        <Field label="첨부파일" hint="최대 5개, 전체 2MB 이하"><input className="input" type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0, 5))} /></Field>
        {files.length > 0 && <div className="row-wrap">{files.map((f) => <span className="badge" key={`${f.name}-${f.size}`}>{f.name} · {bytes(f.size)}</span>)}</div>}
        {sendError && <p className="danger-text small" role="alert">{sendError}</p>}
        <div className="row"><button className="btn btn-primary" disabled={sending}>{sending ? '보내는 중…' : <><Send size={15}/> 보내기</>}</button><button type="button" className="btn" onClick={() => setCompose(false)}>취소</button></div>
      </form>}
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
                  <div className="row-wrap">{message.data.attachments.map((a) => <span key={a.name} className="badge"><Paperclip size={12} /> {provider === 'gmail' && a.attachmentId ? <a href={`${BASE.gmail}/${message.data!.id}/attachments/${a.attachmentId}`}>{a.name}</a> : a.name} {a.size ? bytes(a.size) : ''}</span>)}</div>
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
