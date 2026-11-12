import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Table2 } from 'lucide-react';
import { get, post } from '../lib/api';
import { useSession } from '../lib/session';
import type { Gradebook, GradebookFull, Scale } from '../lib/types';
import { Dialog, Empty, Field, LoadError, Skeleton, useAction } from '../components/ui';

export const LETTER_COLORS: Record<string, string> = { A: 'var(--g1)', B: 'var(--g2)', C: 'var(--faint)', D: 'var(--warn)', E: 'var(--g3)', P: 'var(--g1)', F: 'var(--g3)' };

export function Distribution({ dist }: { dist: Record<string, number> }) {
  const total = Object.values(dist).reduce((a, b) => a + b, 0);
  if (!total) return <div className="distribution" />;
  return (
    <div className="stack-sm" style={{ gap: 4 }}>
      <div className="distribution" role="img" aria-label={Object.entries(dist).map(([k, v]) => `${k} ${v}명`).join(', ')}>
        {Object.entries(dist).map(([k, v]) => v > 0 && <i key={k} style={{ width: `${(v / total) * 100}%`, background: LETTER_COLORS[k] }} />)}
      </div>
      <div className="row-wrap tiny muted" style={{ gap: 10 }}>
        {Object.entries(dist).map(([k, v]) => <span key={k}>{k} {v}</span>)}
      </div>
    </div>
  );
}

export default function Grades() {
  const { settings } = useSession();
  const [creating, setCreating] = useState(false);
  const [allYears, setAllYears] = useState(false);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['gradebooks'], queryFn: () => get<Gradebook[]>('/api/gradebooks') });
  const myYear = settings.defaultSchoolYear;
  const otherYears = (data ?? []).filter((b) => b.school_year !== myYear).length;
  const terms = new Map<string, Gradebook[]>();
  for (const b of (data ?? []).filter((x) => allYears || x.school_year === myYear)) {
    const k = `${b.school_year}학년 ${b.semester}학기`;
    terms.set(k, [...(terms.get(k) ?? []), b]);
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>내 성적</h1>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus /> 성적표 만들기</button>
      </div>
      {data && <GradeTrend books={data} />}
      {otherYears > 0 && <label className="check small"><input type="checkbox" checked={allYears} onChange={(e) => setAllYears(e.target.checked)} /> 지난 학년 성적표도 보기 ({otherYears})</label>}
      {isLoading ? <Skeleton h={160} /> : error && !data ? (
        <div className="panel"><LoadError title="성적표를 불러오지 못했어요" error={error} onRetry={() => void refetch()} /></div>
      ) : !data?.length ? (
        <div className="panel">
          <Empty icon={<Table2 />} title="성적표가 없어요" action={<button className="btn btn-sm" onClick={() => setCreating(true)}>성적표 만들기</button>}>
            과목마다 성적표를 만들어 지필·수행 점수를 넣으면 환산 점수가 계산돼요.
          </Empty>
        </div>
      ) : (
        [...terms.entries()].map(([term, books]) => (
          <section key={term} className="stack">
            <h2 style={{ fontSize: 15 }} className="muted">{term}</h2>
            <div className="cards">
              {books.map((b) => {
                const norm = (t: string) => t.replace(/[·\s]/g, '');
                const letter = b.student_count === 1 && b.distribution ? Object.entries(b.distribution).find(([, n]) => n > 0)?.[0] : undefined;
                return (
                  <Link key={b.id} to={`/grades/${b.id}`} className="card grade-card">
                    <div className="between">
                      <h3>{b.title}</h3>
                      {letter && <span className="letter-big" style={{ color: LETTER_COLORS[letter], background: `color-mix(in srgb, ${LETTER_COLORS[letter]} 12%, transparent)` }}>{letter}</span>}
                    </div>
                    {b.subject && norm(b.subject) !== norm(b.title) && <span className="badge" style={{ justifySelf: 'start' }}>{b.subject}</span>}
                    {b.student_count === 1 ? (
                      <div className="grade-score">
                        {b.summary?.average != null ? <><b className="num">{b.summary.average}</b><span>점</span></> : <span className="muted small">점수를 다 넣으면 합계가 나와요</span>}
                      </div>
                    ) : (
                      <>
                        <div className="row-wrap small muted" style={{ gap: 14 }}>
                          <span>학생 {b.student_count}명</span>
                          {b.summary?.average != null && <span>평균 <b className="num" style={{ color: 'var(--ink)' }}>{b.summary.average}</b></span>}
                        </div>
                        {b.distribution && <Distribution dist={b.distribution} />}
                      </>
                    )}
                    {b.class_label && <p className="tiny muted">{b.class_label}</p>}
                    <div className="card-foot">
                      <span>항목 {b.item_count}개</span>
                      {b.weightSum !== 100 ? <span className="badge badge-warn">비율 합 {b.weightSum}%</span> : <span>{b.scale}</span>}
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        ))
      )}
      {creating && <NewGradebook onClose={() => setCreating(false)} />}
    </div>
  );
}

const RATIOS = ['6:4', '7:3', '2:2:3:3', '3:3:4'];
/** "2:2:3:3" → items that add up to 100: the first parts are written exams, the rest performance tasks. */
function ratioItems(text: string) {
  const parts = text.split(/[:\s,/]+/).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0).slice(0, 8);
  if (parts.length < 2) return [];
  const sum = parts.reduce((a, b) => a + b, 0);
  const weights = parts.map((p) => Math.round((p / sum) * 1000) / 10);
  weights[weights.length - 1] = Math.round((100 - weights.slice(0, -1).reduce((a, b) => a + b, 0)) * 10) / 10;
  const written = parts.length <= 2 ? 1 : 2;
  const perf = parts.length - written;
  return weights.map((weight, i) => (i < written
    ? { name: written === 1 ? '지필평가' : `${i + 1}차 지필`, kind: 'written' as const, weight }
    : { name: perf === 1 ? '수행평가' : `수행평가 ${i - written + 1}`, kind: 'performance' as const, weight }));
}

function NewGradebook({ onClose }: { onClose: () => void }) {
  const { settings } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const run = useAction();
  const [f, setF] = useState({ subject: '', school_year: settings.defaultSchoolYear, semester: settings.defaultSemester, scale: 'A-E' as Scale });
  const [ratio, setRatio] = useState('6:4');
  const [custom, setCustom] = useState(false);
  const items = ratioItems(ratio);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!items.length) return;
    const r = await run(() => post<GradebookFull>('/api/gradebooks', { ...f, title: f.subject, class_label: '', preset: 'blank', items }), '성적표를 만들었어요.');
    if (r) {
      qc.invalidateQueries({ queryKey: ['gradebooks'] });
      navigate(`/grades/${r.book.id}`);
    }
  }
  return (
    <Dialog title="성적표 만들기" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="book-form" disabled={!items.length}>만들기</button></>}>
      <form id="book-form" className="stack" onSubmit={save}>
        <div className="grid-2">
          <Field label="과목">
            <input className="input" list="grade-subjects" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} required maxLength={80} autoFocus />
            <datalist id="grade-subjects">{settings.subjects.map((s) => <option key={s} value={s} />)}</datalist>
          </Field>
          <Field label={`${f.school_year}학년`}>
            <div className="row-wrap" role="radiogroup" aria-label="학기">
              {[1, 2].map((n) => <button type="button" key={n} role="radio" aria-checked={f.semester === n} className={`chip${f.semester === n ? ' on' : ''}`} onClick={() => setF({ ...f, semester: n })}>{n}학기</button>)}
            </div>
          </Field>
        </div>
        <Field label="반영 비율">
          <div className="row-wrap">
            {RATIOS.map((r) => <button type="button" key={r} className={`chip${!custom && ratio === r ? ' on' : ''}`} aria-pressed={!custom && ratio === r} onClick={() => { setCustom(false); setRatio(r); }}>{r}</button>)}
            <button type="button" className={`chip${custom ? ' on' : ''}`} aria-pressed={custom} onClick={() => setCustom(true)}>직접</button>
          </div>
          {custom && <input className="input num" style={{ marginTop: 8 }} value={ratio} onChange={(e) => setRatio(e.target.value)} inputMode="numeric" placeholder="25:25:20:30" aria-label="비율 직접 넣기" autoFocus />}
        </Field>
        {!!items.length && (
          <ul className="ratio-items" aria-label="만들어질 항목">
            {items.map((it, i) => <li key={i} className={it.kind}><span>{it.name}</span><b>{it.weight}%</b></li>)}
          </ul>
        )}
        <Field label="성취도">
          <div className="row-wrap" role="radiogroup" aria-label="성취도">
            {(['A-E', 'A-C', 'P/F'] as Scale[]).map((sc) => <button type="button" key={sc} role="radio" aria-checked={f.scale === sc} className={`chip${f.scale === sc ? ' on' : ''}`} onClick={() => setF({ ...f, scale: sc })}>{sc.replace('-', '–')}</button>)}
          </div>
        </Field>
      </form>
    </Dialog>
  );
}

/** Average percent per term across this user's gradebooks (성적 추이). */
export function GradeTrend({ books }: { books: Gradebook[] }) {
  const terms = new Map<string, number[]>();
  for (const b of books) {
    const avg = b.summary?.average;
    if (avg == null || !b.weightSum) continue;
    const key = `${b.school_year}-${b.semester}`;
    terms.set(key, [...(terms.get(key) ?? []), (avg / b.weightSum) * 100]);
  }
  const points = [...terms.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ({ label: `${k.split('-')[0]}-${k.split('-')[1]}`, value: v.reduce((s, x) => s + x, 0) / v.length }));
  if (points.length < 2) return null;
  const W = 600, H = 160, pad = 28;
  const min = Math.max(0, Math.floor(Math.min(...points.map((p) => p.value)) / 10) * 10 - 5);
  const max = Math.min(100, Math.ceil(Math.max(...points.map((p) => p.value)) / 10) * 10 + 5);
  const x = (i: number) => pad + (i * (W - pad * 2)) / (points.length - 1);
  const y = (v: number) => H - pad - ((v - min) / Math.max(1, max - min)) * (H - pad * 2);
  return (
    <section className="panel panel-pad stack-sm">
      <h2 style={{ fontSize: 15.5 }}>학기별 평균 추이</h2>
      <svg className="trend" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={points.map((p) => `${p.label}학기 ${p.value.toFixed(1)}점`).join(', ')}>
        <path className="line" d={points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.value)}`).join(' ')} />
        {points.map((p, i) => (
          <g key={p.label}>
            <circle cx={x(i)} cy={y(p.value)} r={4.5} />
            <text x={x(i)} y={y(p.value) - 10} textAnchor="middle" style={{ fill: 'var(--ink)', fontWeight: 650 }}>{p.value.toFixed(1)}</text>
            <text x={x(i)} y={H - 6} textAnchor="middle">{p.label.replace('-', '학년 ')}학기</text>
          </g>
        ))}
      </svg>
    </section>
  );
}
