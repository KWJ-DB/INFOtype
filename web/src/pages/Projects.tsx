import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Columns3, FolderKanban, LayoutGrid, Link2, Pin, Plus, Table2 } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { dday, shortDate, todayKST } from '../lib/format';
import type { Project } from '../lib/types';
import { Dialog, Empty, Field, LoadError, Progress, Segmented, Skeleton, useAction } from '../components/ui';

const STATUS: Record<Project['status'], string> = { active: '진행 중', paused: '보류', done: '완료' };
type View = 'gallery' | 'table' | 'board';
type SortKey = 'title' | 'due_date' | 'progress' | 'last_log';

const readView = (): View => {
  try {
    const v = localStorage.getItem('infotype.projectView');
    return v === 'table' || v === 'board' ? v : 'gallery';
  } catch {
    return 'gallery';
  }
};

export default function Projects() {
  const { settings } = useSession();
  const [cat, setCat] = useState('전체');
  const [status, setStatus] = useState<'open' | 'done'>('open');
  const [view, setViewState] = useState<View>(readView);
  const [creating, setCreating] = useState(false);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['projects'], queryFn: () => get<Project[]>('/api/projects') });
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem('infotype.projectView', v);
    } catch {
      /* the choice just is not remembered */
    }
  };
  const byCategory = useMemo(() => (data ?? []).filter((p) => cat === '전체' || p.category === cat), [data, cat]);
  // The board shows every status as a column; the other views split open and finished projects.
  const list = useMemo(() => (view === 'board' ? byCategory : byCategory.filter((p) => (status === 'done' ? p.status === 'done' : p.status !== 'done'))), [byCategory, status, view]);
  const categories = ['전체', ...settings.projectCategories];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>프로젝트</h1>
          <p>프로젝트마다 페이지가 하나씩 있어요. 본문, 날짜별 기록, 파일, 할 일을 한곳에 모아요.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus /> 새 프로젝트</button>
      </div>
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <Segmented<View> label="보기" value={view} onChange={setView} options={[
          { value: 'gallery', label: <><LayoutGrid size={15} /> 갤러리</> },
          { value: 'table', label: <><Table2 size={15} /> 표</> },
          { value: 'board', label: <><Columns3 size={15} /> 보드</> },
        ]} />
        <div className="row-wrap">
          <Segmented label="분류" value={cat} onChange={setCat} options={categories.map((c) => ({ value: c, label: c }))} />
          {view !== 'board' && <Segmented<'open' | 'done'> label="상태" value={status} onChange={setStatus} options={[{ value: 'open', label: '진행·보류' }, { value: 'done', label: '완료' }]} />}
        </div>
      </div>
      {isLoading ? (
        <Skeleton h={180} />
      ) : error && !data ? (
        <div className="panel"><LoadError title="프로젝트를 불러오지 못했어요" error={error} onRetry={() => void refetch()} /></div>
      ) : !list.length ? (
        <div className="panel">
          <Empty icon={<FolderKanban />} title={view !== 'board' && status === 'done' ? '완료한 프로젝트가 없어요' : '진행 중인 프로젝트가 없어요'} action={<button className="btn btn-sm" onClick={() => setCreating(true)}>프로젝트 만들기</button>}>
            예: 라즈베리파이 자율주행차, 동아리 발표 준비, 가족 여행 계획
          </Empty>
        </div>
      ) : view === 'table' ? (
        <ProjectTable list={list} />
      ) : view === 'board' ? (
        <ProjectBoard list={list} />
      ) : (
        <div className="cards">
          {list.map((p) => <ProjectCard key={p.id} p={p} />)}
        </div>
      )}
      {creating && <ProjectDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

const refreshProjects = (qc: ReturnType<typeof useQueryClient>) => Promise.all(['projects', 'project', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));

function ProjectTable({ list }: { list: Project[] }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'due_date', dir: 1 });
  const today = todayKST();
  const rows = useMemo(() => {
    const value = (p: Project) => (sort.key === 'title' ? p.title : sort.key === 'progress' ? p.progress : sort.key === 'last_log' ? p.last_log ?? '' : p.due_date ?? '');
    return [...list].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      // Projects without a value (no due date, no log yet) always sink to the bottom.
      if (x === '' && y !== '') return 1;
      if (y === '' && x !== '') return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [list, sort]);
  const head = (key: SortKey, label: string) => (
    <th aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="th-btn" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }))}>
        {label}{sort.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );
  return (
    <div className="panel panel-flush table-wrap">
      <table className="db-table">
        <thead>
          <tr>{head('title', '이름')}<th>분류</th><th>상태</th>{head('progress', '진행률')}{head('due_date', '마감')}{head('last_log', '마지막 기록')}<th>파일</th></tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} className={p.status === 'done' ? 'is-done' : ''}>
              <td><Link to={`/projects/${p.id}`} className="db-name"><span aria-hidden>{p.icon || '📄'}</span> {p.title}{p.pinned && <Pin size={12} />}{p.shared && <Link2 size={12} aria-label="링크로 공유 중" />}</Link></td>
              <td><span className="badge">{p.category}</span></td>
              <td>{STATUS[p.status]}</td>
              <td className="num">{p.progress}%</td>
              <td className={p.due_date && p.due_date < today && p.status !== 'done' ? 'danger-text' : ''}>{p.due_date ? `${shortDate(p.due_date)} · ${dday(p.due_date)}` : ''}</td>
              <td>{p.last_log ? shortDate(p.last_log) : ''}</td>
              <td className="num">{p.file_count ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProjectBoard({ list }: { list: Project[] }) {
  const qc = useQueryClient();
  const run = useAction();
  const [over, setOver] = useState<Project['status'] | null>(null);
  async function move(id: string, status: Project['status']) {
    const p = list.find((x) => x.id === id);
    if (!p || p.status === status) return;
    // Show it in the new column at once; the server answer follows.
    qc.setQueryData<Project[]>(['projects'], (old) => old?.map((x) => (x.id === id ? { ...x, status } : x)));
    await run(() => patch(`/api/projects/${id}`, { status }));
    await refreshProjects(qc); // also restores the old column if the save failed
  }
  return (
    <div className="kanban">
      {(Object.keys(STATUS) as Project['status'][]).map((st) => {
        const cards = list.filter((p) => p.status === st);
        return (
          <section
            key={st}
            className={`kanban-col ${over === st ? 'is-over' : ''}`}
            aria-label={STATUS[st]}
            onDragOver={(e) => { e.preventDefault(); setOver(st); }}
            onDragLeave={() => setOver((o) => (o === st ? null : o))}
            onDrop={(e) => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData('text/plain'); if (id) move(id, st); }}
          >
            <header className="kanban-head"><b>{STATUS[st]}</b><span className="tiny muted num">{cards.length}</span></header>
            {cards.map((p) => (
              <Link key={p.id} to={`/projects/${p.id}`} className="kanban-card" draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', p.id)}>
                <strong>{p.icon || '📄'} {p.title}</strong>
                <div className="between tiny muted"><span>{p.category}</span><span className="num">{p.progress}%</span></div>
                {p.due_date && <span className={`tiny ${p.due_date < todayKST() && p.status !== 'done' ? 'danger-text' : 'muted'}`}>마감 {shortDate(p.due_date)} · {dday(p.due_date)}</span>}
                <select
                  className="select select-sm kanban-move"
                  value={p.status}
                  aria-label="상태 바꾸기"
                  onClick={(e) => e.preventDefault()}
                  onChange={(e) => move(p.id, e.target.value as Project['status'])}
                >
                  {Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Link>
            ))}
            {!cards.length && <div className="kanban-empty tiny muted">여기로 끌어 놓아요</div>}
          </section>
        );
      })}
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
          {p.shared && <Link2 size={13} aria-label="링크로 공유 중" />}
          {p.pinned && <Pin size={13} />}
          {p.status !== 'active' && STATUS[p.status]}
        </span>
      </div>
      <h3><span className="card-icon" aria-hidden>{p.icon || '📄'}</span> {p.title}</h3>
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

