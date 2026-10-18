import { CalendarClock, CheckCircle2, Circle } from 'lucide-react';
import { dday, shortDate, todayKST } from '../lib/format';
import type { ProjectLog, Task } from '../lib/types';

const STATUS = { active: '진행 중', paused: '보류', done: '완료' } as const;

/** Live status card for a page: state, progress and due date. */
export function SummaryCard({ status, progress, due, logs }: { status: keyof typeof STATUS; progress: number; due: string | null; logs: number }) {
  const late = Boolean(due) && (due as string) < todayKST() && status !== 'done';
  return (
    <div className="embed" aria-label="프로젝트 현황">
      <div className="embed-row">
        <span className="badge">{STATUS[status]}</span>
        {due && <span className={`small ${late ? 'danger-text' : 'muted'}`}><CalendarClock aria-hidden /> 마감 {shortDate(due)} · {dday(due)}</span>}
        <span className="small muted">기록 {logs}개</span>
      </div>
      <div className="between small"><span className="strong">진행률</span><span className="num strong">{progress}%</span></div>
      <div className="progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress}%` }} /></div>
    </div>
  );
}

/** The newest journal entries. */
export function RecentLogs({ logs, limit = 3 }: { logs: Pick<ProjectLog, 'id' | 'log_date' | 'kind' | 'title' | 'note'>[]; limit?: number }) {
  const list = logs.slice(0, limit);
  return (
    <div className="embed" aria-label="최근 기록">
      {!list.length ? <p className="small muted">아직 기록이 없어요.</p> : list.map((l) => (
        <div key={l.id} className="embed-log">
          <span className="tiny muted num">{shortDate(l.log_date)}</span>
          <span className="ellipsis">{l.title || (l.kind === 'code' ? '코드' : l.note.split('\n')[0]) || '기록'}</span>
        </div>
      ))}
    </div>
  );
}

/** The tasks linked to this project: open ones first. */
export function ProjectTasks({ tasks }: { tasks: Pick<Task, 'id' | 'title' | 'completed' | 'due_date'>[] }) {
  const open = tasks.filter((t) => !t.completed).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const done = tasks.length - open.length;
  return (
    <div className="embed" aria-label="연결된 할 일">
      {!tasks.length ? <p className="small muted">이 프로젝트에 연결된 할 일이 없어요. 할 일을 만들 때 프로젝트를 골라 연결해요.</p> : (
        <>
          {open.slice(0, 8).map((t) => (
            <div key={t.id} className="embed-log">
              <Circle aria-hidden />
              <span className="ellipsis">{t.title}</span>
              <span className="tiny muted">{dday(t.due_date)}</span>
            </div>
          ))}
          {open.length > 8 && <p className="tiny muted">외 {open.length - 8}개</p>}
          {done > 0 && <p className="tiny muted"><CheckCircle2 aria-hidden /> 완료 {done}개</p>}
        </>
      )}
    </div>
  );
}
