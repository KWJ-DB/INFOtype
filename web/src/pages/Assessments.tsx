import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Image, Plus } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { dday, diffDays, longDate, shortDate, todayKST } from '../lib/format';
import type { Assessment, AssessmentKind } from '../lib/types';
import { Dialog, Empty, Field, LoadError, Progress, Segmented, Skeleton, useAction } from '../components/ui';
import { DateInput } from '../components/DateTimeInput';

export const KIND_LABEL: Record<AssessmentKind, string> = { performance: '수행평가', exam: '지필평가', other: '기타' };

export default function Assessments() {
  const { settings } = useSession();
  const [kind, setKind] = useState<'all' | AssessmentKind>('all');
  const [creating, setCreating] = useState(false);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['assessments'], queryFn: () => get<Assessment[]>('/api/assessments') });
  const [allYears, setAllYears] = useState(false);
  const myYear = settings.defaultSchoolYear;
  const filtered = useMemo(() => (data ?? []).filter((a) => (kind === 'all' || a.kind === kind) && (allYears || a.school_year === myYear)), [data, kind, allYears, myYear]);
  const otherYears = (data ?? []).filter((a) => a.school_year !== myYear).length;
  const open = filtered.filter((a) => a.status !== 'submitted');
  const done = filtered.filter((a) => a.status === 'submitted');

  return (
    <div className="page assessment-page">
      <div className="page-head">
        <div>
          <h1>수행평가·시험</h1>
          <p>공지 사진을 올려 두고 마감일까지 준비 단계를 나눠요.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus /> 평가 추가</button>
      </div>
      <div className="between" style={{ flexWrap: 'wrap' }}>
        <Segmented label="평가 종류" value={kind} onChange={setKind} options={[{ value: 'all', label: '전체' }, { value: 'performance', label: '수행평가' }, { value: 'exam', label: '지필평가' }, { value: 'other', label: '기타' }]} />
        {otherYears > 0 && <label className="check small"><input type="checkbox" checked={allYears} onChange={(e) => setAllYears(e.target.checked)} /> 지난 학년도 보기 ({otherYears})</label>}
      </div>
      {isLoading ? (
        <Skeleton h={200} />
      ) : error && !data ? (
        <div className="panel"><LoadError title="평가를 불러오지 못했어요" error={error} onRetry={() => void refetch()} /></div>
      ) : !filtered.length ? (
        <div className="panel">
          <Empty icon={<ClipboardList />} title="등록된 평가가 없어요" action={<button className="btn btn-sm" onClick={() => setCreating(true)}>평가 추가</button>}>
            공지 사진을 올리고 마감일을 정하면 준비 단계를 할 일로 만들 수 있어요.
          </Empty>
        </div>
      ) : (
        <>
          {open.length > 0 && <div className="cards">{open.map((a) => <AssessmentCard key={a.id} a={a} />)}</div>}
          {done.length > 0 && (
            <>
              <h2 className="muted" style={{ fontSize: 15 }}>제출한 평가 {done.length}</h2>
              <div className="cards">{done.map((a) => <AssessmentCard key={a.id} a={a} />)}</div>
            </>
          )}
        </>
      )}
      {creating && <AssessmentDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function AssessmentCard({ a }: { a: Assessment }) {
  const today = todayKST();
  const soon = a.deadline && a.status !== 'submitted' ? diffDays(today, a.deadline) : null;
  return (
    <Link to={`/assessments/${a.id}`} className={`card ${a.status === 'submitted' ? 'is-done' : ''}`}>
      <div className="between">
        <span className="badge">{KIND_LABEL[a.kind]}</span>
        {a.deadline && <span className={`badge ${soon != null && soon <= 3 ? 'badge-danger' : soon != null && soon <= 7 ? 'badge-warn' : 'badge-outline'}`}>{shortDate(a.deadline)} {a.status !== 'submitted' && dday(a.deadline)}</span>}
      </div>
      <h3>{a.title}</h3>
      <div className="small muted">{[a.subject, a.weight ? `반영 ${a.weight}%` : ''].filter(Boolean).join(' · ') || ' '}</div>
      <Progress value={a.task_count ? ((a.task_done ?? 0) / a.task_count) * 100 : a.progress} label="준비 진행률" />
      <div className="card-foot">
        <span>{a.task_count ? `준비 ${a.task_done}/${a.task_count}` : `진행 ${a.progress}%`}</span>
        <span className="row" style={{ gap: 4 }}>{(a.notice_count ?? 0) > 0 && <><Image size={13} /> 공지 {a.notice_count}</>}{a.status === 'submitted' && ' 제출함'}</span>
      </div>
    </Link>
  );
}

export function AssessmentDialog({ assessment, onClose }: { assessment?: Assessment; onClose: () => void }) {
  const { settings } = useSession();
  const qc = useQueryClient();
  const run = useAction();
  const navigate = useNavigate();
  const [f, setF] = useState({
    kind: assessment?.kind ?? ('performance' as AssessmentKind),
    title: assessment?.title ?? '',
    subject: assessment?.subject ?? '',
    class_label: assessment?.class_label ?? '',
    description: assessment?.description ?? '',
    school_year: assessment?.school_year ?? settings.defaultSchoolYear,
    semester: assessment?.semester ?? settings.defaultSemester,
    start_date: assessment?.start_date ?? '',
    deadline: assessment?.deadline ?? '',
    weight: assessment?.weight ?? 0,
    report_required: assessment?.report_required ?? false,
  });
  async function save(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => (assessment ? patch<Assessment>(`/api/assessments/${assessment.id}`, f) : post<Assessment>('/api/assessments', f)), assessment ? '저장했어요.' : '평가를 추가했어요.');
    if (r) {
      await Promise.all(['assessments', 'assessment', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onClose();
      if (!assessment) navigate(`/assessments/${r.id}`);
    }
  }
  return (
    <Dialog title={assessment ? '평가 편집' : '평가 추가'} size="wide" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="assessment-form">저장</button></>}>
      <form id="assessment-form" className="stack" onSubmit={save}>
        <Segmented<AssessmentKind> label="종류" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={Object.entries(KIND_LABEL).map(([value, label]) => ({ value: value as AssessmentKind, label }))} />
        <Field label="이름"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={220} placeholder={f.kind === 'exam' ? '2학기 기말고사' : '파이썬 프로그래밍 프로젝트'} /></Field>
        <div className="grid-2">
          <Field label="과목"><input className="input" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} maxLength={80} /></Field>
          <Field label="반영 비율 (%)"><input className="input" type="number" min={0} max={100} step="0.5" value={f.weight} onChange={(e) => setF({ ...f, weight: Number(e.target.value) })} /></Field>
        </div>
        <div className="grid-3">
          <Field label={`${f.school_year}학년 학기`}>
            <select className="select" value={f.semester} onChange={(e) => setF({ ...f, semester: Number(e.target.value) })}><option value={1}>1학기</option><option value={2}>2학기</option></select>
          </Field>
          <Field label="시작일"><DateInput className="input" value={f.start_date ?? ''} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
          <Field label={f.kind === 'exam' ? '시험일' : '마감일'}><DateInput className="input" value={f.deadline ?? ''} onChange={(e) => setF({ ...f, deadline: e.target.value })} /></Field>
        </div>
        <Field label="공지 내용" hint="평가 기준, 준비물, 제출 방법 등. 사진 공지는 만든 뒤 올릴 수 있어요.">
          <textarea className="textarea" rows={5} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
        <label className="check"><input type="checkbox" checked={f.report_required} onChange={(e) => setF({ ...f, report_required: e.target.checked })} /> 보고서 파일이 있어야 완료 처리할 수 있어요</label>
        {f.deadline && <p className="tiny muted">{longDate(f.deadline)} · {dday(f.deadline)}</p>}
      </form>
    </Dialog>
  );
}
