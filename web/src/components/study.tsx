import { useEffect, useState, type FormEvent, useMemo } from 'react';
import { isTouch } from '../lib/device';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Angry, ExternalLink, Frown, Laugh, Meh, Pencil, Pin, Plus, Smile, Trash2 } from 'lucide-react';
import { del, get, patch, post, put } from '../lib/api';
import { useSession } from '../lib/session';
import { addDays, dday, durationLabel, longDate, shortDate, todayKST, WEEKDAYS } from '../lib/format';
import type { DailyNote, Dday, QuickLink } from '../lib/types';
import { Dialog, Field, useAction, useConfirm } from './ui';
import { useInvalidateTime } from './tasks';
import { DateInput } from './DateTimeInput';

/* D-days -------------------------------------------------------------------------- */
export function useDdays() {
  return useQuery({ queryKey: ['ddays'], queryFn: () => get<Dday[]>('/api/ddays') });
}

export function DdayDialog({ onClose }: { onClose: () => void }) {
  const { data } = useDdays();
  const qc = useQueryClient();
  const run = useAction();
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(addDays(todayKST(), 30));
  const refresh = () => qc.invalidateQueries({ queryKey: ['ddays'] });
  const today = todayKST();
  return (
    <Dialog title="D-day" onClose={onClose}>
      <div className="stack">
        <form className="row" onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => post('/api/ddays', { title, date, pinned: !data?.length }), 'D-day를 추가했어요.')) { setTitle(''); refresh(); }
        }}>
          <input className="input grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="수능, 중간고사, 대회…" required maxLength={80} aria-label="D-day 이름" />
          <DateInput className="input" value={date} onChange={(e) => setDate(e.target.value)} style={{ width: 160 }} required aria-label="날짜" />
          <button className="btn btn-primary"><Plus /> 추가</button>
        </form>
        <div className="panel panel-flush">
          {!data?.length ? <p className="muted small" style={{ padding: 16 }}>아직 D-day가 없어요.</p> : data.map((d) => (
            <div key={d.id} className="list-row" style={{ opacity: d.date < today ? 0.5 : 1 }}>
              <b className="num" style={{ width: 70 }}>{dday(d.date).replace('오늘', 'D-Day')}</b>
              <div className="grow"><div className="title">{d.title}</div><div className="meta">{longDate(d.date)}</div></div>
              <button className={`icon-btn sm ${d.pinned ? '' : 'faint'}`} aria-pressed={d.pinned} title="오늘 화면에 크게 보이기" onClick={async () => { if (await run(() => patch(`/api/ddays/${d.id}`, { pinned: !d.pinned }))) refresh(); }}><Pin /></button>
              <button className="icon-btn sm" aria-label="삭제" onClick={async () => { if (await run(() => del(`/api/ddays/${d.id}`))) refresh(); }}><Trash2 /></button>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

/* Split a workbook over days -------------------------------------------------------- */
type SplitPart = { date: string; from: number; to: number; title: string };

type SplitMaterial = { id: string; title: string; subject: string; kind: string; status: string; pages_done: number | null; pages_total: number | null; range_end?: number | null; progress_unit?: string; target_date?: string | null; exam_date?: string | null };

export function SplitDialog({ onClose, initial }: { onClose: () => void; initial?: { to?: string; subject?: string; assessment_id?: string; material?: SplitMaterial } }) {
  // A 자료함 book to split: its name, where it is and where it ends fill in, and the tasks are tied to it.
  const { data: mats } = useQuery({ queryKey: ['materials'], queryFn: () => get<SplitMaterial[]>('/api/materials'), staleTime: 60_000 });
  const [materialId, setMaterialId] = useState<string>(initial?.material?.id ?? '');
  const { settings } = useSession();
  const run = useAction();
  const invalidate = useInvalidateTime();
  const [f, setF] = useState({
    title: '',
    unit: '쪽',
    start: 1,
    end: 100,
    from: addDays(todayKST(), 1),
    to: initial?.to ? addDays(initial.to, -1) : addDays(todayKST(), 14),
    weekdays: [1, 2, 3, 4, 5, 6, 0],
    subject: initial?.subject ?? settings.subjects[0] ?? '',
    duration_minutes: 60,
  });
  const [preview, setPreview] = useState<SplitPart[] | null>(null);
  // The last day is worked out, not asked: enough study days from the start to cover the amount at this much a day.
  const [perDay, setPerDay] = useState(10);
  const studyDays = (from: string, to: string, weekdays: number[]) => { let n = 0; for (let d = from, i = 0; d <= to && i < 800; d = addDays(d, 1), i += 1) if (weekdays.includes(new Date(`${d}T00:00:00Z`).getUTCDay())) n += 1; return n; };
  const autoTo = useMemo(() => {
    const need = Math.max(1, Math.ceil((f.end - f.start + 1) / Math.max(1, perDay)));
    if (!f.weekdays.length) return f.from;
    let d = f.from; let n = 0;
    for (let i = 0; i < 800; i += 1) { if (f.weekdays.includes(new Date(`${d}T00:00:00Z`).getUTCDay())) { n += 1; if (n >= need) break; } d = addDays(d, 1); }
    return d;
  }, [f.start, f.end, f.from, f.weekdays, perDay]);
  useEffect(() => { if (autoTo !== f.to) setF((x) => ({ ...x, to: autoTo })); }, [autoTo]); // eslint-disable-line react-hooks/exhaustive-deps
  // Splits already made can be changed: pick one and what is left of it is re-divided.
  type OpenSplit = { key: string; title: string; unit: string; subject: string; material_id: string | null; duration_minutes: number; start: number; end: number; from: string; to: string; count: number; weekdays: number[]; per_day: number };
  const splitsQ = useQuery({ queryKey: ['study-splits'], queryFn: () => get<OpenSplit[]>('/api/study/splits'), staleTime: 0, refetchOnMount: 'always' });
  const [replace, setReplace] = useState('');
  const pickSplit = (g: OpenSplit | undefined) => {
    setReplace(g?.key ?? '');
    if (!g) return;
    setMaterialId(g.material_id ?? '');
    setPerDay(g.per_day);
    setF((x) => ({ ...x, title: g.title, unit: g.unit, subject: settings.subjects.includes(g.subject) ? g.subject : x.subject, start: g.start, end: g.end, from: g.from < todayKST() ? todayKST() : g.from, weekdays: g.weekdays.length ? g.weekdays : x.weekdays, duration_minutes: g.duration_minutes || x.duration_minutes }));
  };
  const body = { ...f, assessment_id: initial?.assessment_id ?? null, material_id: materialId || null, ...(replace ? { replace } : {}) };
  const pickMaterial = (m: SplitMaterial | undefined) => {
    setMaterialId(m?.id ?? '');
    if (!m) return;
    const end = m.range_end || m.pages_total || f.end;
    const due = m.exam_date ? addDays(m.exam_date, -1) : m.target_date;
    if (due && due >= f.from) { const days = Math.max(1, studyDays(f.from, due, f.weekdays)); setPerDay(Math.max(1, Math.ceil((Math.max(end, (m.pages_done ?? 0) + 1) - (m.pages_done ?? 0)) / days))); }
    setF((x) => ({ ...x, title: m.title, subject: m.subject && settings.subjects.includes(m.subject) ? m.subject : x.subject, unit: m.progress_unit === 'round' ? '회' : '쪽', start: (m.pages_done ?? 0) + 1, end: Math.max(end, (m.pages_done ?? 0) + 1) }));
  };
  useEffect(() => { if (initial?.material) pickMaterial(initial.material); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!f.title.trim() || f.end < f.start || f.to < f.from || !f.weekdays.length) return setPreview(null);
    const t = setTimeout(() => {
      post<SplitPart[]>('/api/study/split/preview', body).then(setPreview).catch(() => setPreview(null));
    }, 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(f)]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleDay = (d: number) => setF({ ...f, weekdays: f.weekdays.includes(d) ? f.weekdays.filter((x) => x !== d) : [...f.weekdays, d] });
  async function create(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => post<{ created: number; perDay: number }>('/api/study/split', body));
    if (r) {
      await invalidate();
      run(async () => r, `${r.created}일에 나눠 할 일을 만들었어요. 하루 약 ${r.perDay}${f.unit}.`);
      onClose();
    }
  }
  return (
    <Dialog title="분량 나누기" size="wide" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="split-form" disabled={!preview?.length}>{preview?.length ? (replace ? `${preview.length}일로 다시 나누기` : `할 일 ${preview.length}개 만들기`) : '만들기'}</button></>}>
      <form id="split-form" className="stack" onSubmit={create}>
        {!!splitsQ.data?.length && (
          <Field label="나눠 둔 분량 고치기">
            <div className="row" style={{ gap: 8 }}>
              <select className="select grow" value={replace} onChange={(e) => pickSplit(splitsQ.data?.find((g) => g.key === e.target.value))}>
                <option value="">새로 나누기</option>
                {splitsQ.data.map((g) => <option key={g.key} value={g.key}>{g.title} · 남은 {g.start}–{g.end}{g.unit} · {g.count}일</option>)}
              </select>
              {replace && <button type="button" className="btn btn-danger" onClick={async () => { if (await run(() => del(`/api/study/splits?key=${encodeURIComponent(replace)}`), '남은 분량을 지웠어요.')) { await invalidate(); onClose(); } }}>남은 것 지우기</button>}
            </div>
          </Field>
        )}
        {!!mats?.some((m) => m.kind === 'book' && m.status !== 'filed') && (
          <Field label="자료함 책">
            <select className="select" value={materialId} onChange={(e) => pickMaterial(mats?.find((m) => m.id === e.target.value))}>
              <option value="">직접 입력</option>
              {mats.filter((m) => m.kind === 'book' && m.status !== 'done' && m.status !== 'filed').map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
            </select>
          </Field>
        )}
        <div className="grid-3">
          <Field label="교재·강의 이름"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={120} placeholder="수학 쎈 B" autoFocus={!isTouch} /></Field>
          <Field label="과목"><select className="select" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })}>{settings.subjects.map((x) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="단위"><select className="select" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>{['쪽', '문제', '강', '단원', '회'].map((u) => <option key={u}>{u}</option>)}</select></Field>
        </div>
        <div className="grid-3">
          <Field label="시작 번호"><input className="input num" type="number" min={0} value={f.start} onChange={(e) => setF({ ...f, start: Number(e.target.value) })} /></Field>
          <Field label="끝 번호"><input className="input num" type="number" min={0} value={f.end} onChange={(e) => setF({ ...f, end: Number(e.target.value) })} /></Field>
          <Field label="하루 걸리는 시간"><select className="select" value={f.duration_minutes} onChange={(e) => setF({ ...f, duration_minutes: Number(e.target.value) })}>{[30, 45, 60, 90, 120, 180].map((m) => <option key={m} value={m}>{durationLabel(m)}</option>)}</select></Field>
        </div>
        <div className="grid-3">
          <Field label="시작일"><DateInput className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label={`하루 분량 (${f.unit})`}><input className="input num" type="number" min={1} value={perDay} onChange={(e) => setPerDay(Math.max(1, Number(e.target.value) || 1))} /></Field>
          <Field label="끝나는 날"><output className="input" style={{ display: 'flex', alignItems: 'center', background: 'var(--sunken)' }}>{shortDate(f.to)} ({'일월화수목금토'[new Date(`${f.to}T00:00:00Z`).getUTCDay()]})</output></Field>
        </div>
        <Field label="공부하는 요일">
          <div className="row-wrap">{[1, 2, 3, 4, 5, 6, 0].map((d) => <button type="button" key={d} className={`badge ${f.weekdays.includes(d) ? 'g1' : 'badge-outline'}`} style={{ border: 0, cursor: 'pointer', height: 30, width: 38, justifyContent: 'center' }} aria-pressed={f.weekdays.includes(d)} onClick={() => toggleDay(d)}>{WEEKDAYS[d]}</button>)}</div>
        </Field>
        {preview && (
          <div className="panel panel-pad stack-sm" style={{ background: 'var(--surface-2)' }}>
            <span className="small strong">{shortDate(f.to)}에 끝 · {preview.length}일 · 하루 약 {Math.ceil((f.end - f.start + 1) / Math.max(1, preview.length))}{f.unit}</span>
            <div className="row-wrap small">{preview.slice(0, 8).map((p) => <span key={p.date} className="badge badge-outline">{shortDate(p.date)} {p.title.replace(f.title, '').trim()}</span>)}{preview.length > 8 && <span className="muted">…</span>}</div>
          </div>
        )}
      </form>
    </Dialog>
  );
}

/* Daily wrap-up (하루 마무리) ---------------------------------------------------------- */
const MOODS = [{ Icon: Angry, label: '힘듦' }, { Icon: Frown, label: '별로' }, { Icon: Meh, label: '보통' }, { Icon: Smile, label: '좋음' }, { Icon: Laugh, label: '최고' }];

export function DailyWrapUp({ date = todayKST(), onClose }: { date?: string; onClose: () => void }) {
  const run = useAction();
  const invalidate = useInvalidateTime();
  const { data } = useQuery({ queryKey: ['daily', date], queryFn: () => get<DailyNote>(`/api/daily/${date}`) });
  // 하루를 끝내며 다음 등교일 준비물을 미리 챙기도록: 아직 안 챙긴 것만 보여 줘요.
  const { data: supplies } = useQuery({ queryKey: ['supplies'], queryFn: () => get<{ day: string; next: { id: string; title: string; packed?: boolean; items?: { packed: boolean }[] }[]; studyPrep?: { title: string; taskTitle: string; subject?: string; time?: string; location: string }[] }>('/api/supplies') });
  const toPack = (supplies?.next ?? []).filter((x) => !x.packed);
  const [mood, setMood] = useState<number | null>(null);
  const [reflection, setReflection] = useState('');
  const [carry, setCarry] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!data) return;
    setMood(data.note?.mood ?? null);
    setReflection(data.note?.reflection ?? '');
    setCarry(new Set(data.open.map((t) => t.id)));
  }, [data]);
  async function save() {
    const tomorrow = addDays(date, 1);
    const ok = await run(async () => {
      await put(`/api/daily/${date}`, { mood, reflection });
      if (carry.size) await post(`/api/daily/${date}/carry-over`, { to: tomorrow, ids: [...carry] });
      return true;
    }, carry.size ? `하루를 마무리했어요. ${carry.size}개는 내일로 옮겼어요.` : '하루를 마무리했어요.');
    if (ok) {
      await invalidate();
      onClose();
    }
  }
  return (
    <Dialog title={`${longDate(date)} 마무리`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>닫기</button><button className="btn btn-primary" onClick={save}>마무리하기</button></>}>
      {!data ? <p className="muted">불러오는 중…</p> : (
        <div className="stack">
          <div className="row-wrap small">
            <span className="badge badge-ok">완료 {data.done.length}</span>
            <span className="badge">공부 {durationLabel(data.studyMinutes)}</span>
          </div>
          {((toPack.length > 0) || (supplies?.studyPrep?.length ?? 0) > 0) && supplies && (
            <div className="wrap-supplies">
              <span className="label">{longDate(supplies.day)} 준비물 미리 챙기기</span>
              {toPack.length > 0 && <ul>{toPack.map((x) => <li key={x.id}>{x.title}{x.items?.length ? <small> · 자료 {x.items.filter((i) => i.packed).length}/{x.items.length}</small> : null}</li>)}</ul>}
              {(supplies.studyPrep?.length ?? 0) > 0 && <>
                <span className="label">라운지·그린스퀘어에서 먼저 할 공부</span>
                <ul>{supplies.studyPrep!.map((x, i) => <li key={i}>{x.title}<small> · {x.location}{x.time ? ` · ${String(x.time).slice(0, 5)}` : ''}{x.subject ? ` · ${x.subject}` : ''}</small></li>)}</ul>
              </>}
              <a className="btn btn-sm" href="/supplies">준비물 챙기러 가기</a>
            </div>
          )}
          {data.open.length > 0 && (
            <div className="stack-sm">
              <span className="label">못 끝낸 일 → 내일로 옮기기</span>
              {data.open.map((t) => (
                <label key={t.id} className="check small">
                  <input type="checkbox" checked={carry.has(t.id)} onChange={() => { const n = new Set(carry); n.has(t.id) ? n.delete(t.id) : n.add(t.id); setCarry(n); }} />
                  <span>{t.title} {t.due_date < date && <span className="danger-text">({shortDate(t.due_date)})</span>}</span>
                </label>
              ))}
            </div>
          )}
          <div className="stack-sm">
            <span className="label">오늘 어땠나요?</span>
            <div className="row" role="group" aria-label="기분">{MOODS.map((m, i) => <button key={m.label} type="button" title={m.label} aria-label={m.label} className={`mood ${mood === i + 1 ? 'on' : ''}`} aria-pressed={mood === i + 1} onClick={() => setMood(mood === i + 1 ? null : i + 1)}><m.Icon size={24} strokeWidth={1.8} /></button>)}</div>
          </div>
          <Field label="한 줄 회고"><textarea className="textarea" rows={4} value={reflection} onChange={(e) => setReflection(e.target.value)} placeholder="잘한 점, 아쉬운 점, 내일 먼저 할 일" /></Field>
        </div>
      )}
    </Dialog>
  );
}

/* Quick links ------------------------------------------------------------------------- */
export function QuickLinks() {
  const qc = useQueryClient();
  const run = useAction();
  const confirm = useConfirm();
  const { data } = useQuery({ queryKey: ['links'], queryFn: () => get<QuickLink[]>('/api/links') });
  const [editing, setEditing] = useState<QuickLink | 'new' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['links'] });
  const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  return (
    <section className="panel">
      <div className="panel-head"><h2>바로가기</h2><button className="btn btn-sm btn-ghost" onClick={() => setEditing('new')}><Plus /> 추가</button></div>
      <div className="panel-body">
        {!data?.length ? <p className="small muted">바로가기가 없어요.</p> : (
          <div className="links">
            {data.map((l) => (
              <div key={l.id} className="link-chip">
                <a href={l.url} target="_blank" rel="noopener noreferrer" className="grow"><span className="link-letter">{l.title.slice(0, 1)}</span><span className="ellipsis"><b>{l.title}</b><small>{host(l.url)}</small></span><ExternalLink size={13} className="faint" /></a>
                <button className="icon-btn sm" onClick={() => setEditing(l)} aria-label={`${l.title} 편집`}><Pencil /></button>
              </div>
            ))}
          </div>
        )}
      </div>
      {editing && (
        <Dialog title={editing === 'new' ? '바로가기 추가' : '바로가기 편집'} onClose={() => setEditing(null)} footer={<>
          {editing !== 'new' && <button className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => { if ((await confirm({ title: '삭제할까요?', confirm: '삭제', danger: true })) && (await run(() => del(`/api/links/${editing.id}`)))) { refresh(); setEditing(null); } }}><Trash2 /> 삭제</button>}
          <button className="btn" onClick={() => setEditing(null)}>취소</button><button className="btn btn-primary" form="link-form">저장</button></>}>
          <form id="link-form" className="stack" onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            let url = String(fd.get('url') || '').trim();
            if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
            const body = { title: fd.get('title'), url, sort: editing === 'new' ? (data?.length ?? 0) : editing.sort };
            if (await run(() => (editing === 'new' ? post('/api/links', body) : patch(`/api/links/${editing.id}`, body)), '저장했어요.')) { refresh(); setEditing(null); }
          }}>
            <Field label="이름"><input className="input" name="title" defaultValue={editing === 'new' ? '' : editing.title} required maxLength={40} autoFocus={!isTouch} /></Field>
            <Field label="주소"><input className="input" name="url" defaultValue={editing === 'new' ? '' : editing.url} required placeholder="https://www.ebsi.co.kr" inputMode="url" /></Field>
          </form>
        </Dialog>
      )}
    </section>
  );
}
