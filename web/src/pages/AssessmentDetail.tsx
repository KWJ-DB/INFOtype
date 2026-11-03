import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, Camera, CheckCircle2, MoreHorizontal, Pencil, Plus, RotateCcw, Share2, Trash2 } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { dday, longDate, shortDate, todayKST } from '../lib/format';
import type { Assessment, AssessmentSession, FileItem, Task } from '../lib/types';
import { Dialog, Empty, Field, Menu, Progress, Skeleton, useAction, useConfirm } from '../components/ui';
import { contentUrl, FileCard, FilePreview, fileKind, Uploader } from '../components/files';
import { QuickAdd, TaskDialog, TaskRow, useInvalidateTime } from '../components/tasks';
import { ShareDialog } from '../components/share';
import { SplitDialog } from '../components/study';
import { AssessmentDialog, KIND_LABEL } from './Assessments';
import { DateInput } from '../components/DateTimeInput';
import { publishAnimation } from '../lib/animations';

type GradeLink = { gradebook_id: string; title: string; school_year: number; semester: number; item_name: string; weight: number };
type Detail = { assessment: Assessment; files: FileItem[]; tasks: Task[]; sessions: AssessmentSession[]; grades?: GradeLink[] };

export default function AssessmentDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const run = useAction();
  const confirm = useConfirm();
  const invalidate = useInvalidateTime();
  const [editing, setEditing] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [sharing, setSharing] = useState<File[] | null>(null);
  const [file, setFile] = useState<FileItem | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: ['assessment', id], queryFn: () => get<Detail>(`/api/assessments/${id}`) });

  if (isLoading) return <div className="page"><Skeleton h={40} w={300} /><Skeleton h={300} /></div>;
  if (error || !data) return <div className="page"><Empty title="평가를 찾을 수 없어요" action={<Link className="btn" to="/assessments">목록으로</Link>} /></div>;
  const a = data.assessment;
  const notices = data.files.filter((f) => f.kind === 'notice');
  const others = data.files.filter((f) => f.kind !== 'notice');
  const done = a.status === 'submitted';
  const refresh = () => Promise.all([invalidate(), qc.invalidateQueries({ queryKey: ['assessment'] })]);

  const noticeText = [
    `[${KIND_LABEL[a.kind]} 안내] ${a.title}`,
    a.subject,
    a.deadline ? `${a.kind === 'exam' ? '시험일' : '마감'}: ${longDate(a.deadline)}` : '',
    a.weight ? `반영 비율: ${a.weight}%` : '',
    a.description ? `\n${a.description}` : '',
  ].filter(Boolean).join('\n');

  async function openShare() {
    const photos = await Promise.all(
      notices.filter((f) => fileKind(f) === 'image').slice(0, 6).map(async (f) => {
        const blob = await (await fetch(contentUrl(f), { credentials: 'same-origin' })).blob();
        return new File([blob], f.original_name, { type: f.mime_type });
      }),
    ).catch(() => []);
    setSharing(photos);
  }

  return (
    <div className="page">
      <div><Link to="/assessments" className="btn btn-sm btn-ghost"><ArrowLeft /> 수행평가·시험</Link></div>
      <header className="page-head">
        <div className="stack-sm" style={{ minWidth: 0 }}>
          <div className="row-wrap">
            <span className="badge">{KIND_LABEL[a.kind]}</span>
            {a.deadline && <span className={`badge ${done ? 'badge-outline' : 'badge-warn'}`}>{longDate(a.deadline)} · {dday(a.deadline)}</span>}
            {done && <span className="badge badge-ok">제출함</span>}
          </div>
          <h1>{a.title}</h1>
          <p>{[a.subject, `${a.school_year}학년 ${a.semester}학기`, a.weight ? `반영 ${a.weight}%` : ''].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={openShare}><Share2 /> 공유</button>
          <button className={`btn ${done ? '' : 'btn-primary'}`} onClick={async () => {
            if (await run(() => patch(`/api/assessments/${a.id}`, { status: done ? 'in_progress' : 'submitted', progress: done ? a.progress : 100 }), done ? '다시 진행 중으로 바꿨어요.' : '제출 완료로 표시했어요.')) { if (!done) publishAnimation(a.title, 'submit'); refresh(); }
          }}>
            {done ? <><RotateCcw /> 진행 중으로</> : <><CheckCircle2 /> 제출 완료</>}
          </button>
          <Menu trigger={(open) => <button className="btn" onClick={open} aria-label="더 보기"><MoreHorizontal /></button>}>
            {() => (
              <>
                <button onClick={() => setEditing(true)}><Pencil /> 편집</button>
                <button className="danger" onClick={async () => {
                  if (!(await confirm({ title: '평가를 삭제할까요?', body: '파일과 할 일은 남고 연결만 끊어져요.', confirm: '삭제', danger: true }))) return;
                  if (await run(() => del(`/api/assessments/${a.id}`), '삭제했어요.')) { await refresh(); navigate('/assessments'); }
                }}><Trash2 /> 삭제</button>
              </>
            )}
          </Menu>
        </div>
      </header>

      <ScoreBar key={`${a.id}-${a.score}`} assessment={a} links={data.grades ?? []} onSaved={refresh} />

      <div className="layout-2">
        <div className="stack-lg">
          <section className="panel">
            <div className="panel-head"><h2>공지</h2></div>
            <div className="panel-body stack">
              {a.description ? <p className="pre">{a.description}</p> : <p className="muted small">공지 내용이 없어요. 편집에서 적거나 공지 사진을 올려 주세요.</p>}
              {notices.length > 0 && <div className="files">{notices.map((f) => <FileCard key={f.id} file={f} onOpen={setFile} />)}</div>}
              <Uploader links={{ assessment_id: a.id, kind: 'notice' }} accept="image/*,application/pdf" compact label={<><Camera size={16} /> 공지 사진을 찍거나 끌어다 놓기</>} />
            </div>
          </section>
          {a.kind !== 'exam' && <Sessions assessment={a} sessions={data.sessions ?? []} onChange={refresh} />}
          <section className="panel">
            <div className="panel-head"><h2>보고서·제출 파일</h2>{a.report_required && !others.length && <span className="badge badge-warn">보고서 필요</span>}</div>
            <div className="panel-body stack">
              {others.length > 0 && <div className="files">{others.map((f) => <FileCard key={f.id} file={f} onOpen={setFile} />)}</div>}
              <Uploader links={{ assessment_id: a.id, kind: 'report' }} compact />
            </div>
          </section>
        </div>

        <section className="panel panel-flush">
          <div className="panel-head">
            <div>
              <h2>준비 단계</h2>
              <p className="tiny muted">{data.tasks.length ? `${data.tasks.filter((t) => t.completed).length}/${data.tasks.length} 완료` : '준비할 일을 적어 두면 빈 시간에 넣어 드려요'}</p>
            </div>
            <div className="row">
              <button className="btn btn-sm" onClick={() => setSplitting(true)} title="문제집·강의를 날짜별로 나눠요"><BookOpen /> 분량</button>
            </div>
          </div>
          {data.tasks.length > 0 && <div className="panel-body" style={{ paddingBottom: 8 }}><Progress value={(data.tasks.filter((t) => t.completed).length / data.tasks.length) * 100} /></div>}
          <QuickAdd date={a.deadline ?? undefined} extra={{ assessment_id: a.id, category: a.title.slice(0, 40) }} placeholder="준비할 일 추가" />
          {data.tasks.map((t) => <TaskRow key={t.id} task={t} onOpen={setTask} showDate />)}
          {!data.tasks.length && <Empty title="아직 준비 단계가 없어요" />}
        </section>
      </div>

      {editing && <AssessmentDialog assessment={a} onClose={() => setEditing(false)} />}
      {splitting && <SplitDialog onClose={() => setSplitting(false)} initial={{ to: a.deadline ?? undefined, subject: a.subject || undefined, assessment_id: a.id }} />}
      {sharing && <ShareDialog title={a.title} path={`/assessments/${a.id}`} initial={noticeText} files={sharing} onClose={() => setSharing(null)} />}
      {file && <FilePreview file={file} onClose={() => setFile(null)} />}
      {task && <TaskDialog task={task} onClose={() => setTask(null)} />}
    </div>
  );
}

/** 수행평가가 여러 차시에 걸쳐 진행될 때, 차시마다 날짜·교시를 기록해요. */
function Sessions({ assessment, sessions, onChange }: { assessment: Assessment; sessions: AssessmentSession[]; onChange: () => Promise<unknown> }) {
  const run = useAction();
  const [adding, setAdding] = useState(false);
  const doneCount = sessions.filter((x) => x.done).length;
  return (
    <section className="panel panel-flush">
      <div className="panel-head">
        <div>
          <h2>차시</h2>
          <p className="tiny muted">{sessions.length ? `${doneCount}/${sessions.length}차시 마침` : '여러 수업 시간에 나눠 하는 평가면 차시를 추가하세요'}</p>
        </div>
        <button className="btn btn-sm" onClick={() => setAdding(true)}><Plus /> 차시 추가</button>
      </div>
      {sessions.map((x) => (
        <div key={x.id} className="list-row">
          <label className="check">
            <input type="checkbox" checked={x.done} onChange={async (e) => { if (await run(() => patch(`/api/assessments/${assessment.id}/sessions/${x.id}`, { done: e.target.checked }))) onChange(); }} aria-label={`${x.session_no}차시 완료`} />
          </label>
          <div style={{ minWidth: 0, flex: 1 }}>
            <strong>{x.session_no}차시</strong>
            <div className="small muted">{shortDate(x.date)}{x.period ? ` · ${x.period}교시` : ''}{x.memo ? ` · ${x.memo}` : ''}</div>
          </div>
          <button className="icon-btn sm" aria-label={`${x.session_no}차시 삭제`} onClick={async () => { if (await run(() => del(`/api/assessments/${assessment.id}/sessions/${x.id}`))) onChange(); }}><Trash2 /></button>
        </div>
      ))}
      {adding && <SessionDialog assessment={assessment} next={sessions.length + 1} onClose={() => setAdding(false)} onSaved={onChange} />}
    </section>
  );
}

function SessionDialog({ assessment, next, onClose, onSaved }: { assessment: Assessment; next: number; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const run = useAction();
  const [date, setDate] = useState(todayKST());
  const [period, setPeriod] = useState('');
  const [memo, setMemo] = useState('');
  async function save() {
    if (await run(() => post(`/api/assessments/${assessment.id}/sessions`, { date, period: period ? Number(period) : null, memo }), `${next}차시를 추가했어요.`)) {
      await onSaved();
      onClose();
    }
  }
  return (
    <Dialog title={`${next}차시 추가`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" onClick={save}>추가</button></>}>
      <div className="stack">
        <div className="grid-2">
          <Field label="날짜"><DateInput className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="교시" hint="시간표에 표시돼요">
            <select className="input" value={period} onChange={(e) => setPeriod(e.target.value)}>
              <option value="">정하지 않음</option>
              {[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n}교시</option>)}
            </select>
          </Field>
        </div>
        <Field label="메모"><input className="input" value={memo} maxLength={300} placeholder="예: 대본 쓰기, 발표 연습" onChange={(e) => setMemo(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}

/** The score of this assessment, and the gradebook it counts toward. A score saved here fills the gradebook too. */
function ScoreBar({ assessment, links, onSaved }: { assessment: Assessment; links: GradeLink[]; onSaved: () => Promise<unknown> }) {
  const run = useAction();
  const [v, setV] = useState(assessment.score == null ? '' : String(Number(assessment.score)));
  const save = async () => {
    const next = v.trim() === '' ? null : Number(v);
    if (next != null && (!Number.isFinite(next) || next < 0 || next > 100)) return;
    if (next === (assessment.score == null ? null : Number(assessment.score))) return;
    if (await run(() => patch(`/api/assessments/${assessment.id}`, { score: next }), links.length ? '점수를 저장하고 성적표에도 넣었어요.' : '점수를 저장했어요.')) await onSaved();
  };
  return (
    <section className="panel score-bar">
      <label className="score-input">
        <span>받은 점수</span>
        <input className="input num" inputMode="decimal" value={v} placeholder="—" onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} aria-label="받은 점수 (100점 만점)" />
        <small>/ 100</small>
      </label>
      <div className="score-links">
        {links.length ? links.map((l) => (
          <Link key={l.item_name + l.gradebook_id} className="page-chip" to={`/grades/${l.gradebook_id}`}>
            성적표 · {l.title} {l.school_year}-{l.semester} · {l.item_name} {Number(l.weight)}%
          </Link>
        )) : <span className="tiny muted">성적표의 평가 항목에서 이 평가를 연결하면 점수가 같이 들어가요.</span>}
      </div>
    </section>
  );
}
