import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Copy, Download, ListPlus, MoreHorizontal, Plus, Settings2, Trash2, UserPlus } from 'lucide-react';
import { api, del, get, patch, post, put } from '../lib/api';
import { useSession } from '../lib/session';
import type { GradebookFull, GradeItem, GradeStudent, RubricCriterion, Scale } from '../lib/types';
import { Dialog, Empty, Field, Menu, Skeleton, useAction, useConfirm, useToast } from '../components/ui';
import { Distribution } from './Grades';

type ScoreUpdate = { student_id: string; item_id: string; score?: number | null; rubric_levels?: Record<string, number> };

export default function GradebookPage() {
  const { id = '' } = useParams();
  const { settings } = useSession();
  const teacher = settings.role !== 'student';
  const qc = useQueryClient();
  const toast = useToast();
  const run = useAction();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const key = ['gradebook', id];
  const { data, isLoading, error } = useQuery({ queryKey: key, queryFn: () => get<GradebookFull>(`/api/gradebooks/${id}`) });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [itemOpen, setItemOpen] = useState<GradeItem | 'new' | null>(null);
  const [rubricCell, setRubricCell] = useState<{ student: GradeStudent; item: GradeItem } | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [studentOpen, setStudentOpen] = useState<GradeStudent | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const table = useRef<HTMLTableElement>(null);

  const scoreMap = useMemo(() => new Map((data?.scores ?? []).map((s) => [`${s.student_id}:${s.item_id}`, s])), [data]);
  const rowMap = useMemo(() => new Map((data?.computed.rows ?? []).map((r) => [r.student_id, r])), [data]);

  if (isLoading) return <div className="page"><Skeleton h={40} w={300} /><Skeleton h={400} /></div>;
  if (error || !data) return <div className="page"><Empty title="성적표를 찾을 수 없어요" action={<Link className="btn" to="/grades">목록으로</Link>} /></div>;
  const { book, items, students, computed } = data;

  const apply = (full: GradebookFull) => {
    qc.setQueryData(key, full);
    qc.invalidateQueries({ queryKey: ['gradebooks'] });
  };

  async function sendScores(updates: ScoreUpdate[], keys: string[]) {
    setSaving((s) => new Set([...s, ...keys]));
    try {
      apply(await put<GradebookFull>(`/api/gradebooks/${book.id}/scores`, { scores: updates }));
      setDraft((d) => {
        const n = { ...d };
        for (const k of keys) delete n[k];
        return n;
      });
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setSaving((s) => {
        const n = new Set(s);
        for (const k of keys) n.delete(k);
        return n;
      });
    }
  }

  function commit(student: GradeStudent, item: GradeItem) {
    const k = `${student.id}:${item.id}`;
    if (!(k in draft)) return;
    const raw = draft[k].trim();
    const current = scoreMap.get(k)?.score ?? null;
    const value = raw === '' ? null : Number(raw);
    if (value !== null && Number.isNaN(value)) {
      toast('숫자를 입력해 주세요.', 'error');
      return;
    }
    if (value === current) {
      setDraft((d) => {
        const n = { ...d };
        delete n[k];
        return n;
      });
      return;
    }
    sendScores([{ student_id: student.id, item_id: item.id, score: value }], [k]);
  }

  /** Paste a block copied from Excel/Sheets starting at this cell. */
  function onPaste(e: React.ClipboardEvent, si: number, ii: number) {
    const text = e.clipboardData.getData('text');
    if (!/[\t\n]/.test(text.trim())) return;
    e.preventDefault();
    const rows = text.replace(/\r/g, '').split('\n').filter((r, i, all) => r !== '' || i < all.length - 1);
    const numeric = items.map((it, idx) => ({ it, idx })).filter(({ it }) => !it.rubric.length);
    const startCol = numeric.findIndex((x) => x.idx === ii);
    const updates: ScoreUpdate[] = [];
    const keys: string[] = [];
    rows.forEach((row, r) => {
      const student = students[si + r];
      if (!student) return;
      row.split('\t').forEach((cell, c) => {
        const target = numeric[startCol + c];
        if (!target) return;
        const v = cell.trim() === '' ? null : Number(cell.trim().replace(',', '.'));
        if (v !== null && Number.isNaN(v)) return;
        updates.push({ student_id: student.id, item_id: target.it.id, score: v });
        keys.push(`${student.id}:${target.it.id}`);
      });
    });
    if (updates.length) sendScores(updates, keys).then(() => toast(`${updates.length}칸을 붙여 넣었어요.`));
  }

  function moveFocus(si: number, ii: number, dir: 'down' | 'up') {
    const next = table.current?.querySelector<HTMLInputElement>(`[data-cell="${dir === 'down' ? si + 1 : si - 1}-${ii}"]`);
    next?.focus();
    next?.select();
  }

  const letterOf = (sid: string) => rowMap.get(sid)?.letter;

  return (
    <div className="page" style={{ maxWidth: 1400 }}>
      <div><Link to="/grades" className="btn btn-sm btn-ghost"><ArrowLeft /> 성적</Link></div>
      <header className="page-head">
        <div className="stack-sm">
          <h1>{book.title}{book.class_label ? ` · ${book.class_label}` : ''}</h1>
          <p>{[book.subject, `${book.school_year}학년 ${book.semester}학기`, `성취도 ${book.scale}`].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setItemOpen('new')}><Plus /> 평가 항목</button>
          {teacher && <button className="btn" onClick={() => setRosterOpen(true)}><ListPlus /> 명단</button>}
          <Menu trigger={(open) => <button className="btn" onClick={open} aria-label="더 보기"><MoreHorizontal /></button>}>
            {() => (
              <>
                <button onClick={() => setSettingsOpen(true)}><Settings2 /> 성적표 설정</button>
                {teacher && <button onClick={() => setDupOpen(true)}><Copy /> 다른 반으로 복제</button>}
                <button onClick={() => { window.location.href = `/api/gradebooks/${book.id}/export.csv`; }}><Download /> CSV 내려받기</button>
                <button className="danger" onClick={async () => {
                  if (!(await confirm({ title: '성적표를 삭제할까요?', body: '모든 점수가 함께 삭제돼요. 되돌릴 수 없어요.', confirm: '삭제', danger: true }))) return;
                  if (await run(() => del(`/api/gradebooks/${book.id}`), '삭제했어요.')) { qc.invalidateQueries({ queryKey: ['gradebooks'] }); navigate('/grades'); }
                }}><Trash2 /> 삭제</button>
              </>
            )}
          </Menu>
        </div>
      </header>

      {!computed.weightsValid && items.length > 0 && (
        <div className="notice notice-warn"><AlertTriangle /><span>반영 비율 합계가 {computed.weightSum}%예요. 100%가 되도록 항목 비율을 맞추면 등급이 정확해져요. 지금은 입력한 비율 기준 백분율로 계산해요.</span></div>
      )}

      {teacher && students.length > 1 && (
        <div className="panel panel-pad" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 16, alignItems: 'center' }}>
          <div className="stat"><b>{computed.summary.average ?? '–'}</b><span>평균 (입력 완료 {computed.summary.complete}/{computed.summary.students}명)</span></div>
          <div className="stat"><b>{computed.summary.highest ?? '–'}</b><span>최고</span></div>
          <div className="stat"><b>{computed.summary.lowest ?? '–'}</b><span>최저</span></div>
          <div style={{ gridColumn: 'span 2' }}><Distribution dist={computed.distribution} /></div>
        </div>
      )}

      {!items.length ? (
        <div className="panel"><Empty title="평가 항목을 추가해 주세요" action={<button className="btn btn-sm" onClick={() => setItemOpen('new')}>평가 항목 추가</button>}>예: 지필평가 60%, 프로그래밍 수행 25% (루브릭), 포트폴리오 15%</Empty></div>
      ) : !students.length ? (
        <div className="panel"><Empty title={teacher ? '학생 명단이 없어요' : '점수를 넣을 행이 없어요'} action={<button className="btn btn-sm" onClick={() => (teacher ? setRosterOpen(true) : run(() => post<GradebookFull>(`/api/gradebooks/${book.id}/students`, { name: '나', number: 1 })).then((r) => r && apply(r)))}>{teacher ? '명단 붙여넣기' : '내 점수 행 만들기'}</button>}>엑셀에서 번호와 이름 두 열을 복사해 붙여 넣으면 한 번에 들어가요.</Empty></div>
      ) : (
        <>
          <p className="tiny muted">점수 칸에서 Enter를 누르면 아래로 이동해요. 엑셀에서 여러 칸을 복사해 첫 칸에 붙여 넣을 수 있어요. 루브릭 항목은 칸을 눌러 단계를 골라요.</p>
          <div className="sheet-wrap">
            <table className="sheet" ref={table}>
              <thead>
                <tr>
                  <th className="sticky-col" style={{ textAlign: 'left' }}>{teacher ? '번호 · 이름' : ''}</th>
                  {items.map((it) => (
                    <th key={it.id}>
                      <button className="btn btn-ghost btn-sm" style={{ height: 'auto', padding: '2px 6px', display: 'grid' }} onClick={() => setItemOpen(it)}>
                        {it.name}
                        <span className="sub">{it.weight}% · {it.rubric.length ? `루브릭 ${it.max_score}점` : `${it.max_score}점`}</span>
                      </button>
                    </th>
                  ))}
                  <th>환산 합계<span className="sub">{computed.weightSum}점 만점</span></th>
                  <th>성취도</th>
                  {teacher && students.length > 1 && <th>석차</th>}
                </tr>
              </thead>
              <tbody>
                {students.map((s, si) => {
                  const row = rowMap.get(s.id);
                  return (
                    <tr key={s.id}>
                      <td className="name sticky-col">
                        <button className="btn btn-ghost btn-sm" style={{ padding: '0 4px', height: 26 }} onClick={() => setStudentOpen(s)}>
                          {s.number != null && <span className="muted num" style={{ minWidth: 22, textAlign: 'right' }}>{s.number}</span>}
                          {s.name}
                        </button>
                      </td>
                      {items.map((it, ii) => {
                        const k = `${s.id}:${it.id}`;
                        const cell = row?.cells[it.id];
                        if (it.rubric.length) {
                          return (
                            <td key={it.id}>
                              <button className="cell num" onClick={() => setRubricCell({ student: s, item: it })} title={cell?.converted != null ? `환산 ${cell.converted}` : '단계 고르기'}>
                                {cell?.raw ?? <span className="faint">선택</span>}
                              </button>
                            </td>
                          );
                        }
                        const value = k in draft ? draft[k] : scoreMap.get(k)?.score ?? '';
                        return (
                          <td key={it.id}>
                            <input
                              className={`cell ${saving.has(k) ? 'saving' : ''}`}
                              inputMode="decimal"
                              data-cell={`${si}-${ii}`}
                              value={value === null ? '' : String(value)}
                              onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                              onBlur={() => commit(s, it)}
                              onFocus={(e) => e.target.select()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); commit(s, it); moveFocus(si, ii, 'down'); }
                                if (e.key === 'ArrowUp') { e.preventDefault(); commit(s, it); moveFocus(si, ii, 'up'); }
                                if (e.key === 'Escape') setDraft((d) => { const n = { ...d }; delete n[k]; return n; });
                              }}
                              onPaste={(e) => onPaste(e, si, ii)}
                              aria-label={`${s.name} ${it.name} 점수 (최대 ${it.max_score})`}
                              title={cell?.converted != null ? `환산 ${cell.converted}` : undefined}
                            />
                          </td>
                        );
                      })}
                      <td className="total">{row?.total ?? ''}</td>
                      <td style={{ textAlign: 'center', padding: '4px 8px' }}>{letterOf(s.id) ? <span className={`letter ${letterOf(s.id)}`}>{letterOf(s.id)}</span> : <span className="faint tiny">–</span>}</td>
                      {teacher && students.length > 1 && <td className="n">{row?.rank ?? ''}</td>}
                    </tr>
                  );
                })}
              </tbody>
              {teacher && students.length > 1 && (
                <tfoot>
                  <tr>
                    <td className="sticky-col" style={{ textAlign: 'left' }}>항목 평균</td>
                    {items.map((it) => <td key={it.id}>{computed.itemStats.find((x) => x.item_id === it.id)?.average ?? ''}</td>)}
                    <td>{computed.summary.average ?? ''}</td>
                    <td />
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <p className="tiny muted">성취도 기준: {Object.entries(book.cutoffs).map(([k, v]) => `${k} ${v}점 이상`).join(', ')} · 소수 {book.round_digits}자리 반올림</p>
          {teacher && <button className="btn btn-sm btn-ghost" style={{ justifySelf: 'start' }} onClick={() => setStudentOpen({ id: '', name: '', number: (students[students.length - 1]?.number ?? 0) + 1, note: '' })}><UserPlus /> 학생 한 명 추가</button>}
        </>
      )}

      {itemOpen && <ItemDialog bookId={book.id} item={itemOpen === 'new' ? null : itemOpen} onSaved={apply} onClose={() => setItemOpen(null)} />}
      {rubricCell && (
        <RubricScoreDialog
          {...rubricCell}
          current={scoreMap.get(`${rubricCell.student.id}:${rubricCell.item.id}`)?.rubric_levels ?? {}}
          onSave={async (levels, next) => {
            await sendScores([{ student_id: rubricCell.student.id, item_id: rubricCell.item.id, rubric_levels: levels }], [`${rubricCell.student.id}:${rubricCell.item.id}`]);
            const idx = students.findIndex((x) => x.id === rubricCell.student.id);
            if (next && students[idx + 1]) setRubricCell({ student: students[idx + 1], item: rubricCell.item });
            else setRubricCell(null);
          }}
          hasNext={students.findIndex((x) => x.id === rubricCell.student.id) < students.length - 1}
          onClose={() => setRubricCell(null)}
        />
      )}
      {rosterOpen && <RosterDialog bookId={book.id} onSaved={apply} onClose={() => setRosterOpen(false)} />}
      {studentOpen && <StudentDialog bookId={book.id} student={studentOpen} onSaved={apply} onClose={() => setStudentOpen(null)} />}
      {settingsOpen && <BookSettings full={data} onSaved={apply} onClose={() => setSettingsOpen(false)} />}
      {dupOpen && <DuplicateDialog full={data} onClose={() => setDupOpen(false)} />}
    </div>
  );
}

/* Item + rubric editor ------------------------------------------------------------- */
function ItemDialog({ bookId, item, onSaved, onClose }: { bookId: string; item: GradeItem | null; onSaved: (f: GradebookFull) => void; onClose: () => void }) {
  const run = useAction();
  const confirm = useConfirm();
  const [f, setF] = useState({ name: item?.name ?? '', kind: item?.kind ?? 'performance', weight: item?.weight ?? 0, max_score: item?.max_score ?? 100 });
  const [rubric, setRubric] = useState<RubricCriterion[]>(item?.rubric ?? []);
  const rubricMax = rubric.reduce((s, c) => s + Math.max(0, ...c.levels.map((l) => Number(l.points) || 0)), 0);
  const setCrit = (i: number, c: Partial<RubricCriterion>) => setRubric((r) => r.map((x, j) => (j === i ? { ...x, ...c } : x)));

  async function save(e: FormEvent) {
    e.preventDefault();
    const body = { ...f, weight: Number(f.weight), max_score: Number(f.max_score), rubric };
    const r = await run(() => (item ? patch<GradebookFull>(`/api/gradebooks/${bookId}/items/${item.id}`, body) : post<GradebookFull>(`/api/gradebooks/${bookId}/items`, body)), '저장했어요.');
    if (r) { onSaved(r); onClose(); }
  }
  return (
    <Dialog
      title={item ? '평가 항목 편집' : '평가 항목 추가'}
      size="wide"
      onClose={onClose}
      footer={
        <>
          {item && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => {
            if (!(await confirm({ title: `‘${item.name}’ 항목을 삭제할까요?`, body: '이 항목의 점수도 함께 삭제돼요.', confirm: '삭제', danger: true }))) return;
            const r = await run(() => del<GradebookFull>(`/api/gradebooks/${bookId}/items/${item.id}`), '삭제했어요.');
            if (r) { onSaved(r); onClose(); }
          }}><Trash2 /> 삭제</button>}
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" form="item-form">저장</button>
        </>
      }
    >
      <form id="item-form" className="stack" onSubmit={save}>
        <div className="grid-3">
          <Field label="항목 이름"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={80} placeholder="프로그래밍 프로젝트" /></Field>
          <Field label="종류"><select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as GradeItem['kind'] })}><option value="written">지필</option><option value="performance">수행</option></select></Field>
          <Field label="반영 비율 (%)"><input className="input" type="number" min={0} max={100} step="0.1" value={f.weight} onChange={(e) => setF({ ...f, weight: Number(e.target.value) })} required /></Field>
        </div>
        {!rubric.length && <Field label="만점" hint="입력한 점수 ÷ 만점 × 반영 비율로 환산해요."><input className="input" type="number" min={0.01} step="0.01" value={f.max_score} onChange={(e) => setF({ ...f, max_score: Number(e.target.value) })} required /></Field>}
        <div className="stack-sm">
          <div className="between">
            <span className="label">루브릭 {rubric.length > 0 && <span className="muted">· 만점 {rubricMax}점</span>}</span>
            <button type="button" className="btn btn-sm" onClick={() => setRubric([...rubric, { criterion: '', levels: [{ label: '상', points: 10 }, { label: '중', points: 7 }, { label: '하', points: 4 }] }])}><Plus /> 평가 기준</button>
          </div>
          {!rubric.length && <p className="tiny muted">기준별 단계(상·중·하 등)를 정하면, 점수 대신 단계를 골라 채점할 수 있어요.</p>}
          {rubric.map((c, i) => (
            <div key={i} className="panel panel-pad stack-sm">
              <div className="row">
                <input className="input input-sm grow" value={c.criterion} onChange={(e) => setCrit(i, { criterion: e.target.value })} placeholder={`평가 기준 ${i + 1} (예: 알고리즘 설계)`} required aria-label="평가 기준" />
                <button type="button" className="icon-btn sm" onClick={() => setRubric(rubric.filter((_, j) => j !== i))} aria-label="기준 삭제"><Trash2 /></button>
              </div>
              <div className="row-wrap">
                {c.levels.map((l, li) => (
                  <div key={li} className="row" style={{ gap: 4, background: 'var(--surface-2)', borderRadius: 8, padding: 4 }}>
                    <input className="input input-sm" style={{ width: 70 }} value={l.label} onChange={(e) => setCrit(i, { levels: c.levels.map((x, k) => (k === li ? { ...x, label: e.target.value } : x)) })} aria-label="단계 이름" required />
                    <input className="input input-sm num" style={{ width: 62 }} type="number" min={0} step="0.5" value={l.points} onChange={(e) => setCrit(i, { levels: c.levels.map((x, k) => (k === li ? { ...x, points: Number(e.target.value) } : x)) })} aria-label="점수" />
                    {c.levels.length > 2 && <button type="button" className="icon-btn sm" onClick={() => setCrit(i, { levels: c.levels.filter((_, k) => k !== li) })} aria-label="단계 삭제">×</button>}
                  </div>
                ))}
                {c.levels.length < 8 && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCrit(i, { levels: [...c.levels, { label: '', points: 0 }] })}>+ 단계</button>}
              </div>
            </div>
          ))}
        </div>
      </form>
    </Dialog>
  );
}

function RubricScoreDialog({ student, item, current, onSave, hasNext, onClose }: { student: GradeStudent; item: GradeItem; current: Record<string, number>; onSave: (levels: Record<string, number>, next: boolean) => Promise<void>; hasNext: boolean; onClose: () => void }) {
  const [levels, setLevels] = useState<Record<string, number>>(current);
  const total = item.rubric.reduce((s, c, i) => s + (levels[i] != null ? Number(c.levels[levels[i]]?.points ?? 0) : 0), 0);
  const complete = item.rubric.every((_, i) => levels[i] != null);
  return (
    <Dialog
      title={`${student.number != null ? `${student.number}번 ` : ''}${student.name} · ${item.name}`}
      onClose={onClose}
      footer={
        <>
          <span className="muted small" style={{ marginRight: 'auto' }}>합계 <b className="num" style={{ color: 'var(--ink)' }}>{total}</b> / {item.max_score}</span>
          <button className="btn" onClick={() => onSave(levels, false)}>저장</button>
          {hasNext && <button className="btn btn-primary" onClick={() => onSave(levels, true)} disabled={!complete}>저장하고 다음 학생</button>}
        </>
      }
    >
      <table className="rubric-table">
        <tbody>
          {item.rubric.map((c, i) => (
            <tr key={i}>
              <td style={{ width: '34%', paddingRight: 12 }} className="strong">{c.criterion}</td>
              <td>
                <div className="level-pick">
                  {c.levels.map((l, li) => (
                    <button key={li} aria-pressed={levels[i] === li} onClick={() => setLevels({ ...levels, [i]: li })}>
                      {l.label} <span className="num">{l.points}</span>
                    </button>
                  ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}

/* Roster -------------------------------------------------------------------------- */
export function parseRoster(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      const parts = line.split(/[\t,]+|\s{2,}/).map((x) => x.trim()).filter(Boolean);
      const single = parts.length === 1 ? line.match(/^(\d+)\s*[.)번]?\s+(.+)$/) : null;
      if (single) return { number: Number(single[1]), name: single[2] };
      if (parts.length >= 2 && /^\d+$/.test(parts[0])) return { number: Number(parts[0]), name: parts[1] };
      return { number: i + 1, name: parts[0] };
    })
    .filter((s) => s.name && s.name.length <= 60);
}

function RosterDialog({ bookId, onSaved, onClose }: { bookId: string; onSaved: (f: GradebookFull) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const run = useAction();
  const parsed = parseRoster(text);
  return (
    <Dialog title="학생 명단 붙여넣기" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" disabled={!parsed.length} onClick={async () => {
      const r = await run(() => post<GradebookFull>(`/api/gradebooks/${bookId}/students`, { students: parsed }), `${parsed.length}명을 추가했어요.`);
      if (r) { onSaved(r); onClose(); }
    }}>{parsed.length ? `${parsed.length}명 추가` : '추가'}</button></>}>
      <div className="stack">
        <Field label="한 줄에 한 명" hint="엑셀에서 번호·이름 두 열을 복사해 붙여 넣거나, ‘1 김하늘’처럼 적어요.">
          <textarea className="textarea" rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder={'1\t김하늘\n2\t이바다\n3\t박나무'} autoFocus />
        </Field>
        {parsed.length > 0 && <p className="small muted">미리보기: {parsed.slice(0, 5).map((s) => `${s.number} ${s.name}`).join(', ')}{parsed.length > 5 ? ` 외 ${parsed.length - 5}명` : ''}</p>}
      </div>
    </Dialog>
  );
}

function StudentDialog({ bookId, student, onSaved, onClose }: { bookId: string; student: GradeStudent; onSaved: (f: GradebookFull) => void; onClose: () => void }) {
  const run = useAction();
  const confirm = useConfirm();
  const [f, setF] = useState({ number: student.number ?? '', name: student.name, note: student.note });
  const isNew = !student.id;
  async function save(e: FormEvent) {
    e.preventDefault();
    const body = { ...f, number: f.number === '' ? null : Number(f.number) };
    const r = await run(() => (isNew ? post<GradebookFull>(`/api/gradebooks/${bookId}/students`, body) : patch<GradebookFull>(`/api/gradebooks/${bookId}/students/${student.id}`, body)), '저장했어요.');
    if (r) { onSaved(r); onClose(); }
  }
  return (
    <Dialog title={isNew ? '학생 추가' : '학생 정보'} onClose={onClose} footer={<>
      {!isNew && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => {
        if (!(await confirm({ title: `${student.name} 학생을 삭제할까요?`, body: '이 학생의 점수도 함께 삭제돼요.', confirm: '삭제', danger: true }))) return;
        const r = await run(() => del<GradebookFull>(`/api/gradebooks/${bookId}/students/${student.id}`), '삭제했어요.');
        if (r) { onSaved(r); onClose(); }
      }}><Trash2 /> 삭제</button>}
      <button type="button" className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="student-form">저장</button></>}>
      <form id="student-form" className="stack" onSubmit={save}>
        <div className="grid-2" style={{ gridTemplateColumns: '100px 1fr' }}>
          <Field label="번호"><input className="input num" type="number" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value === '' ? '' : Number(e.target.value) })} /></Field>
          <Field label="이름"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={60} autoFocus /></Field>
        </div>
        <Field label="메모"><textarea className="textarea" rows={3} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </form>
    </Dialog>
  );
}

/* Settings / duplicate ---------------------------------------------------------------- */
function BookSettings({ full, onSaved, onClose }: { full: GradebookFull; onSaved: (f: GradebookFull) => void; onClose: () => void }) {
  const b = full.book;
  const run = useAction();
  const [f, setF] = useState({ title: b.title, subject: b.subject, class_label: b.class_label, scale: b.scale, round_digits: b.round_digits, cutoffs: { ...b.cutoffs } });
  const letters = f.scale === 'A-E' ? ['A', 'B', 'C', 'D'] : f.scale === 'A-C' ? ['A', 'B'] : ['P'];
  const defaults: Record<Scale, Record<string, number>> = { 'A-E': { A: 90, B: 80, C: 70, D: 60 }, 'A-C': { A: 80, B: 60 }, 'P/F': { P: 60 } };
  async function save(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => patch<GradebookFull>(`/api/gradebooks/${b.id}`, f), '설정을 저장했어요.');
    if (r) { onSaved(r); onClose(); }
  }
  return (
    <Dialog title="성적표 설정" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="book-settings">저장</button></>}>
      <form id="book-settings" className="stack" onSubmit={save}>
        <Field label="이름"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required /></Field>
        <div className="grid-2">
          <Field label="과목"><input className="input" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
          <Field label="반"><input className="input" value={f.class_label} onChange={(e) => setF({ ...f, class_label: e.target.value })} /></Field>
        </div>
        <div className="grid-2">
          <Field label="성취도 체계">
            <select className="select" value={f.scale} onChange={(e) => { const scale = e.target.value as Scale; setF({ ...f, scale, cutoffs: defaults[scale] }); }}>
              <option value="A-E">A–E (5단계)</option><option value="A-C">A–C (3단계)</option><option value="P/F">P/F</option>
            </select>
          </Field>
          <Field label="반올림"><select className="select" value={f.round_digits} onChange={(e) => setF({ ...f, round_digits: Number(e.target.value) })}>{[0, 1, 2].map((d) => <option key={d} value={d}>소수 {d}자리</option>)}</select></Field>
        </div>
        <div className="stack-sm">
          <span className="label">등급 기준 (백분율 이상)</span>
          <div className="row-wrap">
            {letters.map((l) => (
              <label key={l} className="row" style={{ gap: 6 }}>
                <span className={`letter ${l}`}>{l}</span>
                <input className="input input-sm num" style={{ width: 70 }} type="number" min={0} max={100} step="0.5" value={f.cutoffs[l] ?? ''} onChange={(e) => setF({ ...f, cutoffs: { ...f.cutoffs, [l]: Number(e.target.value) } })} />
              </label>
            ))}
          </div>
        </div>
      </form>
    </Dialog>
  );
}

function DuplicateDialog({ full, onClose }: { full: GradebookFull; onClose: () => void }) {
  const run = useAction();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [classLabel, setClassLabel] = useState('');
  const [copyRoster, setCopyRoster] = useState(false);
  return (
    <Dialog title="다른 반으로 복제" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" onClick={async () => {
      const r = await run(() => api<GradebookFull>(`/api/gradebooks/${full.book.id}/duplicate`, { method: 'POST', body: { title: full.book.title, class_label: classLabel, copyRoster } }), '복제했어요.');
      if (r) { qc.invalidateQueries({ queryKey: ['gradebooks'] }); onClose(); navigate(`/grades/${r.book.id}`); }
    }}>복제</button></>}>
      <div className="stack">
        <p className="muted small">평가 항목, 반영 비율, 루브릭, 등급 기준을 그대로 복사해요. 점수는 복사하지 않아요.</p>
        <Field label="새 반"><input className="input" value={classLabel} onChange={(e) => setClassLabel(e.target.value)} placeholder="2-4" autoFocus /></Field>
        <label className="check"><input type="checkbox" checked={copyRoster} onChange={(e) => setCopyRoster(e.target.checked)} /> 학생 명단도 복사</label>
      </div>
    </Dialog>
  );
}
