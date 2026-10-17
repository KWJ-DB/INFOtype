import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { get, post } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, longDate, shortDate, todayKST } from '../lib/format';
import type { PlanStep, PlanTemplate } from '../lib/types';
import { Dialog, Field, useAction } from './ui';
import { useInvalidateTime } from './tasks';

/**
 * Backward planner: choose a target date and a template, adjust the steps,
 * and every step becomes a dated task (D-n before or after the target).
 */
export function PlanDialog({ onClose, initial }: { onClose: () => void; initial?: { title?: string; target_date?: string; assessment_id?: string; kind?: 'exam' | 'performance' } }) {
  const { settings } = useSession();
  const run = useAction();
  const invalidate = useInvalidateTime();
  const { data: templates } = useQuery({ queryKey: ['plan-templates'], queryFn: () => get<PlanTemplate[]>('/api/plans/templates'), staleTime: Infinity });
  const role = settings.role === 'student' ? 'student' : 'teacher';
  const defaultTemplate = `${initial?.kind === 'performance' ? 'performance' : 'exam'}-${role}`;
  const [templateId, setTemplateId] = useState(defaultTemplate);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [target, setTarget] = useState(initial?.target_date ?? addDays(todayKST(), 28));
  const [steps, setSteps] = useState<PlanStep[]>([]);

  useEffect(() => {
    const t = templates?.find((x) => x.id === templateId);
    if (t) setSteps(t.steps.map((s) => ({ ...s })));
    else if (templateId === 'custom') setSteps([{ title: '', offset: -7, minutes: 60 }]);
  }, [templateId, templates]);

  const today = todayKST();
  const resolved = useMemo(() => steps.map((s) => {
    const ideal = addDays(target, s.offset);
    return { ...s, date: ideal < today ? today : ideal, late: ideal < today };
  }), [steps, target, today]);

  const update = (i: number, patch: Partial<PlanStep>) => setSteps((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  async function create() {
    const r = await run(
      () => post('/api/plans', { title: title || templates?.find((t) => t.id === templateId)?.label || '계획', target_date: target, template: templateId, steps: steps.filter((s) => s.title.trim()), assessment_id: initial?.assessment_id ?? null }),
      `${steps.length}개 단계를 할 일로 만들었어요.`,
    );
    if (r) {
      await invalidate();
      onClose();
    }
  }

  return (
    <Dialog
      title="마감일에서 거꾸로 계획 세우기"
      size="wide"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" onClick={create} disabled={!steps.some((s) => s.title.trim())}>
            할 일 {steps.filter((s) => s.title.trim()).length}개 만들기
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="grid-3">
          <Field label="계획 이름">
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="예: 2학기 기말 정보" />
          </Field>
          <Field label="목표일 (시험·마감일)">
            <input className="input" type="date" value={target} onChange={(e) => setTarget(e.target.value)} />
          </Field>
          <Field label="템플릿">
            <select className="select" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              {templates?.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              <option value="custom">직접 만들기</option>
            </select>
          </Field>
        </div>
        <div className="panel panel-flush">
          {resolved.map((s, i) => (
            <div key={i} className="list-row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <div style={{ width: 92 }} className="small num">
                <div className={s.late ? 'warn-text strong' : 'strong'}>{shortDate(s.date)}</div>
                <div className="tiny muted">{s.offset === 0 ? '당일' : s.offset < 0 ? `D${s.offset}` : `D+${s.offset}`}{s.late ? ' · 당겨짐' : ''}</div>
              </div>
              <input className="input input-sm grow" style={{ minWidth: 160 }} value={s.title} onChange={(e) => update(i, { title: e.target.value })} placeholder="단계 이름" aria-label="단계 이름" />
              <input className="input input-sm" style={{ width: 76 }} type="number" value={s.offset} onChange={(e) => update(i, { offset: Number(e.target.value) })} aria-label="목표일 기준 일수" title="목표일 기준 며칠 (음수는 전)" />
              <select className="select input-sm" style={{ width: 96 }} value={s.minutes} onChange={(e) => update(i, { minutes: Number(e.target.value) })} aria-label="걸리는 시간">
                {[15, 30, 45, 60, 90, 120, 180, 240].map((m) => <option key={m} value={m}>{m < 60 ? `${m}분` : `${m / 60}시간`}</option>)}
              </select>
              <button className="icon-btn sm" onClick={() => setSteps((all) => all.filter((_, j) => j !== i))} aria-label="단계 삭제"><Trash2 /></button>
            </div>
          ))}
          <div className="list-row">
            <button className="btn btn-sm btn-ghost" onClick={() => setSteps((all) => [...all, { title: '', offset: -1, minutes: 60 }])}>
              <Plus /> 단계 추가
            </button>
          </div>
        </div>
        <p className="tiny muted">목표일 {longDate(target)} 기준이에요. 이미 지난 날짜의 단계는 오늘로 당겨지고 중요 표시가 붙어요.</p>
      </div>
    </Dialog>
  );
}
