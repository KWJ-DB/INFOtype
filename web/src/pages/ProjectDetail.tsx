import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Code2, Copy, FileText, Link2, MoreHorizontal, Pencil, Plus, Printer, Share2, Trash2 } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { dday, longDate, shortDate, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import type { FileItem, Memo, Project, ProjectLog, Task } from '../lib/types';
import { Dialog, Empty, Field, Menu, Segmented, Skeleton, useAction, useConfirm, useToast } from '../components/ui';
import { FileCard, FilePreview, Uploader } from '../components/files';
import { QuickAdd, TaskDialog, TaskRow } from '../components/tasks';
import { MemoThumb } from '../components/drawing';
import { MemoEditor } from './Memos';
import { ProjectDialog } from './Projects';

type Detail = { project: Project; logs: ProjectLog[]; files: FileItem[]; tasks: Task[]; memos: Memo[] };
type Tab = 'journal' | 'files' | 'tasks' | 'memos';

const LANGS = ['python', 'javascript', 'typescript', 'c', 'cpp', 'java', 'html', 'css', 'sql', 'bash', 'json', 'arduino', '기타'];

export default function ProjectDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const run = useAction();
  const confirm = useConfirm();
  const [tab, setTab] = useState<Tab>('journal');
  const [logOpen, setLogOpen] = useState<ProjectLog | 'note' | 'code' | null>(null);
  const [editing, setEditing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [file, setFile] = useState<FileItem | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [memo, setMemo] = useState<Memo | 'new' | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: ['project', id], queryFn: () => get<Detail>(`/api/projects/${id}`) });
  const { data: memoFull } = useQuery({ queryKey: ['memos'], queryFn: () => get<Memo[]>('/api/memos'), enabled: tab === 'memos' });

  const byDay = useMemo(() => {
    const map = new Map<string, ProjectLog[]>();
    for (const l of data?.logs ?? []) map.set(l.log_date, [...(map.get(l.log_date) ?? []), l]);
    return [...map.entries()];
  }, [data]);

  if (isLoading) return <div className="page"><Skeleton h={40} w={300} /><Skeleton h={300} /></div>;
  if (error || !data) return <div className="page"><Empty title="프로젝트를 찾을 수 없어요" action={<Link className="btn" to="/projects">목록으로</Link>} /></div>;
  const p = data.project;
  const refresh = () => Promise.all(['project', 'projects', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));

  return (
    <div className="page">
      <div className="no-print"><Link to="/projects" className="btn btn-sm btn-ghost"><ArrowLeft /> 프로젝트</Link></div>
      <header className="page-head">
        <div className="stack-sm" style={{ minWidth: 0 }}>
          <div className="row-wrap">
            <span className="badge">{p.category}</span>
            {p.status !== 'active' && <span className="badge badge-outline">{p.status === 'done' ? '완료' : '보류'}</span>}
            {p.due_date && <span className={`badge ${p.due_date < todayKST() && p.status !== 'done' ? 'badge-danger' : 'badge-outline'}`}>마감 {shortDate(p.due_date)} · {dday(p.due_date)}</span>}
          </div>
          <h1>{p.title}</h1>
          {p.description && <p className="pre">{p.description}</p>}
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setLogOpen('note')}><FileText /> 기록</button>
          <button className="btn" onClick={() => setLogOpen('code')}><Code2 /> 코드</button>
          <button className="btn" onClick={() => setSharing(true)}><Link2 /> {p.share_token ? '공유 중' : '링크 공유'}</button>
          <Menu trigger={(open) => <button className="btn" onClick={open} aria-label="더 보기"><MoreHorizontal /></button>}>
            {() => (
              <>
                <button onClick={() => setEditing(true)}><Pencil /> 편집</button>
                <button onClick={() => { setTab('journal'); setTimeout(() => window.print(), 50); }}><Printer /> 기록을 PDF로 저장</button>
                <button className="danger" onClick={async () => {
                  if (!(await confirm({ title: '프로젝트를 삭제할까요?', body: '기록도 함께 삭제돼요. 파일과 할 일은 남고 연결만 끊어져요.', confirm: '삭제', danger: true }))) return;
                  if (await run(() => del(`/api/projects/${p.id}`), '삭제했어요.')) {
                    await refresh();
                    navigate('/projects');
                  }
                }}><Trash2 /> 삭제</button>
              </>
            )}
          </Menu>
        </div>
      </header>

      <div className="panel panel-pad no-print">
        <div className="between small"><span className="strong">진행률</span><span className="num strong">{p.progress}%</span></div>
        <input
          type="range" min={0} max={100} step={5} defaultValue={p.progress} aria-label="진행률"
          style={{ width: '100%', accentColor: 'var(--ink)', marginTop: 8 }}
          onPointerUp={async (e) => { await run(() => patch(`/api/projects/${p.id}`, { progress: Number((e.target as HTMLInputElement).value) })); refresh(); }}
          onKeyUp={async (e) => { if (['ArrowLeft', 'ArrowRight'].includes(e.key)) { await run(() => patch(`/api/projects/${p.id}`, { progress: Number((e.target as HTMLInputElement).value) })); refresh(); } }}
        />
        <div className="between tiny muted"><span>시작 {longDate(p.start_date, false)}</span><span>기록 {data.logs.length} · 파일 {data.files.length} · 할 일 {data.tasks.filter((t) => !t.completed).length}</span></div>
      </div>

      <div className="no-print">
        <Segmented<Tab> label="프로젝트 보기" value={tab} onChange={setTab} options={[
          { value: 'journal', label: `기록 ${data.logs.length}` },
          { value: 'files', label: `파일 ${data.files.length}` },
          { value: 'tasks', label: `할 일 ${data.tasks.filter((t) => !t.completed).length}` },
          { value: 'memos', label: `메모 ${data.memos.length}` },
        ]} />
      </div>

      {tab === 'journal' && (
        <section className="panel panel-pad">
          {!byDay.length ? (
            <Empty icon={<FileText />} title="첫 기록을 남겨 보세요" action={<button className="btn btn-sm" onClick={() => setLogOpen('note')}>오늘 기록 쓰기</button>}>오늘 한 일, 막힌 점, 다음 할 일을 날짜별로 정리해요.</Empty>
          ) : (
            <div className="journal">
              {byDay.map(([date, logs]) => (
                <div className="journal-day" key={date}>
                  <div className="journal-date">
                    <b>{shortDate(date)}</b>
                    <span>{WEEKDAYS[weekdayOf(date)]}요일 · {dday(date)}</span>
                  </div>
                  <div className="journal-entries">
                    {logs.map((l) => (
                      <article key={l.id} className="entry">
                        <div className="entry-head">
                          {l.title && <strong style={{ color: 'var(--ink)' }}>{l.title}</strong>}
                          {l.progress != null && <span className="badge">진행률 {l.progress}%</span>}
                          <span className="grow" />
                          <button className="icon-btn sm no-print" onClick={() => setLogOpen(l)} aria-label="기록 편집"><Pencil /></button>
                        </div>
                        {l.kind === 'code' ? (
                          <pre className="code"><span className="code-lang">{l.language}</span><code>{l.note}</code></pre>
                        ) : (
                          <p className="pre">{l.note}</p>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'files' && (
        <section className="stack">
          <Uploader links={{ project_id: p.id }} label="사진, 보고서, STL, 코드 파일을 끌어다 놓거나" />
          {data.files.length > 0 && <div className="files">{data.files.map((f) => <FileCard key={f.id} file={f} onOpen={setFile} />)}</div>}
        </section>
      )}

      {tab === 'tasks' && (
        <section className="panel panel-flush">
          <QuickAdd extra={{ project_id: p.id, category: p.title.slice(0, 40) }} placeholder="이 프로젝트의 할 일" />
          {data.tasks.length ? data.tasks.map((t) => <TaskRow key={t.id} task={t} onOpen={setTask} showDate />) : <Empty title="연결된 할 일이 없어요" />}
        </section>
      )}

      {tab === 'memos' && (
        <section className="stack">
          <div><button className="btn btn-sm" onClick={() => setMemo('new')}><Plus /> 메모</button></div>
          {data.memos.length ? (
            <div className="memo-grid">
              {data.memos.map((m) => {
                const full = memoFull?.find((x) => x.id === m.id);
                return (
                  <button key={m.id} className={`memo memo-${m.color}`} onClick={() => full && setMemo(full)}>
                    {m.title && <h3>{m.title}</h3>}
                    {full?.drawing && <MemoThumb drawing={full.drawing} />}
                    {m.body && <p>{m.body}</p>}
                  </button>
                );
              })}
            </div>
          ) : <div className="panel"><Empty title="연결된 메모가 없어요" /></div>}
        </section>
      )}

      {logOpen && <LogDialog projectId={p.id} log={typeof logOpen === 'string' ? null : logOpen} kind={typeof logOpen === 'string' ? logOpen : logOpen.kind} progress={p.progress} onClose={() => setLogOpen(null)} />}
      {editing && <ProjectDialog project={p} onClose={() => setEditing(false)} />}
      {sharing && <ShareLinkDialog project={p} onClose={() => setSharing(false)} onChanged={refresh} />}
      {file && <FilePreview file={file} onClose={() => setFile(null)} />}
      {task && <TaskDialog task={task} onClose={() => setTask(null)} />}
      {memo && <MemoEditor memo={memo === 'new' ? null : memo} projectId={p.id} onClose={() => setMemo(null)} />}
    </div>
  );
}

function LogDialog({ projectId, log, kind, progress, onClose }: { projectId: string; log: ProjectLog | null; kind: 'note' | 'code'; progress: number; onClose: () => void }) {
  const qc = useQueryClient();
  const run = useAction();
  const confirm = useConfirm();
  const [f, setF] = useState({ log_date: log?.log_date ?? todayKST(), title: log?.title ?? '', note: log?.note ?? '', language: log?.language || (kind === 'code' ? 'python' : ''), progress: log?.progress ?? null as number | null });
  const refresh = () => Promise.all(['project', 'projects', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  async function save(e: FormEvent) {
    e.preventDefault();
    const body = { ...f, kind };
    if (await run(() => (log ? patch(`/api/projects/${projectId}/logs/${log.id}`, body) : post(`/api/projects/${projectId}/logs`, body)), '기록을 저장했어요.')) {
      await refresh();
      onClose();
    }
  }
  return (
    <Dialog
      title={kind === 'code' ? (log ? '코드 편집' : '코드 붙여넣기') : log ? '기록 편집' : '오늘의 기록'}
      size="wide"
      onClose={onClose}
      footer={
        <>
          {log && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => {
            if (!(await confirm({ title: '기록을 삭제할까요?', confirm: '삭제', danger: true }))) return;
            if (await run(() => del(`/api/projects/${projectId}/logs/${log.id}`), '삭제했어요.')) { await refresh(); onClose(); }
          }}><Trash2 /> 삭제</button>}
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" form="log-form">저장</button>
        </>
      }
    >
      <form id="log-form" className="stack" onSubmit={save}>
        <div className="grid-3">
          <Field label="날짜"><input className="input" type="date" value={f.log_date} onChange={(e) => setF({ ...f, log_date: e.target.value })} required /></Field>
          <Field label="제목 (선택)"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={160} placeholder={kind === 'code' ? 'motor.py' : ''} /></Field>
          {kind === 'code' ? (
            <Field label="언어">
              <select className="select" value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })}>
                {LANGS.map((l) => <option key={l}>{l}</option>)}
              </select>
            </Field>
          ) : (
            <Field label={`진행률 ${f.progress ?? progress}%`} hint="바꾸면 프로젝트 진행률도 바뀌어요">
              <input type="range" min={0} max={100} step={5} value={f.progress ?? progress} onChange={(e) => setF({ ...f, progress: Number(e.target.value) })} style={{ accentColor: 'var(--ink)' }} />
            </Field>
          )}
        </div>
        <Field label={kind === 'code' ? '코드' : '내용'}>
          <textarea
            className="textarea"
            value={f.note}
            onChange={(e) => setF({ ...f, note: e.target.value })}
            rows={kind === 'code' ? 16 : 8}
            required
            spellCheck={kind !== 'code'}
            style={kind === 'code' ? { fontFamily: 'var(--mono)', fontSize: 13, tabSize: 2 } : undefined}
            onKeyDown={(e) => {
              if (kind === 'code' && e.key === 'Tab') {
                e.preventDefault();
                const t = e.currentTarget;
                const { selectionStart: s, selectionEnd: en } = t;
                const v = `${f.note.slice(0, s)}  ${f.note.slice(en)}`;
                setF({ ...f, note: v });
                requestAnimationFrame(() => t.setSelectionRange(s + 2, s + 2));
              }
            }}
            placeholder={kind === 'code' ? '' : '오늘 한 일, 막힌 점, 다음에 할 일'}
          />
        </Field>
      </form>
    </Dialog>
  );
}

/** Share the project as a link anyone can open without signing in. */
function ShareLinkDialog({ project, onClose, onChanged }: { project: Project; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const run = useAction();
  const toast = useToast();
  const confirm = useConfirm();
  const token = project.share_token;
  const url = token ? `${window.location.origin}/p/${token}` : '';
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;

  async function turnOn(renew = false) {
    if (renew && !(await confirm({ title: '새 링크로 바꿀까요?', body: '지금 링크는 바로 열리지 않게 돼요.', confirm: '바꾸기' }))) return;
    if (await run(() => post(`/api/projects/${project.id}/share`, { renew }), renew ? '새 링크를 만들었어요.' : '공유를 켰어요.')) await onChanged();
  }
  async function turnOff() {
    if (!(await confirm({ title: '공유를 끌까요?', body: '링크를 가진 사람도 더 이상 볼 수 없어요.', confirm: '공유 끄기', danger: true }))) return;
    if (await run(() => del(`/api/projects/${project.id}/share`), '공유를 껐어요.')) await onChanged();
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast('링크를 복사했어요.');
    } catch {
      toast('복사하지 못했어요. 링크를 길게 눌러 복사해 주세요.', 'error');
    }
  }
  async function systemShare() {
    try {
      await navigator.share({ title: project.title, url });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') toast('공유하지 못했어요. 링크를 복사해 보내 주세요.', 'error');
    }
  }

  return (
    <Dialog title="링크로 공유" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>닫기</button>}>
      <div className="stack">
        {!token ? (
          <>
            <p>링크를 만들면 받은 사람이 로그인 없이 이 프로젝트의 <b>기록과 파일</b>을 볼 수 있어요. 파일은 내려받을 수도 있어요.</p>
            <div><button type="button" className="btn btn-primary" onClick={() => turnOn()}><Link2 /> 공유 링크 만들기</button></div>
          </>
        ) : (
          <>
            <Field label="공유 링크" hint="링크를 아는 사람은 누구나 볼 수 있어요.">
              <input className="input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
            </Field>
            <div className="row-wrap">
              <button type="button" className="btn btn-primary" onClick={copy}><Copy /> 복사</button>
              {canShare && <button type="button" className="btn" onClick={systemShare}><Share2 /> 공유</button>}
              <a className="btn btn-ghost" href={url} target="_blank" rel="noopener noreferrer">미리보기</a>
            </div>
            <p className="small muted">공개되는 것: 이름, 설명, 진행률, 기록, 이 프로젝트에 올린 파일. 할 일과 메모는 공개되지 않아요. 파일은 내 구글 드라이브에서 가져오니, 드라이브 연결을 끊으면 열리지 않아요.</p>
            <div className="row-wrap">
              <button type="button" className="btn btn-sm" onClick={() => turnOn(true)}>새 링크로 바꾸기</button>
              <button type="button" className="btn btn-sm btn-danger" onClick={turnOff}>공유 끄기</button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
