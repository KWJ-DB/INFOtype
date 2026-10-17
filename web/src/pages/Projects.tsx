import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderKanban, Pin, Plus } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { dday, shortDate, todayKST } from '../lib/format';
import type { Project } from '../lib/types';
import { Dialog, Empty, Field, Progress, Segmented, Skeleton, useAction } from '../components/ui';

const STATUS: Record<Project['status'], string> = { active: '진행 중', paused: '보류', done: '완료' };

export default function Projects() {
  const { settings } = useSession();
  const [cat, setCat] = useState('전체');
  const [status, setStatus] = useState<'open' | 'done'>('open');
  const [creating, setCreating] = useState(false);
  const { data, isLoading } = useQuery({ queryKey: ['projects'], queryFn: () => get<Project[]>('/api/projects') });
  const list = useMemo(
    () => (data ?? []).filter((p) => (cat === '전체' || p.category === cat) && (status === 'done' ? p.status === 'done' : p.status !== 'done')),
    [data, cat, status],
  );
  const categories = ['전체', ...settings.projectCategories];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>프로젝트</h1>
          <p>날짜별 기록, 코드, 사진과 3D 파일을 프로젝트마다 모아 둬요.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus /> 새 프로젝트</button>
      </div>
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <Segmented label="분류" value={cat} onChange={setCat} options={categories.map((c) => ({ value: c, label: c }))} />
        <Segmented<'open' | 'done'> label="상태" value={status} onChange={setStatus} options={[{ value: 'open', label: '진행·보류' }, { value: 'done', label: '완료' }]} />
      </div>
      {isLoading ? (
        <Skeleton h={180} />
      ) : !list.length ? (
        <div className="panel">
          <Empty icon={<FolderKanban />} title={status === 'done' ? '완료한 프로젝트가 없어요' : '진행 중인 프로젝트가 없어요'} action={status === 'open' && <button className="btn btn-sm" onClick={() => setCreating(true)}>프로젝트 만들기</button>}>
            예: 라즈베리파이 자율주행차, 동아리 발표 준비, 가족 여행 계획
          </Empty>
        </div>
      ) : (
        <div className="cards">
          {list.map((p) => <ProjectCard key={p.id} p={p} />)}
        </div>
      )}
      {creating && <ProjectDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function ProjectCard({ p }: { p: Project }) {
  const today = todayKST();
  return (
    <Link to={`/projects/${p.id}`} className={`card ${p.status === 'done' ? 'is-done' : ''}`}>
      <div className="between">
        <span className="badge">{p.category}</span>
        <span className="row tiny muted">
          {p.pinned && <Pin size={13} />}
          {p.status !== 'active' && STATUS[p.status]}
        </span>
      </div>
      <h3>{p.title}</h3>
      {p.description && <p className="desc">{p.description}</p>}
      <div className="stack-sm">
        <div className="between tiny muted"><span>진행률</span><span className="num">{p.progress}%</span></div>
        <Progress value={p.progress} label="진행률" />
      </div>
      <div className="card-foot">
        <span>{p.last_log ? `마지막 기록 ${shortDate(p.last_log)}` : '기록 없음'} · 파일 {p.file_count ?? 0}</span>
        {p.due_date && <span className={p.due_date < today && p.status !== 'done' ? 'danger-text' : ''}>{dday(p.due_date)}</span>}
      </div>
    </Link>
  );
}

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
          <Field label="시작일"><input className="input" type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
          <Field label="마감일"><input className="input" type="date" value={f.due_date ?? ''} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={f.pinned} onChange={(e) => setF({ ...f, pinned: e.target.checked })} /> 목록 맨 위에 고정</label>
      </form>
    </Dialog>
  );
}

