import { BookOmr, type AnswerData } from '../components/BookOmr';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { SearchField } from 'glisse';
import { isTouch } from '../lib/device';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, Camera, Check, ChevronRight, FileText, FolderOpen, LayoutGrid, List, Printer, QrCode, ScanLine, Search, Tablet, Trash2, X } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';

import { SplitDialog } from '../components/study';
import { tagUrl, webNfc, writeTag } from '../lib/nfc';
import { coverSig } from '../lib/coversig';
import { codeFromScan, labelUrl, useScanToken } from '../lib/labels';
import { qrSvg } from '../lib/qrSvg';
import { scanBurst } from '../components/ScanBurst';
import { isStandalone, openInSafari } from '../lib/print';
import type { ScanControls } from '../lib/scan';
import { at, byRound, InsightView, isMoveNight, NightMove, type WhereInfo, planText, span, startLabel, TodayPlanList, unitWord, type Insight, type Kind, type Material, type MatUnit, type Sitting, type Status, type TodayPlan } from './materials-common';
export { ActiveSittingBar, FinishDialog, InsightView, FinishExtras, at, span, startLabel, unitWord } from './materials-common';
export type { Active, Kind, Material, Sitting, Status, Unit } from './materials-common';
import { del, get, patch, post, put } from '../lib/api';
import { Dialog, Empty, Field, Segmented, Skeleton, useAction, useConfirm, useToast } from '../components/ui';
import { useSession } from '../lib/session';
import { TaskDialog } from '../components/tasks';
import { CameraCapture } from '../components/CameraCapture';
import { DateInput } from '../components/DateTimeInput';


type Draft = Partial<Material> & { kind: Kind; title: string; reserved_code?: string };

/** Just two states on screen: 미완료 (not started or in progress) and 완료 (finished, or put away). */
const isDone = (s: Status | undefined) => s === 'done' || s === 'filed';
type Done = 'todo' | 'done';
const STATUS: { value: Done; label: string }[] = [
  { value: 'todo', label: '미완료' },
  { value: 'done', label: '완료' },
];
export const statusLabel = (m: Pick<Material, 'kind' | 'status'>) => (isDone(m.status) ? '완료' : '미완료');
const KIND_LABEL: Record<Kind, string> = { print: '프린트', book: '책', other: '기타' };
const tracksMaterialPages = (m: Pick<Material, 'kind' | 'pages_total'>) => m.kind === 'book' || (m.kind === 'print' && (m.pages_total ?? 0) > 1);
function printFromWebsite(query: Record<string, string>) {
  if (!isStandalone()) { window.print(); return; }
  const url = new URL('/materials', window.location.origin);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  openInSafari(url.pathname + url.search);
}

/** Portable backup: export the current user's catalog without changing server data. */
function exportMaterialsCsv(items: Material[]) {
  const columns: [string, (item: Material) => unknown][] = [
    ['바코드', (m) => m.code], ['자료명', (m) => m.title], ['종류', (m) => KIND_LABEL[m.kind]],
    ['과목', (m) => m.subject], ['저자', (m) => m.author], ['ISBN', (m) => m.isbn],
    ['보관 위치', (m) => m.location], ['상태', (m) => statusLabel(m)],
    ['진도', (m) => m.pages_done], ['전체 분량', (m) => m.pages_total],
    ['자료함', (m) => m.folder_names?.join(' / ')], ['메모', (m) => m.note],
    ['등록일', (m) => m.created_at], ['수정일', (m) => m.updated_at],
  ];
  const quote = (value: unknown) => '"' + String(value ?? '').replace(/"/g, '""') + '"';
  const csv = '\uFEFF' + [columns.map(([label]) => quote(label)).join(','), ...items.map((item) => columns.map(([, read]) => quote(read(item))).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `INFOtype-자료함-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Labels always print on portrait A4 (the timetable and OMR sheets set landscape for themselves). */
const PORTRAIT_PAGE = '@media print { @page { size: A4 portrait; margin: 7mm; } }';

/** A barcode (Code 128) for a label, drawn by JsBarcode into an SVG. Loaded only when needed. */
function Barcode({ value, height = 44, width = 2, margin = 12, readinessKey, onReady, onError }: { value: string; height?: number; width?: number; margin?: number; readinessKey?: string; onReady?: (key: string) => void; onError?: (key: string) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const readyRef = useRef(onReady);
  const errorRef = useRef(onError);
  readyRef.current = onReady;
  errorRef.current = onError;
  useEffect(() => {
    let alive = true;
    void import('jsbarcode').then(({ default: JsBarcode }) => {
      if (!alive || !ref.current) return;
      JsBarcode(ref.current, value, { format: 'CODE128', height, width, margin, displayValue: false, background: '#ffffff', lineColor: '#000' });
      // Scales cleanly to any print size: bars stretch evenly to the box, never blurred.
      const svg = ref.current;
      if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${parseFloat(svg.getAttribute('width') || '0')} ${parseFloat(svg.getAttribute('height') || '0')}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('shape-rendering', 'crispEdges');
      if (readinessKey) readyRef.current?.(readinessKey);
    }).catch(() => {
      if (alive && readinessKey) errorRef.current?.(readinessKey);
    });
    return () => { alive = false; };
  }, [value, height, width, margin, readinessKey]);
  return <svg ref={ref} aria-label={`바코드 ${value}`} />;
}

/**
 * NFC sticker for this item: the sticker holds a web address that opens the quick-scan page on this item.
 * iPhone reads it by itself (XS and newer); writing needs an NFC app there. Android Chrome writes it from here.
 */
function NfcTag({ code }: { code: string }) {
  const run = useAction();
  const toast = useToast();

  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ['calendar-feed'], queryFn: () => get<{ url: string }>('/api/calendar/feed'), enabled: open, staleTime: 600_000 });
  const token = data?.url.match(/feed\/([^/.]+)\.ics/)?.[1];
  const url = token ? tagUrl(token, code) : '';
  if (!open) return <div className="field"><span>NFC 스티커</span><button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>NFC 스티커로 쓰기</button><small className="muted">바코드 대신 스티커에 폰을 대면 이 자료가 바로 열려요.</small></div>;
  return (
    <div className="field"><span>NFC 스티커</span>
      <div className="nfc-box">
        <code className="nfc-url">{url || '주소 만드는 중…'}</code>
        <div className="row-wrap">
          <button type="button" className="btn btn-sm" disabled={!url} onClick={async () => { try { await navigator.clipboard.writeText(url); toast('주소를 복사했어요.'); } catch { toast('복사하지 못했어요. 길게 눌러 복사해 주세요.', 'error'); } }}>주소 복사</button>
          {webNfc && <button type="button" className="btn btn-sm btn-primary" disabled={!url} onClick={() => void run(() => writeTag(url), '스티커에 썼어요. 이제 폰을 대면 열려요.')}>이 폰으로 스티커에 쓰기</button>}
        </div>
        {!webNfc && (
          <ol className="nfc-steps small">
            <li>App Store에서 <b>NFC Tools</b>(무료)를 받아요.</li>
            <li>쓰기 → 레코드 추가 → <b>URL</b> → 위 주소를 붙여 넣어요.</li>
            <li>쓰기를 누르고 아이폰 윗부분을 스티커에 대요.</li>
            <li>다 되면 스티커에 폰을 대고 뜨는 알림을 누르면 이 자료가 열려요. 카메라를 켜 둔 동안에는 안 읽혀요.</li>
          </ol>
        )}
        <small className="muted">NTAG213 같은 일반 NFC 스티커면 돼요. 책 표지 안쪽에 붙이면 안 보여요. 캘린더 구독 주소를 바꾸면 스티커도 다시 써야 해요.</small>
      </div>
    </div>
  );
}

/** Tasks tied to this book (분량 나누기 or made by hand): what is coming, and making more. */
function LinkedTasks({ m }: { m: Material }) {
  const qc = useQueryClient();
  const run = useAction();
  const [splitting, setSplitting] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [selected, setSelected] = useState<Record<string, { from: string; to: string }>>({});
  const { data } = useQuery({
    queryKey: ['material-tasks', m.id],
    queryFn: () => get<{ id: string; title: string; due_date: string; completed: boolean; material_page_from: number | null; material_page_to: number | null }[]>(`/api/materials/${m.id}/tasks`),
  });
  const { data: available, refetch: refreshAvailable, isLoading: loadingAvailable } = useQuery({
    queryKey: ['available-material-tasks', m.id],
    queryFn: async () => (await get<{ id: string; title: string; due_date: string; completed: boolean; start_time?: string | null; all_day?: boolean }[]>(`/api/materials/${m.id}/available-tasks`)).filter((task) => !task.completed),
    enabled: assignOpen,
  });
  const open = (data ?? []).filter((t) => !t.completed);
  const done = (data ?? []).length - open.length;
  const selectedIds = Object.keys(selected);
  const validAssignments = selectedIds
    .map((task_id) => ({ task_id, page_from: Number(selected[task_id].from), page_to: Number(selected[task_id].to) }))
    .filter((x) => selected[x.task_id].from.trim() !== '' && selected[x.task_id].to.trim() !== '' &&
      Number.isInteger(x.page_from) && Number.isInteger(x.page_to) && x.page_from >= 0 && x.page_to >= x.page_from);
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const invalidateLinks = () => {
    for (const key of ['material-tasks', 'available-material-tasks', 'tasks', 'materials', 'materials-today']) {
      void qc.invalidateQueries({ queryKey: [key] });
    }
  };
  return (
    <div className="field">
      <span>연결된 할 일 {data?.length ? <small className="muted">남은 {open.length} · 끝낸 {done}</small> : null}</span>
      {!!data?.length && (
        <ul className="mat-linked">
          {data.slice(0, 8).map((t) => (
            <li key={t.id}>
              <span>{t.title}</span>
              <small>{t.material_page_from != null && t.material_page_to != null ? `p.${t.material_page_from}–${t.material_page_to} · ` : ''}{md(t.due_date)}{t.completed ? ' · 완료' : ''}</small>
            </li>
          ))}
          {data.length > 8 && <li className="muted small">외 {data.length - 8}개</li>}
        </ul>
      )}
      {!data?.length && <small className="muted">기존 할 일을 연결하고 쪽수 범위를 정하면, 완료·스캔 진도가 서로 연동돼요.</small>}
      <div className="row-wrap">
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setCreatingTask(true)}>이 책에 할 일 추가</button>
        <button type="button" className="btn btn-sm" onClick={async () => {
          const r = await run(() => post<{ linked: number }>(`/api/materials/${m.id}/link-tasks`, {}));
          if (r) { run(async () => r, r.linked ? `이름으로 할 일 ${r.linked}개를 연결했어요.` : '이름이 같은 새 할 일이 없어요.'); invalidateLinks(); }
        }}>이름 같은 할 일 연결</button>
        <button type="button" className={`btn btn-sm ${assignOpen ? 'btn-primary' : ''}`} onClick={() => {
          setAssignOpen((v) => !v);
          if (!assignOpen) void refreshAvailable();
        }}>기존 할 일 여러 개 연결</button>
        <button type="button" className="btn btn-sm" onClick={() => setSplitting(true)}>분량 나눠 할 일 만들기</button>
      </div>
      {assignOpen && (
        <div className="mat-task-assign">
          <div className="between">
            <b>기존 일정·할 일 선택</b>
            <small className="muted">다른 책에 연결된 항목도 추가 연결 가능</small>
          </div>
          {loadingAvailable ? <Skeleton h={72} /> : !available?.length ? (
            <p className="small muted">연결할 수 있는 미완료 일정이나 할 일이 없어요.</p>
          ) : (
            <div className="mat-task-candidates">
              {available.map((t) => {
                const choice = selected[t.id];
                return (
                  <div key={t.id} className="mat-task-candidate">
                    <label className="check small">
                      <input type="checkbox" checked={Boolean(choice)} onChange={(e) => {
                        setSelected((old) => {
                          if (!e.target.checked) {
                            const next = { ...old };
                            delete next[t.id];
                            return next;
                          }
                          return { ...old, [t.id]: old[t.id] ?? { from: String((m.pages_done ?? 0) + 1), to: '' } };
                        });
                      }} />
                      <span>{t.title}<small className="muted" style={{ display: 'block' }}>{md(t.due_date)}{t.all_day ? ' · 종일' : t.start_time ? ` · ${t.start_time}` : ''}{t.completed ? ' · 이미 완료' : ''}</small></span>
                    </label>
                    {choice && (
                      <div className="mat-task-range">
                        <input className="input" type="number" min={0} max={5000} value={choice.from} aria-label={`${t.title} 시작 쪽`} placeholder="시작 쪽" onChange={(e) => setSelected((old) => ({ ...old, [t.id]: { ...old[t.id], from: e.target.value } }))} />
                        <span>–</span>
                        <input className="input" type="number" min={0} max={5000} value={choice.to} aria-label={`${t.title} 끝 쪽`} placeholder="끝 쪽" onChange={(e) => setSelected((old) => ({ ...old, [t.id]: { ...old[t.id], to: e.target.value } }))} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="row-wrap">
            <button type="button" className="btn btn-sm btn-primary" disabled={!validAssignments.length || validAssignments.length !== selectedIds.length} onClick={async () => {
              const result = await run(() => post<{ linked: number; updatedProgress: number }>(`/api/materials/${m.id}/assign-tasks`, { assignments: validAssignments }));
              if (result) {
                run(async () => result, `할 일 ${result.linked}개를 쪽수 범위와 함께 연결했어요.`);
                setSelected({});
                setAssignOpen(false);
                invalidateLinks();
              }
            }}>선택한 {selectedIds.length}개 연결</button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setSelected({}); setAssignOpen(false); }}>닫기</button>
          </div>
          {selectedIds.length > 0 && validAssignments.length !== selectedIds.length && <small className="danger-text">선택한 모든 할 일의 시작 쪽과 끝 쪽을 올바르게 입력해 주세요.</small>}
        </div>
      )}
      {splitting && <SplitDialog onClose={() => { setSplitting(false); invalidateLinks(); }} initial={{ material: m }} />}
      {creatingTask && <TaskDialog preset={{ title: `${m.title} 공부`, category: m.subject || '공부', material_id: m.id, material_page_from: null, material_page_to: null }} onClose={() => { setCreatingTask(false); invalidateLinks(); }} />}
    </div>
  );
}

/** Tie a book to a test: its range (up to which page) is finished by the day before the test. */
function ExamLink({ d, set }: { d: Draft; set: <K extends keyof Draft>(k: K, v: Draft[K]) => void }) {
  const { data: tests } = useQuery({ queryKey: ['assessments'], queryFn: () => get<{ id: string; title: string; subject: string; deadline: string | null; status: string }[]>('/api/assessments'), staleTime: 60_000 });
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const upcoming = (tests ?? []).filter((t) => t.deadline && t.deadline >= today && t.status !== 'submitted').sort((a, b) => (a.deadline ?? '').localeCompare(b.deadline ?? ''));
  const chosen = upcoming.find((t) => t.id === d.exam_id) ?? (tests ?? []).find((t) => t.id === d.exam_id);
  return (
    <div className="field"><span>시험 범위로 하기</span>
      <select className="input" value={d.exam_id ?? ''} onChange={(e) => set('exam_id', e.target.value || null)}>
        <option value="">연결 안 함</option>
        {chosen && !upcoming.includes(chosen) && <option value={chosen.id}>{chosen.title}</option>}
        {upcoming.map((t) => <option key={t.id} value={t.id}>{t.deadline?.slice(5).replace('-', '/')} {t.subject ? `${t.subject} ` : ''}{t.title}</option>)}
      </select>
      {d.exam_id && (
        <div className="row" style={{ alignItems: 'center' }}>
          <span className="small">범위 끝</span>
          <input className="input" style={{ maxWidth: 120 }} type="number" min={0} inputMode="numeric" value={d.range_end ?? ''} placeholder={String(d.pages_total ?? '')} onChange={(e) => set('range_end', e.target.value === '' ? null : Number(e.target.value))} />
          <span className="small muted">{unitWord(d)}까지 · {chosen?.deadline ? `${Number(chosen.deadline.slice(5, 7))}/${Number(chosen.deadline.slice(8, 10)) } 시험 전날까지 끝내요` : ''}</span>
        </div>
      )}
      {!d.exam_id && <small className="muted">시험을 고르면 그 날 전날까지 범위를 나눠서 하루 분량을 알려 줘요.</small>}
    </div>
  );
}

/** One item's days as a 잔디 calendar (last 20 weeks): darker = more pages that day. */
function DaysCalendar({ materialId, unit }: { materialId: string; unit: string }) {
  const { data } = useQuery({ queryKey: ['material-days', materialId], queryFn: () => get<{ date: string; minutes: number; pages: number }[]>(`/api/materials/${materialId}/days`) });
  if (!data?.length) return null;
  const by = new Map(data.map((x) => [x.date, x]));
  const today = new Date(Date.now() + 9 * 3600_000);
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - 7 * 19 - today.getUTCDay());
  const cells = Array.from({ length: 7 * 20 }, (_, i) => { const x = new Date(start); x.setUTCDate(start.getUTCDate() + i); return x.toISOString().slice(0, 10); });
  const max = Math.max(1, ...data.map((x) => x.pages || x.minutes / 10));
  const total = data.reduce((a, x) => ({ m: a.m + x.minutes, p: a.p + x.pages }), { m: 0, p: 0 });
  const todayStr = today.toISOString().slice(0, 10);
  return (
    <div className="field"><span>기록 <small className="muted">{data.length}일 · {total.p}{unit} · {total.m >= 60 ? `${Math.round(total.m / 6) / 10}시간` : `${total.m}분`}</small></span>
      <div className="mat-days" role="img" aria-label={`${data.length}일 공부한 기록`}>
        {cells.map((c) => {
          const x = by.get(c);
          const level = x ? Math.min(4, Math.max(1, Math.ceil(((x.pages || x.minutes / 10) / max) * 4))) : 0;
          return <i key={c} className={`l${level}${c > todayStr ? ' future' : ''}`} title={x ? `${c} · ${x.pages}${unit} · ${x.minutes}분` : c} />;
        })}
      </div>
    </div>
  );
}

/** 단원 (chapters) to tick off: paste a table of contents, one per line. */
function UnitsEditor({ materialId }: { materialId: string }) {
  const qc = useQueryClient();
  const run = useAction();
  const { data: units } = useQuery({ queryKey: ['material-units', materialId], queryFn: () => get<MatUnit[]>(`/api/materials/${materialId}/units`) });
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const refresh = () => { for (const k of ['material-units', 'materials-today', 'material-insight']) void qc.invalidateQueries({ queryKey: [k] }); };
  const done = (units ?? []).filter((u) => u.done).length;
  return (
    <div className="field"><span>단원 {units?.length ? <small className="muted">{done}/{units.length}</small> : null}</span>
      {!!units?.length && (
        <ul className="mat-units">
          {units.map((u) => (
            <li key={u.id} className={u.done ? 'done' : ''}>
              <label className="check"><input type="checkbox" checked={u.done} onChange={async () => { if (await run(() => patch(`/api/materials/units/${u.id}`, { done: !u.done }))) refresh(); }} /> <span>{u.title}</span></label>
              <button type="button" className="icon-btn" aria-label={`${u.title} 지우기`} onClick={async () => { if (await run(() => del(`/api/materials/units/${u.id}`))) refresh(); }}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <div className="stack">
          <textarea className="textarea" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={'한 줄에 하나씩 (목차를 붙여 넣어도 돼요)\n1. 수와 연산\n2. 문자와 식'} autoFocus={!isTouch} />
          <div className="row">
            <button type="button" className="btn btn-sm btn-primary" disabled={!text.trim()} onClick={async () => {
              const titles = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 200);
              if (await run(() => post(`/api/materials/${materialId}/units`, { titles }), `단원 ${titles.length}개를 넣었어요.`)) { setText(''); setAdding(false); refresh(); }
            }}>넣기</button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAdding(false)}>취소</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn btn-sm" onClick={() => setAdding(true)}>+ 단원 추가</button>
      )}
    </div>
  );
}

/** 회독: how many times through this book, and starting the next pass from the beginning. */
function PassRow({ m, onDone }: { m: Material; onDone: () => void }) {
  const run = useAction();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const pass = m.pass_no ?? 1;
  return (
    <div className="field"><span>회독</span>
      <div className="row-wrap" style={{ alignItems: 'center' }}>
        <b>{pass}회독 중</b>
        <button type="button" className="btn btn-sm" onClick={async () => {
          if (!(await confirm({ title: `${pass + 1}회독을 시작할까요?`, body: '처음 쪽부터 다시 세고, 단원 체크도 비워요. 지난 기록은 남아요.', confirm: `${pass + 1}회독 시작` }))) return;
          if (await run(() => post(`/api/materials/${m.id}/next-pass`, {}), `${pass + 1}회독을 시작해요.`)) {
            for (const k of ['materials', 'materials-today', 'material-units']) void qc.invalidateQueries({ queryKey: [k] });
            onDone();
          }
        }}>{pass + 1}회독 시작</button>
      </div>
    </div>
  );
}

/** A QR code for a label: phones read it from any angle and much more reliably than a thin barcode. */
function Qr({ value, readinessKey, onReady, onError }: { value: string; readinessKey?: string; onReady?: (key: string) => void; onError?: (key: string) => void }) {
  const [svg, setSvg] = useState('');
  const readyRef = useRef(onReady);
  const errorRef = useRef(onError);
  readyRef.current = onReady;
  errorRef.current = onError;
  useEffect(() => {
    let alive = true;
    setSvg('');
    void qrSvg(value)
      .then((s) => {
        if (!alive) return;
        setSvg(s);
      })
      .catch(() => {
        if (alive && readinessKey) errorRef.current?.(readinessKey);
      });
    return () => { alive = false; };
  }, [value, readinessKey]);
  // Wait until React has committed the generated SVG before enabling print.
  useEffect(() => {
    if (svg && readinessKey) readyRef.current?.(readinessKey);
  }, [svg, readinessKey]);
  return <span className="label-qr" aria-label={`QR ${value}`} data-qr-ready={svg ? 'true' : 'false'} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** A cover photo shrunk to book proportions (cropped from the middle) as a small JPEG. */
async function coverJpeg(file: File): Promise<{ data: string; sig: string }> {
  const bmp = await createImageBitmap(file);
  try {
    const ratio = 1 / 1.4;
    let sw = bmp.width, sh = bmp.height;
    if (sw / sh > ratio) sw = Math.round(sh * ratio); else sh = Math.round(sw / ratio);
    const c = document.createElement('canvas');
    c.width = 480; c.height = 672;
    c.getContext('2d')!.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, 0, 0, c.width, c.height);
    return { data: c.toDataURL('image/jpeg', 0.82), sig: coverSig(c, 0, 0, c.width, c.height) };
  } finally { bmp.close(); }
}

/** Hue picked from the name, so a book keeps its colour everywhere. */
function hueOf(text: string) {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}

/** A plain designed cover for a book without a picture (or whose picture would not load). */
function BlankCover({ m, large }: { m: Pick<Material, 'title' | 'subject'>; large?: boolean }) {
  const hue = hueOf(m.title || m.subject || '책');
  return (
    <span className={`book-blank${large ? ' lg' : ''}`} style={{ '--h': hue } as React.CSSProperties} aria-hidden>
      <i />
      <b>{m.title || '책'}</b>
      <small>{m.subject || '교재'}</small>
    </span>
  );
}

/** Book cover, or the designed blank one; printouts get the sheet icon. */
export function MatThumb({ m, large }: { m: Pick<Material, 'kind' | 'title' | 'subject' | 'cover_url'>; large?: boolean }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [m.cover_url]);
  if (m.kind !== 'book') return <span className={`mat-icon k-${m.kind}`}><FileText size={large ? 22 : 18} /></span>;
  if (!m.cover_url || broken) return <BlankCover m={m} large={large} />;
  return (
    <img
      className={`mat-cover${large ? ' lg' : ''}`}
      src={m.cover_url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      // Some services answer with a 1×1 or "no image" placeholder instead of an error.
      onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth < 20 || i.naturalHeight < 20) setBroken(true); }}
    />
  );
}

/**
 * 자료함 — every printout and book gets its own barcode label (P-0001, B-0001 …).
 * Stick the label on, scan it later with the phone camera to find the item, see where it is kept and mark its progress.
 * Books can be added by scanning the ISBN barcode on the back cover.
 */
export default function Materials() {
  const { data, isLoading, refetch } = useQuery({ queryKey: ['materials'], queryFn: () => get<Material[]>('/api/materials') });
  const { data: todayPlan } = useQuery({ queryKey: ['materials-today'], queryFn: () => get<TodayPlan>('/api/materials/today') });
  const planById = useMemo(() => new Map((todayPlan?.items ?? []).map((x) => [x.id, x.plan])), [todayPlan]);
  const [activeTab, setActiveTab] = useState<'all' | 'print' | 'book' | 'folders'>('all');
  const [status, setStatus] = useState<'all' | Done>('all');
  const [q, setQ] = useState('');
  const [grid, setGrid] = useState(() => { try { return localStorage.getItem('mat.grid') !== '0'; } catch { return true; } });
  const [editing, setEditing] = useState<Draft | null>(null);
  const [scanning, setScanning] = useState(false);
  const [labels, setLabels] = useState<Material[] | null>(null);
  const [labelsInitialSize, setLabelsInitialSize] = useState<'normal' | 'small' | 'qr' | undefined>();
  const [poolInitialCodes, setPoolInitialCodes] = useState<string[] | undefined>();
  const [labelPoolOpen, setLabelPoolOpen] = useState(false);

  const [folderPrintIds, setFolderPrintIds] = useState<string[]>([]);
  const [unknownCode, setUnknownCode] = useState<string | null>(null);
  const [initialFolderId, setInitialFolderId] = useState('');
  const [starting, setStarting] = useState<{ item: Material; viaCamera: boolean } | null>(null);
  const [scannedFolder, setScannedFolder] = useState<MaterialFolder | null>(null);
  const toast = useToast();
  const recodedLegacyWorksheets = useRef(false);
  // Tools that live in 설정 › 자료·시간표 open here through ?open=.
  const [params, setParams] = useSearchParams();
  const openTool = params.get('open');
  const webPrint = params.get('web-print');
  useEffect(() => {
    if ((!openTool && !webPrint) || !data) return;
    if (openTool === 'labels') setLabels(data.slice(0, 60));
    if (openTool === 'pool') setLabelPoolOpen(true);
    if (openTool === 'folders') setActiveTab('folders');
    if (webPrint === 'folders') { setFolderPrintIds((params.get('ids') ?? '').split(',').filter(Boolean)); setActiveTab('folders'); }
    if (openTool === 'csv') exportMaterialsCsv(data);
    if (webPrint === 'materials') {
      const ids = (params.get('ids') ?? '').split(',').filter(Boolean);
      const chosen = data.filter((item) => ids.includes(item.id));
      if (chosen.length) { setLabels(chosen); const size = params.get('size'); setLabelsInitialSize(size === 'small' || size === 'qr' ? size : 'normal'); }
    }
    if (webPrint === 'pool') {
      const codes = (params.get('codes') ?? '').split(',').filter(Boolean);
      if (codes.length) setPoolInitialCodes(codes);
      setLabelPoolOpen(true);
    }
    setParams((p) => { p.delete('open'); p.delete('web-print'); p.delete('ids'); p.delete('size'); p.delete('codes'); return p; }, { replace: true });
  }, [openTool, webPrint, data, params, setParams]);

  // A scanned loose label opens registration; a folder label opens that physical file's contents.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('label') || '';
    const folderId = params.get('folder') || '';
    let consumed = false;
    if (/^(?:[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-){2}[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/.test(code) || /^I-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{7}$/.test(code)) {
      setEditing({ kind: 'other', title: '', reserved_code: code });
      params.delete('label');
      consumed = true;
    }
    if (/^[0-9a-f-]{36}$/i.test(folderId)) {
      setInitialFolderId(folderId);
      setActiveTab('folders');
      params.delete('folder');
      consumed = true;
    }
    if (consumed) {
      const query = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (query ? '?' + query : '') + window.location.hash);
    }
  }, []);

  useEffect(() => {
    if (!data || recodedLegacyWorksheets.current) return;
    recodedLegacyWorksheets.current = true;
    if (!data.some((item) => item.kind === 'print' && /^P-[0-9]+$/.test(item.code))) return;
    void post<{ updated: number }>('/api/materials/randomize-worksheet-codes', {})
      .then(async (result) => {
        if (result.updated > 0) {
          await refetch();
          toast(`기존 학습지 ${result.updated}개의 번호를 무작위로 바꿨어요. 이전 번호로도 계속 찾을 수 있어요.`);
        }
      })
      .catch((error) => toast(`학습지 번호 변경 실패: ${(error as Error).message}`, 'error'));
  }, [data, refetch, toast]);

  const list = useMemo(() => {
    const words = q.trim().toLowerCase();
    return (data ?? []).filter((m) => (activeTab === 'all' || activeTab === 'folders' || m.kind === activeTab) && (status === 'all' || (status === 'done') === isDone(m.status))
      && (!words || [m.code, m.title, m.subject, m.author, m.location, m.isbn, m.page_text ?? '', ...(m.alt_codes ?? []), ...(m.folder_names ?? [])].some((v) => v.toLowerCase().includes(words))))
      // Not finished first, then the ones touched most recently.
      .sort((a, b) => Number(isDone(a.status)) - Number(isDone(b.status)) || (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at));
  }, [data, activeTab, status, q]);

  // 밤 11시~새벽 1시: 찍으면 먼저 어디로 옮길지 물어요.
  const [nightMove, setNightMove] = useState<{ code: string; info: WhereInfo; places: string[] } | null>(null);
  async function onScanned(code: string, viaCamera: boolean, skipNight = false) {
    if (!skipNight && isMoveNight()) {
      const info = await get<WhereInfo>(`/api/materials/where/${encodeURIComponent(code)}`).catch(() => null);
      if (info) {
        const places = await get<string[]>('/api/materials/places').catch(() => ['가방', '스카 사물함']);
        setNightMove({ code, info, places });
        setScanning(false);
        return;
      }
    }
    // Keep the bright camera preview visible while the scanned code is being looked up.
    // A label deliberately assigned to an L-file must open the folder first,
    // even when its older B-/P- code also exists on a material record.
    const folder = await get<MaterialFolder>('/api/materials/folders/lookup/' + encodeURIComponent(code)).catch(() => null);
    if (folder) {
      setScanning(false);
      setScannedFolder(folder);
      return;
    }
    try {
      const found = await get<Material>(`/api/materials/lookup/${encodeURIComponent(code)}`);
      setScanning(false);
      setStarting({ item: found, viaCamera });
    } catch {
      // A code nobody owns yet: add it as something new, or hang it on a book already in the list.
      setScanning(false);
      if (data?.length) setUnknownCode(code);
      else await addFromCode(code);
    }
  }

  async function addFromCode(code: string) {
    if (/^(?:[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-){2}[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/.test(code) || /^I-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{7}$/.test(code)) {
      setEditing({ kind: 'other', title: '', reserved_code: code });
      return;
    }
    const isbn = code.replace(/[^0-9X]/gi, '');
    if (/^(97[89]\d{10}|\d{9}[\dX])$/i.test(isbn)) {
      const info = await get<Partial<Material>>(`/api/materials/isbn/${isbn}`).catch(() => ({ isbn } as Partial<Material>));
      setEditing({ kind: 'book', title: info.title ?? '', ...info });
    } else setEditing({ kind: 'other', title: '', alt_codes: [code] });
  }

  const counts = useMemo(() => Object.fromEntries(STATUS.map((s) => [s.value, (data ?? []).filter((m) => (activeTab === 'all' || activeTab === 'folders' || m.kind === activeTab) && (s.value === 'done') === isDone(m.status)).length])), [data, activeTab]);


  return (
    <div className="page page-narrow materials-page">
      <div className="page-head materials-hero">
        <div className="materials-hero-copy">
          <h1>자료함</h1>
        </div>
        <div className="page-actions materials-actions">
          <button className="btn btn-primary materials-scan-button" onClick={() => setScanning(true)}><Camera /> 찍기</button>
          <Link className="btn" to="/scan?pad=1"><Tablet /> 패드에서 공부하기</Link>
          <button className="btn" onClick={() => setEditing({ kind: 'print', title: '' })}><FileText /> 프린트 추가</button>
          <button className="btn" onClick={() => setEditing({ kind: 'book', title: '' })}><BookOpen /> 책 추가</button>
          <button className="btn" onClick={() => setEditing({ kind: 'other', title: '' })}><FileText /> 기타 자료 추가</button>
        </div>
      </div>

      {!!todayPlan?.items.length && (
        <section className="panel panel-flush" style={{ marginBottom: 14 }}>
          <div className="panel-head"><h2>오늘 할 분량</h2></div>
          <TodayPlanList data={todayPlan} onOpen={(id) => { const m = data?.find((x) => x.id === id); if (m) setEditing(m); }} />
        </section>
      )}

      <Segmented<'all' | 'print' | 'book' | 'folders'> label="자료함" value={activeTab} onChange={setActiveTab} options={[{ value: 'all', label: '전체' }, { value: 'print', label: '프린트' }, { value: 'book', label: '책' }, { value: 'folders', label: 'L자파일' }]} />
      {activeTab === 'folders' ? <MaterialFoldersDialog materials={data ?? []} initialFolderId={initialFolderId} printIds={folderPrintIds} onClose={() => { setActiveTab('all'); setInitialFolderId(''); setFolderPrintIds([]); }} /> : <>
      <div className="row-wrap" style={{ margin: '10px 0' }}>
        <SearchField className="g-search grow" value={q} onValueChange={setQ} placeholder="이름, 과목, 코드, 위치, 첫 장 글자로 찾기" aria-label="자료 찾기" />
        <button type="button" className="icon-btn" aria-label={grid ? '목록으로 보기' : '표지로 보기'} onClick={() => { const v = !grid; setGrid(v); try { localStorage.setItem('mat.grid', v ? '1' : '0'); } catch { /* private mode */ } }}>{grid ? <List /> : <LayoutGrid />}</button>
      </div>
      <div className="mat-chips">
        <button className={status === 'all' ? 'on' : ''} onClick={() => setStatus('all')}>전부</button>
        {STATUS.map((s) => <button key={s.value} className={status === s.value ? 'on' : ''} onClick={() => setStatus(s.value)}>{s.label} {counts[s.value] || 0}</button>)}
      </div>


      <section className="panel panel-flush">
        {isLoading ? <div className="panel-pad"><Skeleton h={160} /></div> : !list.length ? (
          <Empty icon={<ScanLine />} title={data?.length ? '찾는 자료가 없어요' : '아직 자료가 없어요'}>
            {data?.length ? '검색어나 상태를 바꿔 보세요.' : '프린트나 책을 추가하면 바코드 라벨이 만들어져요. 라벨을 인쇄해 붙여 두세요.'}
          </Empty>
        ) : (
          <div className={`mat-list${grid ? ' is-grid' : ''}`}>
            {list.map((m) => (
              <button key={m.id} className="mat-row" onClick={() => setEditing(m)}>
                <MatThumb m={m} />
                <span className="mat-main">
                  <b>{m.title}{(m.pass_no ?? 1) > 1 && <span className="mat-pass">{m.pass_no}회독</span>}</b>
                  {planById.get(m.id) && !isDone(m.status) && <span className="mat-plan-line">{planText(planById.get(m.id))}</span>}
                  <small>{[m.subject, tracksMaterialPages(m) && (m.pages_done || m.pages_total) ? `${at(m, m.pages_done)}${m.pages_total ? ` / ${m.pages_total}${unitWord(m)}` : ''}` : '', m.location].filter(Boolean).join(' · ')}</small>
                  {!!m.folder_names?.length && <small className="mat-folder-memberships"><FolderOpen size={12} /> {m.folder_names.join(' · ')}</small>}
                  {tracksMaterialPages(m) && m.pages_total ? <span className="mat-progress"><i style={{ width: `${Math.min(100, Math.round(((m.pages_done ?? 0) / m.pages_total) * 100))}%` }} /></span> : null}
                </span>
                <span className="mat-side">
                  <code>{m.code}</code>
                  <span className={`mat-status s-${isDone(m.status) ? 'done' : 'todo'}`}>{statusLabel(m)}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      </>}
      {editing && <MaterialDialog draft={editing} onClose={() => { setEditing(null); void refetch(); }} onPrint={(m) => { setLabels([m]); setLabelsInitialSize(undefined); }} />}
      {scanning && <ScanDialog onClose={() => setScanning(false)} onCode={onScanned} />}
      {nightMove && (
        <Dialog title="어디로 옮길까요?" onClose={() => setNightMove(null)}>
          <NightMove info={nightMove.info} places={nightMove.places}
            onMove={async (place) => {
              const r = await post<WhereInfo>('/api/materials/move', { code: nightMove.code, location: place }).catch((e: Error) => { toast(e.message, 'error'); return null; });
              if (r) { scanBurst(`${r.name} → ${place}`, place === '가방' ? 'pack' : 'done'); setNightMove(null); void refetch(); }
            }}
            onSkip={() => { const c = nightMove.code; setNightMove(null); void onScanned(c, true, true); }} />
        </Dialog>
      )}
      {labels && <LabelsDialog items={labels} initialSize={labelsInitialSize} onClose={() => { setLabels(null); setLabelsInitialSize(undefined); }} />}
      {labelPoolOpen && <LabelPoolDialog initialCodes={poolInitialCodes} onClose={() => { setLabelPoolOpen(false); setPoolInitialCodes(undefined); }} />}
      {unknownCode && <LinkCodeDialog code={unknownCode} items={data ?? []} onNew={() => { const c = unknownCode; setUnknownCode(null); void addFromCode(c); }} onClose={() => setUnknownCode(null)} onLinked={(m) => { setUnknownCode(null); void refetch(); setEditing(m); }} />}
      
      {starting && <StartDialog item={starting.item} viaCamera={starting.viaCamera} onClose={() => setStarting(null)} onEdit={() => { setEditing(starting.item); setStarting(null); }} />}
      {scannedFolder && <FolderScanDialog folder={scannedFolder} onClose={() => setScannedFolder(null)} onOpenItem={(item) => { setScannedFolder(null); setStarting({ item, viaCamera: false }); }} />}
    </div>
  );
}

type MaterialLoan = { id: string; borrower: string; lent_at: string; due_at: string | null; returned_at: string | null; note: string };

/** Keep lending history separate from the catalog item so a return never removes the item. */
function MaterialLoanPanel({ material }: { material: Material }) {
  const qc = useQueryClient();
  const run = useAction();
  const [borrower, setBorrower] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [note, setNote] = useState('');
  const [legacyClosed, setLegacyClosed] = useState(false);
  const { data: loans, refetch } = useQuery({
    queryKey: ['material-loans', material.id],
    queryFn: () => get<MaterialLoan[]>(`/api/materials/${material.id}/loans`),
  });
  const active = (loans ?? []).find((loan) => !loan.returned_at);
  const refresh = () => {
    void refetch();
    void qc.invalidateQueries({ queryKey: ['materials'] });
  };
  return (
    <div className="field mat-loan-panel">
      <span>대여·반납 기록</span>
      {active ? (
        <div className="stack-sm">
          <b>대여 중 · {active.borrower}</b>
          <small className="muted">{active.due_at ? `반납 예정 ${active.due_at}` : '반납 예정일 미지정'} · 대여 ${new Date(active.lent_at).toLocaleDateString('ko-KR')}</small>
          {active.note && <small>{active.note}</small>}
          <button type="button" className="btn btn-sm btn-primary" onClick={async () => {
            if (await run(() => post(`/api/materials/${material.id}/loans/return`, {}), '반납 처리했어요.')) refresh();
          }}>반납 처리</button>
        </div>
      ) : material.lent_to && !legacyClosed ? (
        <div className="stack-sm">
          <small className="muted">이전 버전에서 저장한 대여자: {material.lent_to}. 기존 정보는 그대로 보존했어요.</small>
          <button type="button" className="btn btn-sm" onClick={async () => {
            if (await run(() => post(`/api/materials/${material.id}/loans/legacy-return`, {}), '이전 대여 정보를 반납 완료 이력으로 옮겼어요.')) { setLegacyClosed(true); refresh(); }
          }}>이전 대여 반납 완료 처리</button>
        </div>
      ) : (
        <div className="stack-sm">
          <div className="grid-2">
            <Field label="빌려 간 사람"><input className="input" value={borrower} onChange={(e) => setBorrower(e.target.value)} maxLength={80} placeholder="이름" /></Field>
            <Field label="반납 예정일"><DateInput className="input" value={dueAt} onChange={(e) => setDueAt(e.target.value)} /></Field>
          </div>
          <Field label="대여 메모"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="선택 사항" /></Field>
          <button type="button" className="btn btn-sm" disabled={!borrower.trim()} onClick={async () => {
            const result = await run(() => post(`/api/materials/${material.id}/loans`, { borrower: borrower.trim(), due_at: dueAt || null, note }), '대여 기록을 저장했어요.');
            if (result) { setBorrower(''); setDueAt(''); setNote(''); refresh(); }
          }}>대여 등록</button>
        </div>
      )}
      {!!loans?.length && (
        <details className="mat-loan-history">
          <summary className="small">지난 대여 기록 {loans.length}건</summary>
          <ul className="mat-linked">
            {loans.map((loan) => <li key={loan.id}>
              <span>{loan.borrower}{loan.returned_at ? ' · 반납 완료' : ' · 대여 중'}</span>
              <small>{new Date(loan.lent_at).toLocaleDateString('ko-KR')}{loan.due_at ? ` → ${loan.due_at}` : ''}{loan.returned_at ? ` · ${new Date(loan.returned_at).toLocaleDateString('ko-KR')} 반납` : ''}</small>
            </li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

function MaterialDialog({ draft, onClose, onPrint }: { draft: Draft; onClose: () => void; onPrint: (m: Material) => void }) {
  const run = useAction();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>({ subject: '', location: '', status: 'new', note: '', isbn: '', author: '', publisher: '', lent_to: '', ...draft });
  const [worksheetPages, setWorksheetPages] = useState(Boolean(draft.pages_total && draft.pages_total > 1));
  const [scanIsbn, setScanIsbn] = useState(false);
  const [scanAlt, setScanAlt] = useState(false);
  const saved = Boolean(draft.id);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  async function fillFromIsbn(isbn = d.isbn ?? '') {
    const info = await run(() => get<Partial<Material> & { source?: string }>(`/api/materials/isbn/${encodeURIComponent(isbn)}`));
    if (info) {
      const { source, ...rest } = info;
      setD((x) => ({ ...x, ...rest, title: rest.title || x.title }));
      if (source) toast(`${source}에서 책 정보를 가져왔어요.`);
    }
  }

  // A cover photo taken here waits as a small JPEG until the book is saved.
  const [coverPhoto, setCoverPhoto] = useState<string | null>(null);
  const [coverCameraOpen, setCoverCameraOpen] = useState(false);
  // A cover photo from before fingerprints existed: make one now (quietly), so the camera can find this book.
  useEffect(() => {
    if (!draft.id || draft.cover_sig || !draft.cover_url?.startsWith('/api/materials/')) return;
    const img = new Image();
    img.onload = () => { try { const sig = coverSig(img, 0, 0, img.naturalWidth, img.naturalHeight); void patch(`/api/materials/${draft.id}`, { cover_sig: sig }).then(() => setD((x) => ({ ...x, cover_sig: sig }))).catch(() => undefined); } catch { /* ignore */ } };
    img.src = draft.cover_url;
  }, [draft.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(e: FormEvent) {
    e.preventDefault();
    const body = { ...d, pages_total: d.kind === 'print' && !worksheetPages ? null : d.pages_total ? Number(d.pages_total) : null, pages_done: d.kind === 'print' && !worksheetPages ? null : d.pages_done != null && d.pages_done !== ('' as unknown) ? Number(d.pages_done) : null };
    const row = await run(async () => {
      const r = await (saved ? patch<Material>(`/api/materials/${draft.id}`, body) : post<Material>('/api/materials', body));
      return coverPhoto ? put<Material>(`/api/materials/${r.id}/cover`, { data: coverPhoto }) : r;
    }, saved ? '저장했어요.' : draft.reserved_code ? '미리 출력한 바코드에 자료를 연결했어요.' : '추가했어요. 라벨을 인쇄해 붙여 두세요.');
    if (row) {
      void qc.invalidateQueries({ queryKey: ['materials'] });
      if (!saved && !draft.reserved_code) onPrint(row);
      onClose();
    }
  }

  const isBook = d.kind === 'book';
  const tracksPages = isBook || (d.kind === 'print' && worksheetPages && Number(d.pages_total ?? 0) > 1);
  const visibleCode = saved ? draft.code : d.reserved_code;
  return (
    <Dialog title={saved ? `${draft.code} · ${KIND_LABEL[d.kind]}` : `${KIND_LABEL[d.kind]} 추가`} onClose={onClose} footer={
      <>
        {saved && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => {
          if (!(await confirm({ title: '자료를 지울까요?', body: '붙여 둔 라벨은 더 이상 찾을 수 없어요.', confirm: '삭제', danger: true }))) return;
          if (await run(() => del(`/api/materials/${draft.id}`), '삭제했어요.')) onClose();
        }}><Trash2 /> 삭제</button>}
        {saved && <button type="button" className="btn" onClick={() => onPrint(draft as Material)}><Printer /> 라벨</button>}
        <button className="btn btn-primary" form="mat-form">{saved ? '저장' : '추가'}</button>
      </>
    }>
      <form id="mat-form" className="stack" onSubmit={save}>
        {!saved && draft.reserved_code && (
          <div className="field"><span>이 바코드를 무엇에 붙였나요?</span>
            <div className="row-wrap">
              {([['book', '책'], ['print', '프린트'], ['other', '기타']] as const).map(([value, label]) => (
                <button type="button" key={value} className={'btn btn-sm' + (d.kind === value ? ' btn-primary' : '')} aria-pressed={d.kind === value} onClick={() => set('kind', value)}>{label}</button>
              ))}
            </div>
          </div>
        )}
        {isBook && (
          <div className="mat-cover-preview">
            <MatThumb m={{ kind: 'book', title: d.title, subject: d.subject ?? '', cover_url: coverPhoto ?? d.cover_url ?? '' }} large />
            <div className="mat-cover-actions">
              <button type="button" className="btn btn-sm" onClick={() => setCoverCameraOpen(true)}>
                <Camera /> 표지 찍기
              </button>
              {(coverPhoto || d.cover_url) && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setCoverPhoto(null); set('cover_url', ''); }}>표지 지우기</button>}
            </div>
          </div>
        )}
        {visibleCode && <div className="mat-barcode"><Barcode value={visibleCode} /><code>{visibleCode}</code></div>}
        {isBook && (
          <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
            <Field label="ISBN (책 뒤 바코드)" className="grow"><input className="input" inputMode="numeric" value={d.isbn ?? ''} onChange={(e) => set('isbn', e.target.value)} placeholder="9788967471234" /></Field>
            <button type="button" className="btn" onClick={() => setScanIsbn(true)}><ScanLine /> 찍기</button>
            <button type="button" className="btn" disabled={!(d.isbn ?? '').replace(/\D/g, '')} onClick={() => fillFromIsbn()}>정보 가져오기</button>
          </div>
        )}
        <Field label={isBook ? '책 이름' : d.kind === 'print' ? '프린트 이름' : '자료 이름'}><input className="input" value={d.title} onChange={(e) => set('title', e.target.value)} required maxLength={200} placeholder={isBook ? '쎈 수학 3-2' : d.kind === 'print' ? '수학 3단원 형성평가' : '수학 자료집'} /></Field>
        <div className="grid-2">
          <Field label="과목"><input className="input" value={d.subject ?? ''} onChange={(e) => set('subject', e.target.value)} maxLength={40} placeholder="수학" /></Field>
          <Field label="보관 위치"><LocationPicker value={d.location ?? ''} onChange={(v) => set('location', v)} includeLFile={d.kind === 'print'} /></Field>
        </div>
        {isBook && (
          <div className="grid-2">
            <Field label="지은이"><input className="input" value={d.author ?? ''} onChange={(e) => set('author', e.target.value)} maxLength={120} /></Field>
            <Field label="출판사"><input className="input" value={d.publisher ?? ''} onChange={(e) => set('publisher', e.target.value)} maxLength={120} /></Field>
          </div>
        )}
        {isBook && (
          <div className="field"><span>진도 세는 법</span>
            <div className="row-wrap">
              {([['page', '쪽수로'], ['round', '회차로']] as const).map(([v, l]) => {
                const on = (d.progress_unit ?? 'page') === v;
                return <button type="button" key={v} className={`btn btn-sm ${on ? 'btn-primary' : ''}`} aria-pressed={on} onClick={() => set('progress_unit', v)}>{l}</button>;
              })}
            </div>
            <small className="muted">모의고사처럼 1회, 2회로 푸는 책은 회차로 해 주세요.</small>
          </div>
        )}
        <div className="field"><span>상태</span>
          <div className="row-wrap">
            {STATUS.map((s) => {
              const on = (s.value === 'done') === isDone(d.status);
              return <button type="button" key={s.value} className={`btn btn-sm ${on ? 'btn-primary' : ''}`} aria-pressed={on} onClick={() => { if (!on) set('status', s.value === 'done' ? 'done' : (draft.status === 'doing' ? 'doing' : 'new')); }}>{s.label}</button>;
            })}
          </div>
        </div>
        {isBook && (
          <div className="grid-2">
            <Field label={byRound(d) ? '푼 회차' : '읽은 쪽'}><input className="input" type="number" min={0} value={d.pages_done ?? ''} onChange={(e) => set('pages_done', e.target.value === '' ? null : Number(e.target.value))} /></Field>
            <Field label={byRound(d) ? '전체 회차' : '전체 쪽'}><input className="input" type="number" min={0} value={d.pages_total ?? ''} onChange={(e) => set('pages_total', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          </div>
        )}
        {d.kind === 'print' && (
          <div className="field">
            <label className="check"><input type="checkbox" checked={worksheetPages} onChange={(e) => { setWorksheetPages(e.target.checked); if (!e.target.checked) setD((x) => ({ ...x, pages_total: null, pages_done: null })); }} /> 여러 쪽 학습지 진도 기록</label>
            {worksheetPages && (
              <div className="grid-2">
                {tracksPages && <Field label="공부한 쪽"><input className="input" type="number" min={0} value={d.pages_done ?? ''} onChange={(e) => set('pages_done', e.target.value === '' ? null : Number(e.target.value))} /></Field>}
                <Field label="전체 쪽"><input className="input" type="number" min={2} value={d.pages_total ?? ''} onChange={(e) => set('pages_total', e.target.value === '' ? null : Number(e.target.value))} /></Field>
              </div>
            )}
            <small className="muted">한 장짜리 학습지는 켜지 않아도 돼요. 여러 쪽일 때만 공부한 쪽과 진도를 기록해요.</small>
          </div>
        )}
        {isBook && <Field label="책 기본 제한시간 (분)"><input className="input" type="number" min={1} max={600} step={1} value={d.time_limit_minutes ?? ''} onChange={(e) => set('time_limit_minutes', e.target.value === '' ? null : Number(e.target.value))} /></Field>}
        <ExamLink d={d} set={set} />
        {!d.exam_id && <Field label="언제까지 끝낼까요?" hint={d.target_date ? (d.pages_total ? '남은 양을 오늘부터 그날까지 나눠 하루 분량을 알려 줘요. 못 한 날은 남은 날에 다시 나눠요.' : '전체 쪽(또는 회차)이나 단원을 넣어야 하루 분량을 계산해요.') : '정하면 하루에 얼마나 하면 되는지 알려 줘요.'}>
          <div className="row">
            <DateInput className="input grow" value={d.target_date ?? ''} onChange={(e) => set('target_date', e.target.value || null)} />
            {d.target_date && <button type="button" className="btn btn-sm btn-ghost" onClick={() => set('target_date', null)}>없음</button>}
          </div>
        </Field>}
        {saved && draft.code && <NfcTag code={draft.code} />}
        {saved && <LinkedTasks m={{ ...(draft as Material), ...d } as Material} />}
        {saved && <MaterialLoanPanel material={{ ...(draft as Material), ...d } as Material} />}
        {saved && isBook && <OmrButton id={draft.id!} title={d.title} block />}
        {saved && <DaysCalendar materialId={draft.id!} unit={unitWord(d)} />}
        {saved && <UnitsEditor materialId={draft.id!} />}
        {saved && isBook && <PassRow m={draft as Material} onDone={onClose} />}
        {isBook && (
          <div className="field"><span>추가 바코드</span>
            <div className="mat-alt">
              <button type="button" className="btn btn-sm" onClick={() => setScanAlt(true)}><QrCode /> 바코드 연결</button>
            </div>
            {!!d.alt_codes?.length && (
              <div className="row-wrap">{d.alt_codes.map((c) => (
                <span key={c} className="mat-code-chip">{c.length > 28 ? `${c.slice(0, 28)}…` : c}<button type="button" aria-label="연결 해제" onClick={() => set('alt_codes', d.alt_codes!.filter((x) => x !== c))}><X size={12} /></button></span>
              ))}</div>
            )}
          </div>
        )}
        <Field label="메모"><textarea className="textarea" rows={2} value={d.note ?? ''} onChange={(e) => set('note', e.target.value)} maxLength={2000} /></Field>
      </form>
      {scanAlt && <ScanDialog title={isBook ? '연결할 바코드 찍기' : '학습지에 이미 있는 QR·바코드 찍기'} onClose={() => setScanAlt(false)} onCode={(code: string) => {
        setScanAlt(false);
        code = codeFromScan(code);
        if (code === draft.code || d.isbn === code.replace(/[^0-9X]/gi, '')) { toast('이미 이 자료의 코드예요.'); return; }
        setD((x) => ({ ...x, alt_codes: [...new Set([...(x.alt_codes ?? []), code])].slice(0, 11) }));
        toast('연결했어요. 저장하면 이 코드로도 찾아요.');
      }} />}
      {scanIsbn && <ScanDialog title="책 뒤 ISBN 바코드 찍기" onClose={() => setScanIsbn(false)} onCode={(code: string) => { setScanIsbn(false); set('isbn', code); void fillFromIsbn(code); }} />}
    {coverCameraOpen && <CameraCapture title="책 표지 촬영" onClose={() => setCoverCameraOpen(false)} onCapture={(data: string) => {
      const blob = new Blob([Uint8Array.from(atob(data.split(',')[1] ?? ''), (ch) => ch.charCodeAt(0))], { type: 'image/jpeg' });
      const file = new File([blob], 'cover.jpg', { type: 'image/jpeg' });
      void coverJpeg(file).then((shot) => { setCoverPhoto(shot.data); set('cover_sig', shot.sig); }).catch(() => toast('사진을 처리하지 못했어요.', 'error'));
    }} />}
    </Dialog>
  );
}

/** A scanned code that belongs to nothing: register something new, or add it to a book that is already here. */
function LinkCodeDialog({ code, items, onNew, onClose, onLinked }: { code: string; items: Material[]; onNew: () => void; onClose: () => void; onLinked: (m: Material) => void }) {
  const [q, setQ] = useState('');
  const run = useAction();
  const toast = useToast();
  const isIsbn = /^(97[89]\d{10}|\d{9}[\dX])$/i.test(code.replace(/[^0-9X]/gi, ''));
  const words = q.trim().toLowerCase();
  const list = items
    .filter((m) => !words || [m.title, m.subject, m.author, m.code].some((v) => (v ?? '').toLowerCase().includes(words)))
    .sort((a, b) => Number(b.kind === 'book') - Number(a.kind === 'book'))
    .slice(0, 40);
  const link = (m: Material) => run(async () => {
    if ((m.alt_codes ?? []).length >= 11) throw new Error('이 자료에는 바코드를 더 붙일 수 없어요.');
    const saved = await patch<Material>(`/api/materials/${m.id}`, { alt_codes: [...new Set([...(m.alt_codes ?? []), code])] });
    toast(`${m.title}에 연결했어요.`);
    onLinked(saved);
  });
  return (
    <Dialog title="처음 보는 바코드예요" onClose={onClose} footer={<button className="btn btn-primary" onClick={onNew}>{isIsbn ? '새 책으로 추가' : '새로 등록'}</button>}>
      <div className="stack">
        <span className="mat-code-chip" style={{ alignSelf: 'flex-start' }}>{code.length > 32 ? `${code.slice(0, 32)}…` : code}</span>
        <label className="input-icon" style={{ position: 'relative' }}>
          <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }} />
          <input className="input" style={{ paddingLeft: 36, width: '100%' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="연결할 책 찾기" aria-label="연결할 자료 찾기" />
        </label>
        <div className="link-code-list">
          {list.map((m) => (
            <button key={m.id} type="button" className="link-code-row" onClick={() => void link(m)}>
              {m.kind === 'book' ? <BookOpen size={16} /> : <FileText size={16} />}
              <span className="grow ellipsis">{m.title}</span>
              <small className="muted">{m.code}</small>
            </button>
          ))}
          {!list.length && <p className="muted small">찾는 자료가 없어요.</p>}
        </div>
      </div>
    </Dialog>
  );
}

/** Camera barcode reader (ZXing, loaded only when opened). Reads Code 128 labels and EAN-13 ISBNs. */
/** Camera barcode reader (ZXing, loaded only when shown). Reads Code 128 labels and EAN-13 ISBNs; a code can also be typed. */
export function Scanner({ onCode, hint = '라벨이나 책 뒤 바코드를 네모 안에 맞춰 주세요.', continuous = false, manualEntry = true, sourceStream }: { onCode: (code: string, viaCamera: boolean) => void; hint?: string; continuous?: boolean; manualEntry?: boolean; sourceStream?: MediaStream | null; scanSound?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [hit, setHit] = useState(0);
  const [typed, setTyped] = useState('');
  const [focusDistance, setFocusDistance] = useState<number | null>(null);
  const done = useRef(false);
  const handler = useRef(onCode);
  handler.current = onCode;

  const [cam, setCam] = useState<ScanControls | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  // Keep the preview hidden until the camera's dimensions stop changing.
  const [live, setLive] = useState(false);
  const revealTimer = useRef<number | null>(null);

  function revealWhenStable() {
    let previous = '';
    let stableFrames = 0;
    const check = () => {
      const el = video.current;
      if (!el || el.readyState < 2 || !el.videoWidth || !el.videoHeight) {
        revealTimer.current = window.setTimeout(check, 120);
        return;
      }
      const dimensions = `${el.videoWidth}x${el.videoHeight}`;
      stableFrames = dimensions === previous ? stableFrames + 1 : 0;
      previous = dimensions;
      if (stableFrames >= 3) setLive(true);
      else revealTimer.current = window.setTimeout(check, 120);
    };
    check();
  }

  useEffect(() => {
    let controls: ScanControls | undefined;
    let cancelled = false;
    (async () => {
      try {
        // Safari/iOS may not implement camera permission queries. When supported,
        // avoid repeatedly invoking getUserMedia after an explicit denial.
        try {
          const permissions = navigator.permissions as Permissions | undefined;
          if (permissions?.query) {
            const permission = await permissions.query({ name: 'camera' as PermissionName });
            if (cancelled) return;
            if (permission.state === 'denied') {
              setError('카메라 접근이 차단되어 있어요. iPhone 설정에서 Safari의 카메라를 허용한 뒤 홈 화면 INFOtype를 다시 열어 주세요.');
              return;
            }
          }
        } catch {
          // iOS Safari does not consistently expose the camera permission descriptor.
          // getUserMedia below remains the authoritative permission check.
        }
        const { startScanner } = await import('../lib/scan');
        if (cancelled || !video.current) return;
        controls = await startScanner(video.current, (text) => {
          if (!continuous && done.current) return;
          if (!continuous) done.current = true;
          navigator.vibrate?.(30);
          setHit((h) => h + 1);
          handler.current(codeFromScan(text), true);
        }, { continuous, stream: sourceStream ?? undefined });
        if (cancelled) controls.stop();
        else {
          setCam(controls);
          setFocusDistance(controls.focus?.distance?.value ?? null);
        }
      } catch (e) {
        const name = (e as Error)?.name;
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          setError('카메라 권한이 필요해요. iPhone 설정 → 앱 → Safari → 카메라에서 허용한 뒤 INFOtype를 다시 열어 주세요.');
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
          setError('사용할 수 있는 카메라를 찾지 못했어요. 기기의 카메라를 확인해 주세요.');
        } else if (name === 'NotReadableError' || name === 'AbortError') {
          setError('카메라가 다른 앱에서 사용 중일 수 있어요. 카메라를 사용하는 앱을 닫고 다시 시도해 주세요.');
        } else {
          setError(manualEntry ? '카메라를 열지 못했어요. 아래에 코드를 직접 입력해도 돼요.' : '카메라를 열지 못했어요. 카메라 연결과 사이트 권한을 확인해 주세요.');
        }
      }
    })();
    return () => { cancelled = true; if (revealTimer.current != null) window.clearTimeout(revealTimer.current); controls?.stop(); };
  }, [continuous, manualEntry, sourceStream]);

  async function refocus() {
    if (!cam?.focus) return;
    await cam.focus.autofocus();
  }

  async function changeFocus(value: number) {
    if (!cam?.focus?.distance) return;
    setFocusDistance(value);
    await cam.focus.distance.set(value);
  }

  return (
    <div className="stack">
      <div className={`scan-box${live ? ' is-live' : ''}`} aria-label={hint}>
        <video ref={video} playsInline muted autoPlay onPlaying={revealWhenStable} />
        <span className={`scan-frame${hit ? ' is-hit' : ''}`} key={`f${hit}`} aria-hidden="true" />
        {(cam?.torch || cam?.zoom || cam?.focus) && (
          <div className="scan-tools">
            {cam.focus && <button type="button" onClick={() => void refocus()}>중앙 초점 맞추기</button>}
            {cam.torch && <button type="button" aria-pressed={torchOn} onClick={async () => { await cam.torch!(!torchOn).catch(() => undefined); setTorchOn(!torchOn); }}>{torchOn ? '플래시 끄기' : '플래시'}</button>}
            {cam.zoom && <button type="button" aria-pressed={zoomed} onClick={async () => { const z = cam.zoom!; await z.set(zoomed ? z.min : Math.min(z.max, Math.max(z.min, 2))).catch(() => undefined); setZoomed(!zoomed); }}>{zoomed ? '1×' : '2×'}</button>}
          </div>
        )}
      </div>
      {cam?.focus?.distance && focusDistance != null && (
        <label className="field">
          <span className="between"><span>수동 초점</span><b>{focusDistance.toFixed(2)}</b></span>
          <input type="range" min={cam.focus.distance.min} max={cam.focus.distance.max}
            step={cam.focus.distance.step} value={focusDistance}
            onChange={(e) => void changeFocus(Number(e.target.value))} />
        </label>
      )}
      {error && <p className="small danger-text">{error}</p>}
      {manualEntry && <form className="row" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) handler.current(codeFromScan(typed), false); }}>
        <input className="input grow" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="무작위 코드 또는 ISBN" aria-label="코드 직접 입력" />
        <button className="btn">찾기</button>
      </form>}
    </div>
  );
}
function ScanDialog({ onClose, onCode, title = '찍기' }: { onClose: () => void; onCode: (code: string, viaCamera: boolean) => void; title?: string }) {
  return (
    <Dialog title={title} onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}><ArrowLeft size={16} /> 이전으로</button>}>
      <Scanner onCode={onCode} />
    </Dialog>
  );
}

/** Label sheet: one label per item (barcode, code, name, subject), printed on plain paper or label stickers. */
function LabelsDialog({ items, initialSize, onClose }: { items: Material[]; initialSize?: 'normal' | 'small' | 'qr'; onClose: () => void }) {
  // Labels hold the quick-scan address, so the phone's own Camera app opens and starts the item.
  const scanToken = useScanToken();
  const qrValue = (c: string) => (scanToken ? labelUrl(scanToken, c) : c);
  type LabelSize = 'normal' | 'small' | 'qr';
  const [picked, setPicked] = useState(() => new Set(items.map((m) => m.id)));
  const chosen = items.filter((m) => picked.has(m.id));
  const [size, setSize] = useState<LabelSize>(() => {
    if (initialSize) return initialSize;
    try {
      const saved = localStorage.getItem('label-size');
      return saved === 'normal' || saved === 'small' || saved === 'qr' ? saved : 'normal';
    } catch { return 'normal'; }
  });
  const [readyAssets, setReadyAssets] = useState<Set<string>>(() => new Set());
  const [failedAssets, setFailedAssets] = useState<Set<string>>(() => new Set());
  const [printArmed, setPrintArmed] = useState(false);
  const pick = (v: LabelSize) => {
    setPrintArmed(false);
    setSize(v);
    setReadyAssets(new Set());
    setFailedAssets(new Set());
    try { localStorage.setItem('label-size', v); } catch { /* ignore */ }
  };
  const togglePicked = (id: string) => {
    setPrintArmed(false);
    const prefix = `${id}:`;
    setReadyAssets((old) => new Set([...old].filter((key) => !key.startsWith(prefix))));
    setFailedAssets((old) => new Set([...old].filter((key) => !key.startsWith(prefix))));
    setPicked((old) => {
      const next = new Set(old);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };
  const markReady = (key: string) => setReadyAssets((old) => old.has(key) ? old : new Set(old).add(key));
  const markFailed = (key: string) => setFailedAssets((old) => new Set(old).add(key));
  const requiredAssets = chosen.flatMap((m) => size === 'normal'
    ? [`${m.id}:normal-qr`, `${m.id}:normal-barcode`]
    : size === 'small' ? [`${m.id}:small-qr`, `${m.id}:small-barcode`] : [`${m.id}:qr-only`]);
  const printReady = requiredAssets.length > 0 && requiredAssets.every((key) => readyAssets.has(key)) && !requiredAssets.some((key) => failedAssets.has(key));
  const tips = {
    normal: '세로 A4에 2열. 큰 QR 바로 옆에 바코드가 붙어요.',
    small: '세로 A4에 4열. 작은 QR과 바코드를 붙여서 인쇄해요.',
    qr: '정사각형 테두리 안에 QR을 넣고, 아래에 자료 이름과 과목을 표시해요.',
  } as const;
  return (
    <Dialog title="바코드 라벨 인쇄" onClose={onClose} footer={<><button className="btn" onClick={onClose}>닫기</button><button className={`btn${printArmed ? ' btn-primary' : ''}`} disabled={!printReady} onClick={() => {
      if (!printArmed) { setPrintArmed(true); return; }
      printFromWebsite({ 'web-print': 'materials', ids: chosen.map((m) => m.id).join(','), size });
      setPrintArmed(false);
    }}><Printer /> {printReady ? (printArmed ? '한 번 더 눌러 인쇄' : `${chosen.length}장 인쇄`) : failedAssets.size ? '코드 생성 실패' : '코드 준비 중…'}</button></>}>
      <div className="stack">
        <div className="row-wrap" role="radiogroup" aria-label="라벨 크기">
          {([['normal', '기본'], ['small', '작게'], ['qr', 'QR 라벨']] as const).map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={size === v} className={`btn btn-sm${size === v ? ' btn-primary' : ''}`} onClick={() => pick(v)}>{l}</button>
          ))}
        </div>
        <p className="small muted">{tips[size]}</p>
        {!printReady && <p className="small muted" role="status">{failedAssets.size ? '코드를 만들지 못했어요. 화면을 새로고침한 뒤 다시 시도해 주세요.' : 'QR·바코드를 준비하고 있어요. 준비가 끝나면 인쇄 버튼이 활성화돼요.'}</p>}
        <div className="mat-pick">
          {items.map((m) => (
            <label key={m.id} className="check small"><input type="checkbox" checked={picked.has(m.id)} onChange={() => togglePicked(m.id)} /> {m.code} {m.title}</label>
          ))}
        </div>
      </div>
      {createPortal(
        <div className={`label-sheet ls-${size}`} aria-hidden>
          <style>{PORTRAIT_PAGE}</style>
          {chosen.map((m) => size === 'qr' ? (
            <div key={m.id} className="label label-qr-only">
              <div className="label-qr-frame">
                <Qr value={qrValue(m.code)} readinessKey={`${m.id}:qr-only`} onReady={markReady} onError={markFailed} />
              </div>
              <div className="label-qr-caption"><small>{m.code}</small></div>
            </div>
          ) : (
            <div key={m.id} className={`label label-${size}`}>
              <Qr value={qrValue(m.code)} readinessKey={`${m.id}:${size}-qr`} onReady={markReady} onError={markFailed} />
              <div className="label-side">
                <Barcode
                  value={m.code}
                  height={size === 'small' ? 56 : 70}
                  width={size === 'small' ? 1.1 : 1.6}
                  margin={size === 'small' ? 6 : 8}
                  readinessKey={`${m.id}:${size}-barcode`}
                  onReady={markReady}
                  onError={markFailed}
                />
                <div className="label-text">
                  <b>{m.code}</b>
                  {size === 'normal' && m.kind !== 'book' && <><span>{m.title}</span><small>{[m.subject, KIND_LABEL[m.kind]].filter(Boolean).join(' · ')}</small></>}
                </div>
              </div>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </Dialog>
  );
}


const shortDay = (iso: string) => new Date(iso).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' });

type MaterialFolder = {
  id: string; code: string; name: string; subject: string; color: string; location: string; note: string; item_count: number;
};
const FOLDER_COLORS: Record<string, string> = {
  blue: '#4387db', red: '#df6262', orange: '#e18b3b', yellow: '#c9a52c',
  green: '#39a477', purple: '#9870c9', gray: '#87909e',
};
const FOLDER_LABEL_CODE = /^(?:(?:[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-){2}[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}|I-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{7}|[BP]-[A-Z0-9]{4,8})$/;

/** Generate unassigned Code 128 stickers in bulk before attaching them to physical materials. */
function LabelPoolDialog({ initialCodes, onClose }: { initialCodes?: string[]; onClose: () => void }) {
  // Labels hold the quick-scan address, so the phone's own Camera app opens and starts the item.
  const scanToken = useScanToken();
  const qrValue = (c: string) => (scanToken ? labelUrl(scanToken, c) : c);
  type LabelSize = 'normal' | 'small' | 'qr';
  const run = useAction();
  const [count, setCount] = useState(65);
  const [codes, setCodes] = useState<string[]>(initialCodes ?? []);
  const [size, setSize] = useState<LabelSize>('normal');
  const [ready, setReady] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const printReady = codes.length > 0 && codes.every((code) => size === 'qr'
    ? ready.has(code + ':qr-only')
    : ready.has(code + ':qr') && ready.has(code + ':barcode')) && failed.size === 0;
  const pickSize = (next: LabelSize) => { setSize(next); setReady(new Set()); setFailed(new Set()); };
  async function loadExisting() {
    const result = await run(() => get<{ code: string }[]>('/api/materials/labels/available'), '미사용 바코드를 불러왔어요.');
    if (result) { setCodes(result.map((item) => item.code)); setReady(new Set()); setFailed(new Set()); }
  }
  async function generate() {
    const result = await run(() => post<{ codes: string[] }>('/api/materials/labels/batch', { count }), '새 무작위 바코드를 만들었어요.');
    if (result) { setCodes(result.codes); setReady(new Set()); setFailed(new Set()); }
  }
  const tips = {
    normal: '기본 · 세로 A4에 2열',
    small: '소형 · 세로 A4에 4열',
    qr: 'QR 전용 · A4 한 장에 약 50개 (5열 × 10행)',
  } as const;
  return (
    <Dialog title="빈 바코드 미리 출력" onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>닫기</button>
        <button type="button" className="btn btn-primary" disabled={!printReady} onClick={() => printFromWebsite({ 'web-print': 'pool', codes: codes.join(','), size })}>
          <Printer /> {printReady ? codes.length + '개 바코드 인쇄' : '바코드 준비 중…'}
        </button>
      </>
    }>
      <div className="stack">
        <div className="field">
          <span>라벨 크기</span>
          <div className="row-wrap" role="radiogroup" aria-label="빈 라벨 크기">
            {([['normal', '기본'], ['small', '소형'], ['qr', 'QR 전용']] as const).map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={size === value}
                className={`btn btn-sm${size === value ? ' btn-primary' : ''}`}
                onClick={() => pickSize(value)}>{label}</button>
            ))}
          </div>
          <small className="muted">{tips[size]}</small>
        </div>
        <div className="row-wrap">
          <Field label="출력 개수"><input className="input" type="number" min={1} max={500} value={count} onChange={(e) => setCount(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} style={{ width: 110 }} /></Field>
          <button type="button" className="btn btn-primary" onClick={() => void generate()}>새 바코드 만들기</button>
          <button type="button" className="btn" onClick={() => void loadExisting()}>미사용 바코드 다시 불러오기</button>
        </div>
        {codes.length > 0 && <p className="small muted" role="status">{codes.length}개를 만들었어요. 자료에 연결되기 전까지 미사용 코드로 보관돼요.</p>}
        {failed.size > 0 && <p className="small danger-text">일부 코드를 그리지 못했어요. 새로 만들어 다시 인쇄해 주세요.</p>}
      </div>
      {codes.length > 0 && createPortal(
        <div className={`label-sheet ls-${size} label-pool-sheet`} aria-hidden>
          <style>{PORTRAIT_PAGE}</style>
          {codes.map((code) => size === 'qr' ? (
            <div key={code} className="label label-qr-only">
              <div className="label-qr-frame">
                <Qr value={qrValue(code)} readinessKey={code + ':qr-only'}
                  onReady={(key) => setReady((old) => old.has(key) ? old : new Set(old).add(key))}
                  onError={(key) => setFailed((old) => old.has(key) ? old : new Set(old).add(key))} />
              </div>
              <div className="label-qr-caption"><b>{code}</b><small>INFOtype</small></div>
            </div>
          ) : (
            <div key={code} className={`label label-${size} label-pool-item`}>
              <Qr value={qrValue(code)} readinessKey={code + ':qr'}
                onReady={(key) => setReady((old) => old.has(key) ? old : new Set(old).add(key))}
                onError={(key) => setFailed((old) => old.has(key) ? old : new Set(old).add(key))} />
              <div className="label-side">
                <Barcode value={code} height={size === 'small' ? 42 : 56} width={1.1} margin={6}
                  readinessKey={code + ':barcode'}
                  onReady={(key) => setReady((old) => old.has(key) ? old : new Set(old).add(key))}
                  onError={(key) => setFailed((old) => old.has(key) ? old : new Set(old).add(key))} />
                <div className="label-text"><b>{code}</b>{size === 'normal' && <small>INFOtype</small>}</div>
              </div>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </Dialog>
  );
}

/** Manage physical subject L-files and their many catalogued papers/books. */
function MaterialFoldersDialog({ materials, initialFolderId, printIds = [], onClose }: { materials: Material[]; initialFolderId?: string; printIds?: string[]; onClose: () => void }) {
  // Labels hold the quick-scan address, so the phone's own Camera app opens and starts the item.
  const scanToken = useScanToken();
  const qrValue = (c: string) => (scanToken ? labelUrl(scanToken, c) : c);
  const qc = useQueryClient();
  const run = useAction();
  const { data: folders, refetch: refreshFolders } = useQuery({
    queryKey: ['material-folders'],
    queryFn: () => get<MaterialFolder[]>('/api/materials/folders'),
  });
  const [selectedId, setSelectedId] = useState(initialFolderId ?? '');
  const [printFolders, setPrintFolders] = useState<{ folder: MaterialFolder; items: Material[] }[] | null>(null);
  const [printReadyKeys, setPrintReadyKeys] = useState<Set<string>>(new Set());
  const markFolderReady = (key: string) => setPrintReadyKeys((old) => new Set(old).add(key));
  async function printFolderLabels(list: MaterialFolder[]) {
    if (!list.length) return;
    if (isStandalone()) { openInSafari('/materials?web-print=folders&ids=' + list.map((f) => f.id).join(',')); return; }
    const withItems = await Promise.all(list.map(async (folder) => ({ folder, items: await get<Material[]>('/api/materials/folders/' + folder.id + '/items').catch(() => [] as Material[]) })));
    setPrintReadyKeys(new Set());
    setPrintFolders(withItems);
  }  // Opened in Safari from the Home Screen app to print these L-file labels.
  const printedFromLink = useRef(false);
  useEffect(() => {
    if (printedFromLink.current || !printIds.length || !folders?.length) return;
    printedFromLink.current = true;
    void printFolderLabels(folders.filter((f) => printIds.includes(f.id)));
  }, [folders, printIds]); // eslint-disable-line react-hooks/exhaustive-deps

  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [color, setColor] = useState('blue');
  const [location, setLocation] = useState('');
  const [note, setNote] = useState('');
  const [reservedCode, setReservedCode] = useState('');
  const [scanFolderCode, setScanFolderCode] = useState(false);
  const toast = useToast();
  const [chosen, setChosen] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [folderSearch, setFolderSearch] = useState('');
  const [editingFolder, setEditingFolder] = useState(false);
  const [folderDraft, setFolderDraft] = useState({ name: '', subject: '', color: 'blue', location: '', note: '' });
  const [itemEdits, setItemEdits] = useState<Record<string, { note: string }>>({});
  const [moveTargets, setMoveTargets] = useState<Record<string, string>>({});
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [bulkTarget, setBulkTarget] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const selectedFolder = (folders ?? []).find((folder) => folder.id === selectedId);
  const visibleFolders = (folders ?? []).filter((folder) => !folderSearch.trim()
    || [folder.name, folder.subject, folder.code, folder.location, folder.note].some((value) => value.toLowerCase().includes(folderSearch.trim().toLowerCase())));
  useEffect(() => {
    if (!printFolders || printReadyKeys.size < printFolders.length * 2) return;
    const timer = window.setTimeout(() => window.print(), 180);
    const afterPrint = () => { setPrintFolders(null); setPrintReadyKeys(new Set()); };
    window.addEventListener('afterprint', afterPrint);
    return () => { window.clearTimeout(timer); window.removeEventListener('afterprint', afterPrint); };
  }, [printFolders, printReadyKeys]);
  const { data: contents, refetch: refreshContents } = useQuery({
    queryKey: ['material-folder-items', selectedId],
    queryFn: () => get<(Material & { folder_note?: string; folder_sort?: number })[]>('/api/materials/folders/' + selectedId + '/items'),
    enabled: Boolean(selectedId),
  });
  const contentIds = new Set((contents ?? []).map((item) => item.id));
  const available = materials.filter((item) => !contentIds.has(item.id)
    && (!search.trim() || [item.title, item.subject, item.code].some((value) => value.toLowerCase().includes(search.trim().toLowerCase()))));

  async function createFolder(e: FormEvent) {
    e.preventDefault();
    if (busyAction) return;
    setBusyAction('create');
    try {
    const result = await run(() => post<MaterialFolder>('/api/materials/folders', {
      name, subject, color, location, note, reserved_code: reservedCode.trim() || null,
    }), 'L자파일을 등록했어요.');
    if (result) {
      setName(''); setSubject(''); setLocation(''); setNote(''); setReservedCode(''); setScanFolderCode(false);
      setSelectedId(result.id);
      await refreshFolders();
    }
    } finally { setBusyAction(null); }
  }
  async function addItems() {
    if (busyAction || !selectedId || !chosen.length) return;
    setBusyAction('add');
    try {
    const result = await run(() => post('/api/materials/folders/' + selectedId + '/items', { material_ids: chosen }), '선택한 자료를 파일에 넣었어요.');
    if (result) {
      setChosen([]);
      await refreshContents();
      await refreshFolders();
      void qc.invalidateQueries({ queryKey: ['materials'] });
    }
    } finally { setBusyAction(null); }
  }
  async function removeItem(id: string) {
    if (busyAction) return;
    setBusyAction('remove:' + id);
    try {
    if (await run(() => del('/api/materials/folders/' + selectedId + '/items/' + id), '파일에서 뺐어요.')) {
      await refreshContents();
      await refreshFolders();
      void qc.invalidateQueries({ queryKey: ['materials'] });
    }
    } finally { setBusyAction(null); }
  }
  async function saveFolder() {
    if (busyAction || !selectedId || !folderDraft.name.trim()) return;
    setBusyAction('folder');
    try {
    if (await run(() => patch('/api/materials/folders/' + selectedId, folderDraft), 'L자파일 정보를 수정했어요.')) {
      setEditingFolder(false);
      await refreshFolders();
    }
    } finally { setBusyAction(null); }
  }
  async function saveItem(item: Material & { folder_note?: string }) {
    if (busyAction) return;
    setBusyAction('item:' + item.id);
    try {
    const draft = itemEdits[item.id] ?? { note: item.folder_note ?? '' };
    if (await run(() => patch('/api/materials/folders/' + selectedId + '/items/' + item.id, draft), '자료 메모를 저장했어요.')) {
      setItemEdits((old) => { const next = { ...old }; delete next[item.id]; return next; });
      await refreshContents();
    }
    } finally { setBusyAction(null); }
  }
  async function moveSelectedItems() {
    if (busyAction || !selectedId || !bulkTarget || !selectedItems.length) return;
    setBusyAction('bulk-move');
    try {
    if (await run(() => post('/api/materials/folders/' + selectedId + '/move-items', { target_folder_id: bulkTarget, material_ids: selectedItems }), `자료 ${selectedItems.length}개를 한 번에 옮겼어요.`)) {
      setSelectedItems([]);
      setBulkTarget('');
      await refreshContents();
      await refreshFolders();
      void qc.invalidateQueries({ queryKey: ['materials'] });
    }
    } finally { setBusyAction(null); }
  }
  async function moveItem(itemId: string) {
    if (busyAction) return;
    setBusyAction('move:' + itemId);
    try {
    const target = moveTargets[itemId];
    if (!target || !selectedId) return;
    if (await run(() => post('/api/materials/folders/' + selectedId + '/items/' + itemId + '/move', { target_folder_id: target }), '다른 L자파일로 옮겼어요.')) {
      setMoveTargets((old) => { const next = { ...old }; delete next[itemId]; return next; });
      await refreshContents();
      await refreshFolders();
      void qc.invalidateQueries({ queryKey: ['materials'] });
    }
    } finally { setBusyAction(null); }
  }

  return (
    <section className="page page-narrow materials-page lfile-workspace"><div className="page-head"><div><h2>L자파일 관리</h2><p className="muted small">책·프린트·문서를 실제 L자파일 단위로 모아 관리해요.</p></div><button type="button" className="btn btn-sm" onClick={onClose}>자료 목록 보기</button></div>
      <div className="folder-manager">
        <form className="folder-create stack-sm" onSubmit={createFolder}>
          <b>새 L자파일 등록</b>
          <div className="grid-2">
            <Field label="파일 이름"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
            <Field label="과목"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="수학" maxLength={40} /></Field>
          </div>
          <div className="grid-2">
            <Field label="색상">
              <select className="input" value={color} onChange={(e) => setColor(e.target.value)}>
                <option value="blue">파랑</option><option value="red">빨강</option><option value="orange">주황</option>
                <option value="yellow">노랑</option><option value="green">초록</option><option value="purple">보라</option><option value="gray">회색</option>
              </select>
            </Field>
            <Field label="보관 위치"><input className="input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="책상 왼쪽" maxLength={80} /></Field>
          </div>
          <div className="field">
            <span>기존 바코드 연결 (선택)</span>
            <div className="row-wrap" style={{ alignItems: 'center' }}>
              <button type="button" className="btn btn-sm" onClick={() => setScanFolderCode(true)}><ScanLine /> 바코드 스캔</button>
              {reservedCode ? (
                <>
                  <code className="code-chip">{reservedCode}</code>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setReservedCode('')}>해제</button>
                </>
              ) : <small className="muted">기존에 출력한 바코드 라벨을 카메라로 찍어 연결해요.</small>}
            </div>
            {scanFolderCode && (
              <div className="folder-code-scanner">
                <Scanner
                  manualEntry={false}
                  scanSound
                  hint="L자파일에 붙일 기존 바코드를 네모 안에 맞춰 주세요."
                  onCode={(code) => {
                    setScanFolderCode(false);
                    const normalized = code.trim().toUpperCase();
                    if (!FOLDER_LABEL_CODE.test(normalized)) {
                      toast('INFOtype 바코드 라벨을 스캔해 주세요.', 'error');
                      return;
                    }
                    setReservedCode(normalized);
                    toast(normalized + ' 바코드를 연결할 준비가 됐어요.');
                  }}
                />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setScanFolderCode(false)}>스캔 닫기</button>
              </div>
            )}
          </div>
          <Field label="메모"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="시험지 보관용" /></Field>
          <button className="btn btn-primary" disabled={Boolean(busyAction) || !name.trim()}>{busyAction === 'create' ? '등록 중…' : 'L자파일 등록'}</button>
        </form>

        <section className="folder-list">
          <b>등록된 파일 {folders?.length ?? 0}개</b>
          <div className="row-wrap folder-tools"><SearchField className="g-search grow" value={folderSearch} onValueChange={setFolderSearch} placeholder="L자파일 이름·과목·보관 위치 검색" aria-label="L자파일 검색" />{(folders ?? []).length > 0 && <button type="button" className="btn btn-sm" onClick={() => void printFolderLabels(visibleFolders)}><Printer /> {folderSearch.trim() ? `찾은 ${visibleFolders.length}개` : `전체 ${(folders ?? []).length}개`} 라벨 인쇄</button>}</div>
          {visibleFolders.map((folder) => (
            <button type="button" key={folder.id} className={'folder-row' + (selectedId === folder.id ? ' selected' : '')} onClick={() => { setSelectedId(folder.id); setChosen([]); setSelectedItems([]); setBulkTarget(''); }}>
              <i style={{ background: FOLDER_COLORS[folder.color] || FOLDER_COLORS.gray }} />
              <span><b>{folder.name}</b><small>{[folder.subject, folder.location, folder.code].filter(Boolean).join(' · ')}</small></span>
              <strong>{folder.item_count}</strong>
            </button>
          ))}
          {!!folders?.length && !visibleFolders.length && <p className="small muted">검색한 L자파일이 없어요.</p>}
          {!folders?.length && <p className="small muted">L자파일이 없어요.</p>}
        </section>

        {selectedFolder && (
          <section className="folder-detail">
            <div className="between">
              <div><b>{selectedFolder.name}</b><small className="muted" style={{ display: 'block' }}>{[selectedFolder.subject, selectedFolder.location, selectedFolder.code].filter(Boolean).join(' · ')} · 자료 {selectedFolder.item_count}개</small></div>
              <button type="button" className="btn btn-sm" onClick={() => { setFolderDraft({ name: selectedFolder.name, subject: selectedFolder.subject, color: selectedFolder.color, location: selectedFolder.location, note: selectedFolder.note }); setEditingFolder((value) => !value); }}>파일 정보 수정</button>
              <button type="button" className="btn btn-sm" onClick={() => void printFolderLabels([selectedFolder])}><Printer /> 파일 라벨 인쇄</button>
              <button type="button" className="btn btn-sm btn-danger" onClick={async () => {
                if (busyAction || !window.confirm('이 L자파일을 삭제할까요? 안의 실제 자료 기록은 삭제되지 않아요.')) return;
                setBusyAction('delete-folder');
                try {
                if (await run(() => del('/api/materials/folders/' + selectedFolder.id), 'L자파일을 삭제했어요.')) {
                  setSelectedId('');
                  await refreshFolders();
                  void qc.invalidateQueries({ queryKey: ['material-folders'] });
                  void qc.invalidateQueries({ queryKey: ['materials'] });
                }
                } finally { setBusyAction(null); }
              }} disabled={Boolean(busyAction)}>{busyAction === 'delete-folder' ? '삭제 중…' : '파일 삭제'}</button>
            </div>
            {editingFolder && (
              <div className="folder-edit-form stack-sm">
                <b>파일 정보 수정</b>
                <div className="grid-2">
                  <Field label="파일 이름"><input className="input" value={folderDraft.name} onChange={(e) => setFolderDraft((x) => ({ ...x, name: e.target.value }))} maxLength={120} /></Field>
                  <Field label="과목"><input className="input" value={folderDraft.subject} onChange={(e) => setFolderDraft((x) => ({ ...x, subject: e.target.value }))} maxLength={40} /></Field>
                </div>
                <div className="grid-2">
                  <Field label="색상"><select className="input" value={folderDraft.color} onChange={(e) => setFolderDraft((x) => ({ ...x, color: e.target.value }))}><option value="blue">파랑</option><option value="red">빨강</option><option value="orange">주황</option><option value="yellow">노랑</option><option value="green">초록</option><option value="purple">보라</option><option value="gray">회색</option></select></Field>
                  <Field label="보관 위치"><input className="input" value={folderDraft.location} onChange={(e) => setFolderDraft((x) => ({ ...x, location: e.target.value }))} maxLength={80} /></Field>
                </div>
                <Field label="메모"><input className="input" value={folderDraft.note} onChange={(e) => setFolderDraft((x) => ({ ...x, note: e.target.value }))} maxLength={1000} /></Field>
                <div className="row-wrap"><button type="button" className="btn btn-sm btn-primary" onClick={() => void saveFolder()} disabled={Boolean(busyAction) || !folderDraft.name.trim()}>{busyAction === 'folder' ? '저장 중…' : '변경 저장'}</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditingFolder(false)}>취소</button></div>
              </div>
            )}
            <div className="folder-detail-items">
              {(contents?.length ?? 0) > 0 && <div className="folder-partition-summary">
                {Object.entries((contents ?? []).reduce<Record<string, number>>((groups, item) => {
                  const key = item.subject?.trim() || '과목 미지정';
                  groups[key] = (groups[key] ?? 0) + 1;
                  return groups;
                }, {})).sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([name, count]) => (
                  <span className="folder-partition-chip" key={name}><b>{name}</b><small>{count}개</small></span>
                ))}
              </div>}
              {(contents?.length ?? 0) > 0 && <div className="row-wrap folder-bulk-actions">
                <span className="small muted">{selectedItems.length}개 선택</span>
                <select className="input" style={{ maxWidth: 190 }} value={bulkTarget} onChange={(e) => setBulkTarget(e.target.value)} aria-label="선택 자료를 옮길 파일">
                  <option value="">선택 자료를 다른 파일로 이동</option>
                  {(folders ?? []).filter((folder) => folder.id !== selectedId).map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                </select>
                <button type="button" className="btn btn-sm btn-primary" disabled={!selectedItems.length || !bulkTarget || Boolean(busyAction)} onClick={() => void moveSelectedItems()}>{busyAction === 'bulk-move' ? '이동 중…' : '선택 자료 이동'}</button>
                <button type="button" className="btn btn-sm btn-ghost" disabled={!selectedItems.length} onClick={() => setSelectedItems([])}>선택 해제</button>
              </div>}
              {Object.entries((contents ?? []).reduce<Record<string, NonNullable<typeof contents>>>((groups, item) => {
                const key = item.subject?.trim() || '과목 미지정';
                (groups[key] ??= []).push(item);
                return groups;
              }, {})).sort(([a], [b]) => a.localeCompare(b, 'ko')).map(([partition, partitionItems]) => (
                <section className="folder-subject-partition" key={partition}>
                  <header className="folder-subject-partition-head"><b>{partition}</b><span>{partitionItems?.length ?? 0}개</span></header>
                  {(partitionItems ?? []).map((item) => {
                const edit = itemEdits[item.id] ?? { note: item.folder_note ?? '' };
                const otherFolders = (folders ?? []).filter((folder) => folder.id !== selectedId);
                return (
                <div className="folder-item folder-item-manage" key={item.id}>
                  <div className="folder-item-content">
                    <label className="check small folder-item-select"><input type="checkbox" checked={selectedItems.includes(item.id)} onChange={(e) => setSelectedItems((old) => e.target.checked ? [...old, item.id] : old.filter((id) => id !== item.id))} /><span>선택</span></label>
                    <b>{item.title}</b><small>{[item.subject, item.code, item.location].filter(Boolean).join(' · ')}</small>
                    <Field label="이 자료의 메모"><input className="input" value={edit.note} onChange={(e) => setItemEdits((old) => ({ ...old, [item.id]: { ...edit, note: e.target.value } }))} /></Field>
                    <div className="row-wrap">
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => void saveItem(item)} disabled={Boolean(busyAction)}>{busyAction === 'item:' + item.id ? '저장 중…' : '메모 저장'}</button>
                      {otherFolders.length > 0 && <>
                        <select className="input" style={{ maxWidth: 180 }} value={moveTargets[item.id] ?? ''} onChange={(e) => setMoveTargets((old) => ({ ...old, [item.id]: e.target.value }))}>
                          <option value="">다른 파일로 이동</option>
                          {otherFolders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                        </select>
                        <button type="button" className="btn btn-sm" disabled={!moveTargets[item.id] || Boolean(busyAction)} onClick={() => void moveItem(item.id)}>{busyAction === 'move:' + item.id ? '이동 중…' : '이동'}</button>
                      </>}
                    </div>
                  </div>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void removeItem(item.id)} disabled={Boolean(busyAction)} aria-label={item.title + ' 파일에서 빼기'}><X size={14} /></button>
                </div>
                );
                  })}
                </section>
              ))}
              {!contents?.length && <p className="small muted">아직 이 파일에 넣은 자료가 없어요.</p>}
            </div>
            <div className="folder-attach">
              <b>기존 자료 전체 목록에 넣기</b>
              <small className="muted">자료는 과목별 칸막이로 자동 정리돼요. 과목이 없는 자료는 ‘과목 미지정’에 모여요. 파일에서 빼도 원본 자료는 삭제되지 않아요.</small>
              <SearchField className="g-search" value={search} onValueChange={setSearch} placeholder="자료 이름·과목·바코드 검색" aria-label="자료 검색" />
              <div className="folder-material-options">
                {available.slice(0, 120).map((item) => (
                  <label className="check small" key={item.id}>
                    <input type="checkbox" checked={chosen.includes(item.id)} onChange={(e) => setChosen((old) => e.target.checked ? [...old, item.id] : old.filter((id) => id !== item.id))} />
                    <span>{item.title}<small className="muted" style={{ display: 'block' }}>{[item.subject, item.code].filter(Boolean).join(' · ')}</small></span>
                  </label>
                ))}
                {!available.length && <small className="muted">추가할 자료가 없어요.</small>}
              </div>
              <button type="button" className="btn btn-primary" disabled={!chosen.length || Boolean(busyAction)} onClick={() => void addItems()}>{busyAction === 'add' ? '추가 중…' : `${chosen.length}개 파일에 넣기`}</button>
            </div>
          </section>
        )}
      </div>
      {printFolders && createPortal(
        <div className="label-sheet folder-print-sheet" aria-hidden>
          <style>{PORTRAIT_PAGE}</style>
          {printFolders.map(({ folder }) => (
            <div key={folder.id} className="lf-card" style={{ '--lf': FOLDER_COLORS[folder.color] || FOLDER_COLORS.gray } as React.CSSProperties}>
              <div className="lf-face">
                <b>{folder.name}</b>
                <div className="lf-qr"><Qr value={qrValue(folder.code)} readinessKey={'lf-qr-' + folder.id} onReady={markFolderReady} onError={() => undefined} /></div>
              </div>
              <div className="lf-back">
                <div className="lf-head"><span>L-FILE</span><em>{[folder.subject, folder.location].filter(Boolean).join(' · ') || 'INFOtype 자료함'}</em></div>
                <div className="lf-code"><Barcode value={folder.code} height={60} width={1.6} margin={4} readinessKey={'lf-bar-' + folder.id} onReady={markFolderReady} onError={() => undefined} /><code>{folder.code}</code></div>
              </div>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </section>
  );
}

/** Read-only, in-app result for an L-file QR. It keeps the physical folder and its contents together. */
function FolderScanDialog({ folder, onClose, onOpenItem }: { folder: MaterialFolder; onClose: () => void; onOpenItem: (item: Material) => void }) {
  const { data: items, isLoading } = useQuery({
    queryKey: ['material-folder-items', folder.id],
    queryFn: () => get<Material[]>(`/api/materials/folders/${folder.id}/items`),
  });
  const color = FOLDER_COLORS[folder.color] || FOLDER_COLORS.gray;
  return (
    <Dialog title="자료함" onClose={onClose} size="wide">
      <div className="scan-folder-view">
        <div className="scan-folder-cover" style={{ '--folder-color': color } as React.CSSProperties}>
          <div className="scan-folder-cover-top"><span>INFOTYPE · MY MATERIALS</span><span className="scan-folder-chip">L-FILE</span></div>
          <div className="scan-folder-cover-main">
            <span className="scan-folder-subject">{folder.subject || '개인 자료 보관함'}</span>
            <h2>{folder.name}</h2>
            <p>{folder.location ? `보관 위치 · ${folder.location}` : '한곳에 모아 둔 나의 자료'}</p>
          </div>
          <div className="scan-folder-cover-bottom"><code>{folder.code}</code><span>{items?.length ?? '—'}개 자료</span></div>
        </div>
        {folder.note && <p className="scan-folder-note">{folder.note}</p>}
        <div className="scan-folder-section-head"><div><small>INSIDE THIS FILE</small><h3>파일 속 자료</h3></div><span>{items?.length ?? 0}개</span></div>
        {isLoading ? <Skeleton h={100} /> : !items?.length ? (
          <Empty icon={<FolderOpen />} title="아직 넣은 자료가 없어요">자료함에서 이 L자파일에 문서나 프린트를 추가할 수 있어요.</Empty>
        ) : (
          <div className="scan-folder-items">
            {items.map((item) => (
              <button type="button" className="scan-folder-item" key={item.id} onClick={() => onOpenItem(item)}>
                <MatThumb m={item} />
                <span><b>{item.title}</b><small>{[item.subject, KIND_LABEL[item.kind], item.code].filter(Boolean).join(' · ')}</small></span>
                <ChevronRight size={18} />
              </button>
            ))}
          </div>
        )}
        <p className="scan-folder-footnote">이 화면은 라벨을 찍어 바로 여는 열람 화면이에요. 원본 자료와 파일 구성은 그대로 보존돼요.</p>
      </div>
    </Dialog>
  );
}

/**
 * After a scan: where this book or printout was left last time, and the button to start.
 * Starting needs the camera scan (a typed code only shows the details), so every sitting begins at the real item.
 */
function StartDialog({ item, viaCamera, onClose, onEdit }: { item: Material; viaCamera: boolean; onClose: () => void; onEdit: () => void }) {
  const run = useAction();
  const qc = useQueryClient();
  const { data: history } = useQuery({ queryKey: ['material-history', item.id], queryFn: () => get<Sitting[]>(`/api/materials/${item.id}/history`) });
  const { data: insight } = useQuery({ queryKey: ['material-insight', item.id], queryFn: () => get<Insight>(`/api/materials/${item.id}/insight`) });
  const tracksPages = tracksMaterialPages(item);
  const last = history?.[0];
  const pct = item.pages_total ? Math.min(100, Math.round(((item.pages_done ?? 0) / item.pages_total) * 100)) : null;

  async function start() {
    if (await run(() => post(`/api/materials/${item.id}/start`, {}), tracksPages ? `${startLabel(item)}해요.` : '시작해요.')) {
      void qc.invalidateQueries({ queryKey: ['material-active'] });
      void qc.invalidateQueries({ queryKey: ['materials'] });
      onClose();
    }
  }
  async function quickStatus(status: Status) {
    if (await run(() => patch(`/api/materials/${item.id}`, { status }), '바꿨어요.')) { void qc.invalidateQueries({ queryKey: ['materials'] }); onClose(); }
  }

  return (
    <Dialog title={`${item.code} · ${item.title}`} onClose={onClose}>
      <div className="stack scan-result-content">
        <div className="scan-result-kicker"><span className="scan-result-check"><Check size={13} strokeWidth={3} /></span> {viaCamera ? 'QR 스캔 완료' : '자료 미리보기'} <span className="scan-result-code">{item.code}</span></div>
        <div className="scan-result-hero">
          <MatThumb m={item} />
          <div className="scan-result-heading">
            <span className="scan-result-kind">{KIND_LABEL[item.kind]}{item.subject ? ` · ${item.subject}` : ''}</span>
            <b>{item.title}</b>
            <small>{[item.location && item.location, statusLabel(item)].filter(Boolean).join('  ·  ')}</small>
          </div>
        </div>
        {!!item.folder_names?.length && <div className="scan-result-folder"><FolderOpen size={16} /><span><small>보관 중인 L자파일</small><b>{item.folder_names.join(' · ')}</b></span></div>}
        {tracksPages && (
          <div className="start-progress">
            <div className="between"><b>{at(item, item.pages_done)}까지 했어요</b>{item.pages_total ? <span className="muted small">{item.pages_total}{unitWord(item)} 중 {pct}%</span> : null}</div>
            {pct != null && <span className="mat-progress" style={{ maxWidth: 'none', height: 8 }}><i style={{ width: `${pct}%` }} /></span>}
          </div>
        )}
        <InsightView data={insight} />
        {item.page_text && <details className="scan-result-ocr"><summary>첫 장에서 읽은 내용 보기</summary><p>{item.page_text}</p></details>}
        {item.note && <p className="mat-last-note">메모 · {item.note}</p>}
        {last?.note && <p className="mat-last-note">지난 학습 메모 · {last.note}</p>}
        <div className="small muted">
          {last ? `지난번 ${shortDay(last.started_at)} · ${last.minutes ?? 0}분${tracksPages && last.page_to != null ? ` · ${span(item, last.page_from ?? 0, last.page_to)}` : ''}` : '처음 시작해요.'}
        </div>
        {history && history.length > 1 && (
          <ul className="start-history">
            {history.slice(1, 4).map((h) => <li key={h.id}><span>{shortDay(h.started_at)}</span><span>{h.minutes ?? 0}분</span>{tracksPages && <span>{span(item, h.page_from, h.page_to)}</span>}{h.note && <span className="muted">{h.note}</span>}</li>)}
          </ul>
        )}
        {viaCamera ? (
          <button className="btn btn-primary btn-lg btn-block" onClick={start}>{tracksPages ? startLabel(item) : item.kind === 'print' ? '프린트 학습 시작' : '자료 학습 시작'}</button>
        ) : (
          <p className="notice notice-warn small">공부 시작은 바코드를 카메라로 찍어야 해요. 직접 입력한 코드로는 정보만 볼 수 있어요.</p>
        )}
        {!isDone(item.status) && <button className="btn btn-sm" onClick={() => quickStatus('done')}>완료로 표시</button>}
        {item.kind === 'book' && <OmrButton id={item.id} title={item.title} />}
        <button className="btn btn-ghost btn-sm" onClick={onEdit}>정보 수정·라벨</button>
      </div>
    </Dialog>
  );
}

/**
 * 보관 위치: pick one of the saved places (파란 파일, 책장 2칸 …) or add a new one, which is kept for next time.
 * The list is the saved places plus any place already used in 자료함.
 */
function LocationPicker({ value, onChange, includeLFile = false }: { value: string; onChange: (v: string) => void; includeLFile?: boolean }) {
  const { settings, refresh } = useSession();
  const run = useAction();
  const { data: items } = useQuery({ queryKey: ['materials'], queryFn: () => get<Material[]>('/api/materials') });
  const { data: folders } = useQuery({
    queryKey: ['material-folders'],
    queryFn: () => get<MaterialFolder[]>('/api/materials/folders'),
    enabled: includeLFile,
  });
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const saved = (settings.materialLocations ?? []).filter((location) => includeLFile || !location.startsWith('L자파일-'));
  const folderLocations = includeLFile ? (folders ?? []).map((folder) => `L자파일-${folder.name}`) : [];
  const itemLocations = (items ?? []).map((m) => m.location).filter((location): location is string => Boolean(location) && (includeLFile || !location.startsWith('L자파일-')));
  // Keep an existing selection visible so editing an older record never silently clears it.
  const options = [...new Set([...saved, ...folderLocations, ...itemLocations, ...(value ? [value] : [])])];

  async function add() {
    const v = name.trim();
    if (!v) return;
    if (!saved.includes(v) && await run(() => patch('/api/settings', { materialLocations: [...saved, v] }))) refresh();
    onChange(v);
    setName('');
    setAdding(false);
  }

  if (adding) {
    return (
      <div className="row">
        <input className="input grow" autoFocus={!isTouch} value={name} onChange={(e) => setName(e.target.value)} maxLength={80}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} aria-label="새 보관 위치" />
        <button type="button" className="btn btn-primary" onClick={() => void add()} disabled={!name.trim()}>추가</button>
        <button type="button" className="btn" onClick={() => setAdding(false)}>취소</button>
      </div>
    );
  }
  return (
    <select className="select" value={value} onChange={(e) => (e.target.value === '__add' ? setAdding(true) : onChange(e.target.value))}>
      <option value="">선택 안 함</option>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
      <option value="__add">+ 새 위치 추가…</option>
    </select>
  );
}

/** 정답·채점 for a book: the 회차 OMR, chapter stats and the answer key, in its own sheet. */
function OmrButton({ id, title, block }: { id: string; title: string; block?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`btn ${block ? 'btn-block' : 'btn-sm'}`} onClick={() => setOpen(true)}>정답·채점</button>
      {open && (
        <Dialog title={`${title} 채점`} onClose={() => setOpen(false)}>
          <BookOmr api={{
            keys: () => get<AnswerData>(`/api/materials/${id}/answers`),
            mark: (key, answers, seconds) => post(`/api/materials/${id}/answers/${key}/mark`, { answers, seconds }),
            save: (text) => put<AnswerData>(`/api/materials/${id}/answers`, { text }),
            readPdf: (data) => post<{ text: string }>(`/api/materials/${id}/answers/pdf`, { data }),
          }} />
        </Dialog>
      )}
    </>
  );
}
