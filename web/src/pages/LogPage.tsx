import { useEffect, useMemo, useRef, useState } from 'react';
import { isTouch } from '../lib/device';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, MoreHorizontal, Trash2 } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { dday, shortDate, todayKST, WEEKDAYS, weekdayOf } from '../lib/format';
import type { FileItem, Memo, PageBlock, Project, ProjectLog, Task } from '../lib/types';
import { Empty, Menu, Skeleton, useAction, useConfirm, useToast } from '../components/ui';
import { FilePreview } from '../components/files';
import { BlockEditor } from '../components/blocks';
import { SummaryCard, RecentLogs, ProjectTasks } from '../components/embeds';
import { logBlocks, logTitle, readDraft, same, writeDraft } from '../lib/pageDraft';
import { FilePickerDialog } from './ProjectDetail';
import { DateInput } from '../components/DateTimeInput';
import { PageIcon } from '../components/PageIcon';

type Detail = { project: Project; logs: ProjectLog[]; files: FileItem[]; tasks: Task[]; memos: Memo[] };
type Doc = { title: string; log_date: string; blocks: PageBlock[] };

/** A log entry is a page of its own, written like a Notion page: a title, a date, and a block body. */
export default function LogPage() {
  const { id = '', logId = '' } = useParams();
  const { data, isLoading, error } = useQuery({ queryKey: ['project', id], queryFn: () => get<Detail>(`/api/projects/${id}`) });
  if (isLoading) return <div className="page doc"><Skeleton h={40} w={300} /><Skeleton h={300} /></div>;
  if (error || !data) return <div className="page doc"><Empty title="프로젝트를 찾을 수 없어요" action={<Link className="btn" to="/projects">목록으로</Link>} /></div>;
  const log = logId === 'new' ? null : data.logs.find((l) => l.id === logId);
  if (logId !== 'new' && !log) return <div className="page doc"><Empty title="기록을 찾을 수 없어요" action={<Link className="btn" to={`/projects/${id}`}>프로젝트로</Link>} /></div>;
  return <LogEditor key={logId} detail={data} log={log ?? null} />;
}

function LogEditor({ detail, log }: { detail: Detail; log: ProjectLog | null }) {
  const p = detail.project;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const run = useAction();
  const confirm = useConfirm();
  const draftId = `log.${p.id}.${log?.id ?? 'new'}`;
  const [init] = useState(() => {
    const server: Doc = { title: log?.title ?? '', log_date: log?.log_date ?? todayKST(), blocks: logBlocks(log) };
    const draft = readDraft<Doc>(draftId);
    const useDraft = Boolean(draft?.blocks) && !equal(draft!, server);
    return { server, doc: useDraft ? draft! : server, restored: useDraft };
  });
  const [doc, setDoc] = useState<Doc>(init.doc);
  const [saved, setSaved] = useState<Doc>(init.server);
  const [restored, setRestored] = useState(init.restored);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [picker, setPicker] = useState<((file: FileItem) => void) | null>(null);
  const [preview, setPreview] = useState<FileItem | null>(null);
  const dirty = useMemo(() => !equal(doc, saved) || (!log && doc.blocks.some((b) => b.text.trim())), [doc, saved, log]);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const docRef = useRef(doc);
  docRef.current = doc;

  const { data: files } = useQuery({ queryKey: ['files', 'all'], queryFn: () => get<FileItem[]>('/api/files'), enabled: doc.blocks.some((b) => b.type === 'file') });
  const { data: all } = useQuery({ queryKey: ['projects'], queryFn: () => get<Project[]>('/api/projects') });
  const pages = useMemo(() => (all ?? []).map((x) => ({ id: x.id, title: x.title, icon: x.icon ?? '' })), [all]);
  const fileOf = (fid: string) => (files ? files.find((f) => f.id === fid) ?? null : undefined);

  // Older and newer entries of the same project, for moving through the journal like pages.
  const ordered = useMemo(() => [...detail.logs].sort((a, b) => a.log_date.localeCompare(b.log_date) || a.created_at.localeCompare(b.created_at)), [detail.logs]);
  const at = log ? ordered.findIndex((l) => l.id === log.id) : -1;
  const prev = at > 0 ? ordered[at - 1] : null;
  const next = at >= 0 && at < ordered.length - 1 ? ordered[at + 1] : null;

  useEffect(() => {
    const t = window.setTimeout(() => writeDraft(draftId, dirty ? doc : null), 300);
    return () => window.clearTimeout(t);
  }, [doc, dirty, draftId]);
  useEffect(() => () => { if (dirtyRef.current) writeDraft(draftId, docRef.current); }, [draftId]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirtyRef.current) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const refresh = () => Promise.all(['project', 'projects', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));

  async function save() {
    if (saving) return;
    const sent = doc;
    const content = sent.blocks;
    if (!sent.title.trim() && !content.some((b) => b.text.trim() || b.type === 'divider' || b.type === 'file' || b.type === 'video' || b.type === 'bookmark')) {
      setErr('제목이나 내용을 적어 주세요.');
      return;
    }
    setSaving(true);
    setErr('');
    try {
      const body = { title: sent.title.trim(), log_date: sent.log_date, content, note: '', kind: 'note' };
      const row = log ? await patch<ProjectLog>(`/api/projects/${p.id}/logs/${log.id}`, body) : await post<ProjectLog>(`/api/projects/${p.id}/logs`, body);
      setSaved(sent);
      setRestored(false);
      writeDraft(draftId, null);
      qc.setQueryData<Detail>(['project', p.id], (old) => (old ? { ...old, logs: log ? old.logs.map((l) => (l.id === row.id ? row : l)) : [row, ...old.logs] } : old));
      void refresh();
      toast('기록을 저장했어요.');
      if (!log) navigate(`/projects/${p.id}/logs/${row.id}`, { replace: true });
    } catch (e) {
      setErr((e as Error).message || '저장하지 못했어요.');
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!log) {
      writeDraft(draftId, null);
      navigate(`/projects/${p.id}`);
      return;
    }
    if (!(await confirm({ title: '기록을 삭제할까요?', body: '이 기록의 본문도 함께 지워져요.', confirm: '삭제', danger: true }))) return;
    if (await run(() => del(`/api/projects/${p.id}/logs/${log.id}`), '삭제했어요.')) {
      writeDraft(draftId, null);
      dirtyRef.current = false;
      await refresh();
      navigate(`/projects/${p.id}`);
    }
  }

  return (
    <div
      className="page doc log-page"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void save();
        }
      }}
    >
      <nav className="crumbs no-print" aria-label="위치">
        <Link to="/projects">프로젝트</Link>
        <ChevronRight size={14} />
        <Link to={`/projects/${p.id}`} className="ellipsis"><PageIcon icon={p.icon} size={16} /> {p.title}</Link>
        <ChevronRight size={14} />
        <span>기록</span>
      </nav>

      <header className="doc-head">
        <input
          className="doc-title"
          value={doc.title}
          maxLength={160}
          aria-label="기록 제목"
          placeholder="제목 없는 기록"
          autoFocus={!log && !isTouch}
          onChange={(e) => setDoc({ ...doc, title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              (document.querySelector('.log-page .blk-input') as HTMLElement | null)?.focus();
            }
          }}
        />
        <div className="doc-actions no-print">
          <Menu trigger={(open) => <button className="icon-btn" onClick={open} aria-label="더 보기"><MoreHorizontal /></button>}>
            {() => <button className="danger" onClick={remove}><Trash2 /> {log ? '기록 삭제' : '쓰던 기록 버리기'}</button>}
          </Menu>
        </div>
      </header>

      <div className="props">
        <div className="prop">
          <span className="prop-k">날짜</span>
          <div className="prop-v row-wrap">
            <DateInput className="input input-sm" value={doc.log_date} aria-label="날짜" onChange={(e) => e.target.value && setDoc({ ...doc, log_date: e.target.value })} />
            <span className="small muted">{WEEKDAYS[weekdayOf(doc.log_date)]}요일 · {dday(doc.log_date)}</span>
          </div>
        </div>
        <div className="prop">
          <span className="prop-k">프로젝트</span>
          <div className="prop-v"><Link className="page-chip" to={`/projects/${p.id}`}><PageIcon icon={p.icon} size={16} /> {p.title}</Link></div>
        </div>
      </div>

      <section className="page-body" aria-label="기록 본문">
        {restored && (
          <div className="notice notice-warn no-print">
            <span>저장하지 않은 내용을 이 기기에서 불러왔어요.</span>
            <button type="button" className="link-btn" onClick={() => { writeDraft(draftId, null); setDoc(saved); setRestored(false); }}>버리기</button>
          </div>
        )}
        <BlockEditor
          blocks={doc.blocks}
          onChange={(blocks) => setDoc((d) => ({ ...d, blocks }))}
          fileOf={fileOf}
          onOpenFile={setPreview}
          onPickFile={(done) => setPicker(() => done)}
          pages={pages}
          embed={(b) => (b.type === 'summary' ? <SummaryCard status={p.status} progress={p.progress} due={p.due_date} logs={detail.logs.length} /> : b.type === 'recent' ? <RecentLogs logs={detail.logs} /> : <ProjectTasks tasks={detail.tasks} />)}
        />
        <div className="save-bar no-print" role="status" aria-live="polite">
          <span className={`tiny ${err ? 'danger-text' : 'muted'}`}>
            {err || (saving ? '패스키로 확인하는 중…' : dirty ? '저장하지 않은 변경이 있어요 · 저장할 때마다 패스키로 확인해요' : '저장됨')}
          </span>
          {(dirty || saving) && <button type="button" className="btn btn-sm btn-primary" disabled={saving} onClick={save}>저장</button>}
        </div>
      </section>

      {(prev || next) && (
        <nav className="log-nav no-print" aria-label="다른 기록">
          {prev ? (
            <Link to={`/projects/${p.id}/logs/${prev.id}`} className="log-nav-item">
              <ChevronLeft />
              <span><small>이전 기록 · {shortDate(prev.log_date)}</small><b className="ellipsis">{logTitle(prev)}</b></span>
            </Link>
          ) : <span />}
          {next && (
            <Link to={`/projects/${p.id}/logs/${next.id}`} className="log-nav-item is-next">
              <span><small>다음 기록 · {shortDate(next.log_date)}</small><b className="ellipsis">{logTitle(next)}</b></span>
              <ChevronRight />
            </Link>
          )}
        </nav>
      )}

      {picker && <FilePickerDialog projectId={p.id} onClose={() => setPicker(null)} onPick={(file) => { picker(file); setPicker(null); }} />}
      {preview && <FilePreview file={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

const equal = (a: Doc, b: Doc) => a.title === b.title && a.log_date === b.log_date && same(a.blocks, b.blocks);
