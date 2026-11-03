import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderKanban, Link2, Pin, Plus } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { dday, shortDate, todayKST } from '../lib/format';
import type { Project } from '../lib/types';
import { Dialog, Empty, Field, LoadError, Segmented, Skeleton, useAction } from '../components/ui';
import { DateInput } from '../components/DateTimeInput';
import { PageIcon } from '../components/PageIcon';

const STATUS: Record<Project['status'], string> = { active: '진행 중', paused: '보류', done: '완료' };


export default function Projects() {
  const { settings } = useSession();
  const [cat, setCat] = useState('전체');
  const [creating, setCreating] = useState(false);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['projects'], queryFn: () => get<Project[]>('/api/projects') });
  const list = useMemo(() => (data ?? []).filter((p) => cat === '전체' || p.category === cat), [data, cat]);
  const categories = ['전체', ...settings.projectCategories];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>프로젝트</h1>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus /> 새 프로젝트</button>
      </div>
      {categories.length > 2 && <Segmented label="분류" value={cat} onChange={setCat} options={categories.map((c) => ({ value: c, label: c }))} />}
      {isLoading ? (
        <Skeleton h={180} />
      ) : error && !data ? (
        <div className="panel"><LoadError title="프로젝트를 불러오지 못했어요" error={error} onRetry={() => void refetch()} /></div>
      ) : !list.length ? (
        <div className="panel">
          <Empty icon={<FolderKanban />} title="프로젝트가 없어요" action={<button className="btn btn-sm" onClick={() => setCreating(true)}>프로젝트 만들기</button>}>
            예: 라즈베리파이 자율주행차, 동아리 발표 준비, 가족 여행 계획
          </Empty>
        </div>
      ) : (
        <ProjectList list={list} />
      )}
      {creating && <ProjectDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

/** One fixed list: unfinished first (nearest deadline on top), finished below. Each row shows its status, changeable in place. */
function ProjectList({ list }: { list: Project[] }) {
  const qc = useQueryClient();
  const run = useAction();
  const today = todayKST();
  const rows = useMemo(() => {
    const due = (p: Project) => p.due_date ?? '9999';
    return [...list].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || Number(b.pinned) - Number(a.pinned) || due(a).localeCompare(due(b)) || a.title.localeCompare(b.title));
  }, [list]);
  async function setStatus(p: Project, status: Project['status']) {
    qc.setQueryData<Project[]>(['projects'], (old) => old?.map((x) => (x.id === p.id ? { ...x, status } : x)));
    if (!(await run(() => patch(`/api/projects/${p.id}`, { status })))) qc.setQueryData<Project[]>(['projects'], (old) => old?.map((x) => (x.id === p.id ? { ...x, status: p.status } : x)));
    void refreshProjects(qc);
  }
  const open = rows.filter((p) => p.status !== 'done').length;
  return (
    <div className="panel panel-flush proj-list">
      <div className="proj-sum"><b>진행 중 {rows.filter((p) => p.status === 'active').length}</b><span>보류 {rows.filter((p) => p.status === 'paused').length}</span><span>완료 {rows.length - open}</span></div>
      {rows.map((p) => {
        const done = p.status === 'done';
        const late = p.due_date && p.due_date < today && !done;
        return (
          <div key={p.id} className={`proj-row${done ? ' is-done' : ''}`}>
            <select className={`proj-status s-${p.status}`} value={p.status} aria-label={`${p.title} 상태`} onChange={(e) => void setStatus(p, e.target.value as Project['status'])}>
              {(Object.keys(STATUS) as Project['status'][]).map((k) => <option key={k} value={k}>{STATUS[k]}</option>)}
            </select>
            <Link to={`/projects/${p.id}`} className="proj-main">
              <span className="proj-title"><PageIcon icon={p.icon} size={22} />{p.title}{p.pinned && <Pin size={12} />}{p.shared && <Link2 size={12} aria-label="링크로 공유 중" />}</span>
              <span className="proj-meta">
                {p.category && <span>{p.category}</span>}
                {p.due_date && <span className={late ? 'danger-text' : ''}>마감 {shortDate(p.due_date)} · {dday(p.due_date)}</span>}
                {!done && p.progress > 0 && <span>{p.progress}%</span>}
              </span>
            </Link>
          </div>
        );
      })}
    </div>
  );
}

const refreshProjects = (qc: ReturnType<typeof useQueryClient>) => Promise.all(['projects', 'project', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));

export function ProjectDialog({ project, onClose }: { project?: Project; onClose: () => void }) {
  const { settings } = useSession();
  const qc = useQueryClient();
  const run = useAction();
  const navigate = useNavigate();
  const [f, setF] = useState({
    title: project?.title ?? '',
    description: project?.description ?? '',
    category: project?.category ?? settings.projectCategories[0] ?? '학교',
    start_date: project?.start_date ?? todayKST(),
    due_date: project?.due_date ?? '',
    status: project?.status ?? 'active',
    pinned: project?.pinned ?? false,
  });
  async function save(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => (project ? patch<Project>(`/api/projects/${project.id}`, f) : post<Project>('/api/projects', f)), project ? '저장했어요.' : '프로젝트를 만들었어요.');
    if (r) {
      await Promise.all(['projects', 'project', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onClose();
      if (!project) navigate(`/projects/${r.id}`);
    }
  }
  return (
    <Dialog title={project ? '프로젝트 편집' : '새 프로젝트'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="project-form">{project ? '저장' : '만들기'}</button></>}>
      <form id="project-form" className="stack" onSubmit={save}>
        <Field label="이름"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={220} /></Field>
        <Field label="설명"><textarea className="textarea" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="grid-2">
          <Field label="분류">
            <select className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              {[...new Set([...settings.projectCategories, f.category])].map((c) => <option key={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="상태">
            <select className="select" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as Project['status'] })}>
              {Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          <Field label="시작일"><DateInput className="input" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
          <Field label="마감일"><DateInput className="input" value={f.due_date ?? ''} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={f.pinned} onChange={(e) => setF({ ...f, pinned: e.target.checked })} /> 목록 맨 위에 고정</label>
      </form>
    </Dialog>
  );
}

