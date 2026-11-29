import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Printer, X } from 'lucide-react';
import { get, put } from '../lib/api';
import { LoadError, Skeleton, useToast } from '../components/ui';

type Cell = { self: string; academy: string };
type Plan = { terms: string[]; subjects: string[]; cells: Record<string, Cell>; goals: Record<string, string>; updated_at?: string | null };

const key = (s: string, t: string) => `${s}|${t}`;

/** A textarea that grows with what is written in it. */
function Note({ value, onChange, label, className = '' }: { value: string; onChange: (v: string) => void; label: string; className?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; } }, [value]);
  return <textarea ref={ref} rows={1} className={`cur-note ${className}`} value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} />;
}

/** 나의 커리큘럼: 1–3 years by subject and term — what to study alone, what the 학원 does — to fill in and print. */
export default function Curriculum() {
  const toast = useToast();
  const q = useQuery({ queryKey: ['curriculum'], queryFn: () => get<Plan>('/api/curriculum'), staleTime: Infinity });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [focus, setFocus] = useState<string>('');
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved'>('idle');
  const dirty = useRef(false);
  useEffect(() => { if (q.data && !plan) setPlan(q.data); }, [q.data, plan]);

  // saved by itself a moment after the last change
  useEffect(() => {
    if (!plan || !dirty.current) return;
    setSaved('saving');
    const t = setTimeout(() => {
      const { terms, subjects, cells, goals } = plan;
      void put('/api/curriculum', { terms, subjects, cells, goals })
        .then(() => { dirty.current = false; setSaved('saved'); })
        .catch((e: Error) => { setSaved('idle'); toast(e.message || '저장하지 못했어요.', 'error'); });
    }, 900);
    return () => clearTimeout(t);
  }, [plan]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (f: (p: Plan) => Plan) => { dirty.current = true; setPlan((p) => (p ? f(p) : p)); };
  const setCell = (s: string, t: string, part: keyof Cell, v: string) => change((p) => ({ ...p, cells: { ...p.cells, [key(s, t)]: { ...(p.cells[key(s, t)] ?? { self: '', academy: '' }), [part]: v } } }));
  const rename = (kind: 'subjects' | 'terms', i: number, v: string) => change((p) => {
    const old = p[kind][i];
    const list = p[kind].map((x, j) => (j === i ? v : x));
    const cells: Record<string, Cell> = {};
    for (const [k, c] of Object.entries(p.cells)) {
      const [s, t] = k.split('|');
      cells[kind === 'subjects' ? key(s === old ? v : s, t) : key(s, t === old ? v : t)] = c;
    }
    const goals = kind === 'terms' ? Object.fromEntries(Object.entries(p.goals).map(([t, g]) => [t === old ? v : t, g])) : p.goals;
    return { ...p, [kind]: list, cells, goals };
  });
  const add = (kind: 'subjects' | 'terms') => change((p) => {
    let n = 1; let name = kind === 'subjects' ? '새 과목' : '새 기간';
    while (p[kind].includes(name)) name = `${kind === 'subjects' ? '새 과목' : '새 기간'} ${++n}`;
    return { ...p, [kind]: [...p[kind], name] };
  });
  const remove = (kind: 'subjects' | 'terms', i: number) => change((p) => (p[kind].length > 1 ? { ...p, [kind]: p[kind].filter((_, j) => j !== i) } : p));

  if (q.error) return <div className="page"><LoadError error={q.error} onRetry={() => void q.refetch()} /></div>;
  if (!plan) return <div className="page"><Skeleton h={320} /></div>;
  const subjects = focus ? plan.subjects.filter((s) => s === focus) : plan.subjects;

  return (
    <div className="page cur-page">
      <div className="page-head">
        <div><h1>커리큘럼</h1></div>
        <div className="cur-actions">
          <span className="cur-saved" aria-live="polite">{saved === 'saving' ? '저장 중' : saved === 'saved' ? '저장됨' : ''}</span>
          <button className="btn" onClick={() => window.print()}><Printer size={18} /> 인쇄</button>
        </div>
      </div>

      <div className="segmented cur-filter" role="tablist" aria-label="과목">
        <button role="tab" aria-selected={!focus} className={!focus ? 'active' : ''} onClick={() => setFocus('')}>전체</button>
        {plan.subjects.map((s) => <button key={s} role="tab" aria-selected={focus === s} className={focus === s ? 'active' : ''} onClick={() => setFocus(s)}>{s}</button>)}
      </div>

      {focus ? (
        // one subject: the years down the page
        <div className="cur-one">
          {plan.terms.map((t) => {
            const c = plan.cells[key(focus, t)] ?? { self: '', academy: '' };
            return (
              <section key={t} className="cur-term">
                <h2>{t}</h2>
                {plan.goals[t] ? <p className="cur-goal">{plan.goals[t]}</p> : null}
                <div className="cur-pair">
                  <label><span>혼자</span><Note value={c.self} label={`${focus} ${t} 혼자`} onChange={(v) => setCell(focus, t, 'self', v)} /></label>
                  <label><span>학원</span><Note value={c.academy} label={`${focus} ${t} 학원`} onChange={(v) => setCell(focus, t, 'academy', v)} /></label>
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="cur-scroll">
          <table className="cur-table" style={{ width: 120 + plan.terms.length * 200 + 56 }}>
            <colgroup><col style={{ width: 120 }} />{plan.terms.map((t) => <col key={t} style={{ width: 200 }} />)}<col style={{ width: 56 }} /></colgroup>
            <thead>
              <tr>
                <th className="cur-corner" />
                {plan.terms.map((t, i) => (
                  <th key={i}>
                    <div className="cur-head">
                      <input className="cur-name" value={t} aria-label="기간 이름" onChange={(e) => rename('terms', i, e.target.value)} />
                      {plan.terms.length > 1 && <button className="cur-x" onClick={() => remove('terms', i)} aria-label={`${t} 빼기`}><X size={14} /></button>}
                    </div>
                  </th>
                ))}
                <th className="cur-add-col"><button className="cur-add" onClick={() => add('terms')} aria-label="기간 더하기"><Plus size={16} /></button></th>
              </tr>
              <tr className="cur-goals">
                <th>목표·시험</th>
                {plan.terms.map((t) => <td key={t}><Note value={plan.goals[t] ?? ''} label={`${t} 목표`} onChange={(v) => change((p) => ({ ...p, goals: { ...p.goals, [t]: v } }))} /></td>)}
                <td />
              </tr>
            </thead>
            <tbody>
              {subjects.map((s) => {
                const i = plan.subjects.indexOf(s);
                return (
                  <tr key={s}>
                    <th>
                      <div className="cur-head">
                        <input className="cur-name" value={s} aria-label="과목 이름" onChange={(e) => rename('subjects', i, e.target.value)} />
                        {plan.subjects.length > 1 && <button className="cur-x" onClick={() => remove('subjects', i)} aria-label={`${s} 빼기`}><X size={14} /></button>}
                      </div>
                    </th>
                    {plan.terms.map((t) => {
                      const c = plan.cells[key(s, t)] ?? { self: '', academy: '' };
                      return (
                        <td key={t}>
                          <Note value={c.self} label={`${s} ${t} 혼자`} onChange={(v) => setCell(s, t, 'self', v)} />
                          <div className="cur-academy"><span>학원</span><Note value={c.academy} label={`${s} ${t} 학원`} onChange={(v) => setCell(s, t, 'academy', v)} /></div>
                        </td>
                      );
                    })}
                    <td />
                  </tr>
                );
              })}
              <tr className="cur-add-row"><th><button className="cur-add" onClick={() => add('subjects')} aria-label="과목 더하기"><Plus size={16} /></button></th><td colSpan={plan.terms.length + 1} /></tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
