import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Code2, Copy, FileText, Link2, MoreHorizontal, Pencil, Plus, Printer, Share2, Trash2 } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { dday, shortDate, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import type { FileItem, Memo, PageBlock, Project, ProjectLog, Task } from '../lib/types';
import { Dialog, Empty, Field, Menu, Segmented, Skeleton, useAction, useConfirm, useToast } from '../components/ui';
import { FileCard, FilePreview, Uploader } from '../components/files';
import { QuickAdd, TaskDialog, TaskRow } from '../components/tasks';
import { MemoThumb } from '../components/drawing';
import { BlockEditor, newBlock } from '../components/blocks';
import { MemoEditor } from './Memos';
import { ProjectDialog } from './Projects';

type Detail = { project: Project; logs: ProjectLog[]; files: FileItem[]; tasks: Task[]; memos: Memo[] };

const LANGS = ['python', 'javascript', 'typescript', 'c', 'cpp', 'java', 'html', 'css', 'sql', 'bash', 'json', 'arduino', '기타'];
const ICONS = ['📁', '🚗', '🤖', '💻', '📚', '🧪', '🎨', '🎵', '🏃', '🌱', '✈️', '🛠️', '📝', '🔬', '🎮', '💡', '📷', '🧩', '🚀', '⭐'];

/** A project is a page: icon, title, properties, a free-form body, and sections for its journal, files, tasks and memos. */
export default function ProjectDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const run = useAction();
  const confirm = useConfirm();
  const { settings } = useSession();
  const [logOpen, setLogOpen] = useState<ProjectLog | 'note' | 'code' | null>(null);
  const [editing, setEditing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [file, setFile] = useState<FileItem | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [memo, setMemo] = useState<Memo | 'new' | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: ['project', id], queryFn: () => get<Detail>(`/api/projects/${id}`) });
  const { data: memoFull } = useQuery({ queryKey: ['memos'], queryFn: () => get<Memo[]>('/api/memos'), enabled: (data?.memos.length ?? 0) > 0 });

  const byDay = useMemo(() => {
    const map = new Map<string, ProjectLog[]>();
    for (const l of data?.logs ?? []) map.set(l.log_date, [...(map.get(l.log_date) ?? []), l]);
    return [...map.entries()];
  }, [data]);

  if (isLoading) return <div className="page doc"><Skeleton h={40} w={300} /><Skeleton h={300} /></div>;
  if (error || !data) return <div className="page doc"><Empty title="프로젝트를 찾을 수 없어요" action={<Link className="btn" to="/projects">목록으로</Link>} /></div>;
  const p = data.project;
  const refresh = () => Promise.all(['project', 'projects', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const update = async (body: Record<string, unknown>) => {
    if (await run(() => patch(`/api/projects/${p.id}`, body))) await refresh();
  };
  const categories = [...new Set([...settings.projectCategories, p.category])];
  const openTasks = data.tasks.filter((t) => !t.completed).length;

  return (
    <div className="page doc">
      <nav className="crumbs no-print" aria-label="위치">
        <Link to="/projects">프로젝트</Link>
        <ChevronRight size={14} />
        <span className="ellipsis">{p.icon} {p.title}</span>
      </nav>

      <header className="doc-head">
        <IconPicker icon={p.icon ?? ''} onPick={(icon) => update({ icon })} />
        <PageTitle key={p.id} title={p.title} onSave={(title) => update({ title })} />
        <div className="doc-actions no-print">
          <button className="btn btn-sm" onClick={() => setSharing(true)}><Link2 /> {p.shared || p.share_token ? '공유 중' : '링크 공유'}</button>
          <Menu trigger={(open) => <button className="icon-btn" onClick={open} aria-label="더 보기"><MoreHorizontal /></button>}>
            {() => (
              <>
                <button onClick={() => setEditing(true)}><Pencil /> 편집</button>
                <button onClick={() => setTimeout(() => window.print(), 50)}><Printer /> PDF로 저장</button>
                <button className="danger" onClick={async () => {
                  if (!(await confirm({ title: '프로젝트를 삭제할까요?', body: '본문과 기록도 함께 삭제돼요. 파일과 할 일은 남고 연결만 끊어져요.', confirm: '삭제', danger: true }))) return;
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

      <div className="props">
        <Prop label="상태">
          <Segmented<Project['status']> label="상태" value={p.status} onChange={(status) => update({ status })} options={[{ value: 'active', label: '진행 중' }, { value: 'paused', label: '보류' }, { value: 'done', label: '완료' }]} />
        </Prop>
        <Prop label="분류">
          <select className="select select-sm" value={p.category} onChange={(e) => update({ category: e.target.value })} aria-label="분류">
            {categories.map((c) => <option key={c}>{c}</option>)}
          </select>
        </Prop>
        <Prop label="기간">
          <div className="row-wrap">
            <input className="input input-sm" type="date" value={p.start_date} onChange={(e) => e.target.value && update({ start_date: e.target.value })} aria-label="시작일" />
            <span className="muted">→</span>
            <input className="input input-sm" type="date" value={p.due_date ?? ''} onChange={(e) => update({ due_date: e.target.value })} aria-label="마감일" />
            {p.due_date && <span className={`small ${p.due_date < todayKST() && p.status !== 'done' ? 'danger-text' : 'muted'}`}>{dday(p.due_date)}</span>}
          </div>
        </Prop>
        <Prop label="진행률"><ProgressProp key={`${p.id}-${p.progress}`} value={p.progress} onCommit={(progress) => update({ progress })} /></Prop>
        <Prop label="설명"><TextProp key={`${p.id}-${p.description}`} value={p.description} onSave={(description) => update({ description })} /></Prop>
      </div>

      <PageBody key={p.id} project={p} />

      <div className="toggles">
        <Toggle title="기록" count={data.logs.length} defaultOpen action={
          <span className="row no-print">
            <button className="btn btn-sm" onClick={() => setLogOpen('note')}><FileText /> 기록</button>
            <button className="btn btn-sm" onClick={() => setLogOpen('code')}><Code2 /> 코드</button>
          </span>
        }>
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
        </Toggle>

        <Toggle title="파일" count={data.files.length} defaultOpen={data.files.length > 0}>
          <div className="stack no-print">
            <Uploader links={{ project_id: p.id }} label="사진, 보고서, STL, 코드 파일을 끌어다 놓거나" />
          </div>
          {data.files.length > 0 && <div className="files" style={{ marginTop: 12 }}>{data.files.map((f) => <FileCard key={f.id} file={f} onOpen={setFile} />)}</div>}
        </Toggle>

        <Toggle title="할 일" count={openTasks} defaultOpen={openTasks > 0}>
          <div className="panel panel-flush">
            <QuickAdd extra={{ project_id: p.id, category: p.title.slice(0, 40) }} placeholder="이 프로젝트의 할 일" />
            {data.tasks.length ? data.tasks.map((t) => <TaskRow key={t.id} task={t} onOpen={setTask} showDate />) : <Empty title="연결된 할 일이 없어요" />}
          </div>
        </Toggle>

        <Toggle title="메모" count={data.memos.length} defaultOpen={data.memos.length > 0} action={<button className="btn btn-sm no-print" onClick={() => setMemo('new')}><Plus /> 메모</button>}>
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
          ) : <Empty title="연결된 메모가 없어요" />}
        </Toggle>
      </div>

      {logOpen && <LogDialog projectId={p.id} log={typeof logOpen === 'string' ? null : logOpen} kind={typeof logOpen === 'string' ? logOpen : logOpen.kind} progress={p.progress} onClose={() => setLogOpen(null)} />}
      {editing && <ProjectDialog project={p} onClose={() => setEditing(false)} />}
      {sharing && <ShareLinkDialog project={p} onClose={() => setSharing(false)} onChanged={refresh} />}
      {file && <FilePreview file={file} onClose={() => setFile(null)} />}
      {task && <TaskDialog task={task} onClose={() => setTask(null)} />}
      {memo && <MemoEditor memo={memo === 'new' ? null : memo} projectId={p.id} onClose={() => setMemo(null)} />}
    </div>
  );
}

/** A collapsible section, like a Notion toggle. */
function Toggle({ title, count, defaultOpen = false, action, children }: { title: string; count: number; defaultOpen?: boolean; action?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="toggle">
      <div className="toggle-head">
        <button type="button" className="toggle-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight className={open ? 'is-open' : ''} />
          <b>{title}</b>
          <span className="toggle-count num">{count}</span>
        </button>
        {action}
      </div>
      {open && <div className="toggle-body">{children}</div>}
    </section>
  );
}

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="prop">
      <span className="prop-k">{label}</span>
      <div className="prop-v">{children}</div>
    </div>
  );
}

function ProgressProp({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [v, setV] = useState(value);
  return (
    <div className="row">
      <input type="range" min={0} max={100} step={5} value={v} aria-label="진행률" style={{ accentColor: 'var(--ink)', width: 180 }}
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={() => v !== value && onCommit(v)}
        onKeyUp={(e) => ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && v !== value && onCommit(v)} />
      <span className="num strong">{v}%</span>
    </div>
  );
}

function TextProp({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return <input className="input input-sm" value={v} maxLength={5000} placeholder="한 줄 설명" aria-label="설명" onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />;
}

function PageTitle({ title, onSave }: { title: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(title);
  return (
    <input
      className="doc-title"
      value={v}
      maxLength={220}
      aria-label="프로젝트 이름"
      placeholder="이름 없는 프로젝트"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => (v.trim() ? v !== title && onSave(v.trim()) : setV(title))}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

function IconPicker({ icon, onPick }: { icon: string; onPick: (icon: string) => void }) {
  return (
    <Menu align="left" trigger={(open) => <button type="button" className={`doc-icon ${icon ? '' : 'is-empty'}`} onClick={open} aria-label="아이콘 바꾸기">{icon || '📄'}</button>}>
      {() => (
        <div className="icon-grid">
          {ICONS.map((i) => <button key={i} type="button" onClick={() => onPick(i)}>{i}</button>)}
          {icon && <button type="button" className="icon-clear" onClick={() => onPick('')}>아이콘 지우기</button>}
        </div>
      )}
    </Menu>
  );
}

/** The free-form body. Saves a moment after typing stops; leaving the page saves too. */
function PageBody({ project }: { project: Project }) {
  const [blocks, setBlocks] = useState<PageBlock[]>(() => (project.content?.length ? project.content : [newBlock()]));
  const [status, setStatus] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const latest = useRef(blocks);
  const timer = useRef<number | undefined>(undefined);
  const dirty = useRef(false);

  async function flush() {
    window.clearTimeout(timer.current);
    const sent = latest.current;
    setStatus('saving');
    try {
      await patch(`/api/projects/${project.id}`, { content: sent });
      dirty.current = latest.current !== sent;
      setStatus(dirty.current ? 'dirty' : 'saved');
    } catch {
      setStatus('error');
    }
  }
  const flushRef = useRef(flush);
  flushRef.current = flush;

  function change(next: PageBlock[]) {
    latest.current = next;
    dirty.current = true;
    setBlocks(next);
    setStatus('dirty');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => flushRef.current(), 1200);
  }

  // Leaving the page (or a tab close) must not lose the last words.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.clearTimeout(timer.current);
      if (dirty.current) void flushRef.current();
    };
  }, []);

  return (
    <section className="page-body" aria-label="본문">
      <BlockEditor blocks={blocks} onChange={change} />
      <div className="save-state tiny no-print" role="status" aria-live="polite">
        {status === 'saving' ? '저장 중…' : status === 'dirty' ? '편집 중…' : status === 'error' ? <>저장하지 못했어요. <button type="button" className="link-btn" onClick={() => flush()}>다시 저장</button></> : '저장됨'}
      </div>
    </section>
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
            <p>링크를 만들면 받은 사람이 로그인 없이 이 프로젝트의 <b>본문, 기록, 파일</b>을 볼 수 있어요. 파일은 내려받을 수도 있어요.</p>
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
            <p className="small muted">공개되는 것: 이름, 아이콘, 설명, 진행률, 본문, 기록, 이 프로젝트에 올린 파일. 할 일과 메모는 공개되지 않아요. 파일은 내 구글 드라이브에서 가져오니, 드라이브 연결을 끊으면 열리지 않아요.</p>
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
