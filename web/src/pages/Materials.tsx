import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Camera, FileText, MapPin, Printer, QrCode, ScanLine, Search, Trash2, X } from 'lucide-react';
import { readText } from '../lib/ocr';
import { reloadIfStale } from '../lib/stale';
import { SplitDialog } from '../components/study';
import { tagUrl, webNfc, writeTag } from '../lib/nfc';
import type { ScanControls } from '../lib/scan';
import { at, byRound, InsightView, planText, span, startLabel, TodayPlanList, unitWord, type Insight, type Kind, type Material, type MatUnit, type Sitting, type Status, type TodayPlan } from './materials-common';
export { ActiveSittingBar, FinishDialog, InsightView, FinishExtras, at, span, startLabel, unitWord } from './materials-common';
export type { Active, Kind, Material, Sitting, Status, Unit } from './materials-common';
import { del, get, patch, post, put } from '../lib/api';
import { Dialog, Empty, Field, Segmented, Skeleton, useAction, useConfirm, useToast } from '../components/ui';
import { useSession } from '../lib/session';


type Draft = Partial<Material> & { kind: Kind; title: string };

/** Just two states on screen: 미완료 (not started or in progress) and 완료 (finished, or put away). */
const isDone = (s: Status | undefined) => s === 'done' || s === 'filed';
type Done = 'todo' | 'done';
const STATUS: { value: Done; label: string }[] = [
  { value: 'todo', label: '미완료' },
  { value: 'done', label: '완료' },
];
export const statusLabel = (m: Pick<Material, 'kind' | 'status'>) => (isDone(m.status) ? '완료' : '미완료');
const KIND_LABEL: Record<Kind, string> = { print: '프린트', book: '책', other: '기타' };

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
  if (!open) return <div className="field"><span>NFC 스티커</span><button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>📶 NFC 스티커로 쓰기</button><small className="muted">바코드 대신 스티커에 폰을 대면 이 자료가 바로 열려요.</small></div>;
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
  const [assignOpen, setAssignOpen] = useState(false);
  const [selected, setSelected] = useState<Record<string, { from: string; to: string }>>({});
  const { data } = useQuery({
    queryKey: ['material-tasks', m.id],
    queryFn: () => get<{ id: string; title: string; due_date: string; completed: boolean; material_page_from: number | null; material_page_to: number | null }[]>(`/api/materials/${m.id}/tasks`),
  });
  const { data: available, refetch: refreshAvailable, isLoading: loadingAvailable } = useQuery({
    queryKey: ['available-material-tasks', m.id],
    queryFn: () => get<{ id: string; title: string; due_date: string; completed: boolean }[]>(`/api/materials/${m.id}/available-tasks`),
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
            <b>기존 할 일 선택</b>
            <small className="muted">여러 개 선택 가능</small>
          </div>
          <p className="small muted">각 할 일에 해당하는 책의 시작 쪽과 끝 쪽을 입력해 주세요. 완료할 때 책 진도가 자동으로 올라가요.</p>
          {loadingAvailable ? <Skeleton h={72} /> : !available?.length ? (
            <p className="small muted">연결할 수 있는 기존 할 일이 없어요.</p>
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
                      <span>{t.title}<small className="muted" style={{ display: 'block' }}>{md(t.due_date)}{t.completed ? ' · 이미 완료' : ''}</small></span>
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
          <textarea className="textarea" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={'한 줄에 하나씩 (목차를 붙여 넣어도 돼요)\n1. 수와 연산\n2. 문자와 식'} autoFocus />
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
    void import('qrcode')
      .then((QR) => QR.toString(value, { type: 'svg', errorCorrectionLevel: 'H', margin: 3, color: { dark: '#000000', light: '#ffffff' } }))
      .then((s) => {
        if (!alive) return;
        setSvg(s);
        if (readinessKey) readyRef.current?.(readinessKey);
      })
      .catch(() => {
        if (alive && readinessKey) errorRef.current?.(readinessKey);
      });
    return () => { alive = false; };
  }, [value, readinessKey]);
  return <span className="label-qr" aria-label={`QR ${value}`} data-qr-ready={svg ? 'true' : 'false'} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** A cover photo shrunk to book proportions (cropped from the middle) as a small JPEG. */
async function coverJpeg(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  try {
    const ratio = 1 / 1.4;
    let sw = bmp.width, sh = bmp.height;
    if (sw / sh > ratio) sw = Math.round(sh * ratio); else sh = Math.round(sw / ratio);
    const c = document.createElement('canvas');
    c.width = 480; c.height = 672;
    c.getContext('2d')!.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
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
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [status, setStatus] = useState<'all' | Done>('all');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Draft | null>(null);
  const [scanning, setScanning] = useState(false);
  const [movingLocation, setMovingLocation] = useState(false);
  const [locationLabels, setLocationLabels] = useState(false);
  const [labels, setLabels] = useState<Material[] | null>(null);
  const [starting, setStarting] = useState<{ item: Material; viaCamera: boolean } | null>(null);
  const toast = useToast();
  const recodedLegacyWorksheets = useRef(false);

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
    return (data ?? []).filter((m) => (kind === 'all' || m.kind === kind) && (status === 'all' || (status === 'done') === isDone(m.status))
      && (!words || [m.code, m.title, m.subject, m.author, m.location, m.isbn, m.page_text ?? '', ...(m.alt_codes ?? [])].some((v) => v.toLowerCase().includes(words))))
      // Not finished first, then the ones touched most recently.
      .sort((a, b) => Number(isDone(a.status)) - Number(isDone(b.status)) || (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at));
  }, [data, kind, status, q]);

  async function onScanned(code: string, viaCamera: boolean) {
    setScanning(false);
    try {
      const found = await get<Material>(`/api/materials/lookup/${encodeURIComponent(code)}`);
      setStarting({ item: found, viaCamera: viaCamera || found.kind !== 'book' });
    } catch {
      const isbn = code.replace(/[^0-9X]/gi, '');
      if (/^(97[89]\d{10}|\d{9}[\dX])$/i.test(isbn)) {
        // A book that is not in the list yet: start adding it with what the ISBN tells us.
        const info = await get<Partial<Material>>(`/api/materials/isbn/${isbn}`).catch(() => ({ isbn } as Partial<Material>));
        setEditing({ kind: 'book', title: info.title ?? '', ...info });
      } else toast(`등록되지 않은 코드예요: ${code}`, 'error');
    }
  }

  const counts = useMemo(() => Object.fromEntries(STATUS.map((s) => [s.value, (data ?? []).filter((m) => (kind === 'all' || m.kind === kind) && (s.value === 'done') === isDone(m.status)).length])), [data, kind]);

  return (
    <div className="page page-narrow materials-page">
      <div className="page-head">
        <div>
          <h1>자료함</h1>
          <p>책이나 프린트를 풀기 전에 바코드를 찍어요. 어디까지 했는지 보여 주고, 끝나면 공부 기록에 남아요.</p>
        </div>
        <div className="page-actions">
          <Link className="btn btn-primary" to="/scan"><ScanLine /> 스캔하고 시작</Link>
          <button className="btn" onClick={() => setMovingLocation(true)}><MapPin /> 위치 이동 스캔</button>
          <button className="btn" onClick={() => setLocationLabels(true)}><QrCode /> 위치 QR 인쇄</button>
          <button className="btn" onClick={() => setEditing({ kind: 'print', title: '' })}><FileText /> 프린트 추가</button>
          <button className="btn" onClick={() => setEditing({ kind: 'book', title: '' })}><BookOpen /> 책 추가</button>
          <button className="btn" onClick={() => setLabels(list.slice(0, 60))} disabled={!list.length}><Printer /> 라벨 인쇄</button>
        </div>
      </div>

      {!!todayPlan?.items.length && (
        <section className="panel panel-flush" style={{ marginBottom: 14 }}>
          <div className="panel-head"><h2>오늘 할 분량</h2><span className="muted small">목표일까지 남은 양을 날마다 나눠요</span></div>
          <TodayPlanList data={todayPlan} onOpen={(id) => { const m = data?.find((x) => x.id === id); if (m) setEditing(m); }} />
        </section>
      )}

      <Segmented<'all' | Kind> label="종류" value={kind} onChange={setKind} options={[{ value: 'all', label: '전체' }, { value: 'print', label: '프린트' }, { value: 'book', label: '책' }]} />
      <div className="row-wrap" style={{ margin: '10px 0' }}>
        <label className="input-icon grow" style={{ position: 'relative', flex: '1 1 200px' }}>
          <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }} />
          <input className="input" style={{ paddingLeft: 36, width: '100%' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름, 과목, 코드, 위치, 첫 장 글자로 찾기" aria-label="자료 찾기" />
        </label>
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
          <div className="mat-list">
            {list.map((m) => (
              <button key={m.id} className="mat-row" onClick={() => setEditing(m)}>
                <MatThumb m={m} />
                <span className="mat-main">
                  <b>{m.title}{(m.pass_no ?? 1) > 1 && <span className="mat-pass">{m.pass_no}회독</span>}</b>
                  {planById.get(m.id) && !isDone(m.status) && <span className="mat-plan-line">{planText(planById.get(m.id))}</span>}
                  <small>{[m.subject, m.kind === 'book' && (m.pages_done || m.pages_total) ? `${at(m, m.pages_done)}${m.pages_total ? ` / ${m.pages_total}${unitWord(m)}` : ''}` : '', m.location && `📍${m.location}`].filter(Boolean).join(' · ')}</small>
                  {m.kind === 'book' && m.pages_total ? <span className="mat-progress"><i style={{ width: `${Math.min(100, Math.round(((m.pages_done ?? 0) / m.pages_total) * 100))}%` }} /></span> : null}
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

      {editing && <MaterialDialog draft={editing} onClose={() => { setEditing(null); void refetch(); }} onPrint={(m) => setLabels([m])} />}
      {scanning && <ScanDialog onClose={() => setScanning(false)} onCode={onScanned} />}
      {movingLocation && <LocationBatchDialog onClose={() => setMovingLocation(false)} />}
      {locationLabels && <LocationLabelsDialog onClose={() => setLocationLabels(false)} />}
      {labels && <LabelsDialog items={labels} onClose={() => setLabels(null)} />}
      {starting && <StartDialog item={starting.item} viaCamera={starting.viaCamera} onClose={() => setStarting(null)} onEdit={() => { setEditing(starting.item); setStarting(null); }} />}
    </div>
  );
}

function MaterialDialog({ draft, onClose, onPrint }: { draft: Draft; onClose: () => void; onPrint: (m: Material) => void }) {
  const run = useAction();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>({ subject: '', location: '', status: 'new', note: '', isbn: '', author: '', publisher: '', lent_to: '', ...draft });
  const [scanIsbn, setScanIsbn] = useState(false);
  const [scanAlt, setScanAlt] = useState(false);
  const [reading, setReading] = useState(false);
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

  async function save(e: FormEvent) {
    e.preventDefault();
    const body = { ...d, pages_total: d.pages_total ? Number(d.pages_total) : null, pages_done: d.pages_done != null && d.pages_done !== ('' as unknown) ? Number(d.pages_done) : null };
    const row = await run(async () => {
      const r = await (saved ? patch<Material>(`/api/materials/${draft.id}`, body) : post<Material>('/api/materials', body));
      return coverPhoto ? put<Material>(`/api/materials/${r.id}/cover`, { data: coverPhoto }) : r;
    }, saved ? '저장했어요.' : '추가했어요. 라벨을 인쇄해 붙여 두세요.');
    if (row) {
      void qc.invalidateQueries({ queryKey: ['materials'] });
      if (!saved) onPrint(row);
      onClose();
    }
  }

  const isBook = d.kind === 'book';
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
        {isBook && (
          <div className="mat-cover-preview">
            <MatThumb m={{ kind: 'book', title: d.title, subject: d.subject ?? '', cover_url: coverPhoto ?? d.cover_url ?? '' }} large />
            <div className="mat-cover-actions">
              <label className="btn btn-sm">
                <Camera /> 표지 찍기
                <input type="file" accept="image/*" capture="environment" hidden onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  try {
                    setCoverPhoto(await coverJpeg(f));
                    // The words on the cover (title, publisher) let the scanner find this book from a photo too.
                    if (!d.page_text) void readText(f).then((t) => { if (t.replace(/\s/g, '').length >= 6) set('page_text', t); }).catch(() => undefined);
                  } catch { toast('사진을 읽지 못했어요.', 'error'); }
                }} />
              </label>
              {(coverPhoto || d.cover_url) && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setCoverPhoto(null); set('cover_url', ''); }}>표지 지우기</button>}
            </div>
          </div>
        )}
        {saved && draft.code && <div className="mat-barcode"><Barcode value={draft.code} /><code>{draft.code}</code></div>}
        {isBook && (
          <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
            <Field label="ISBN (책 뒤 바코드)" className="grow"><input className="input" inputMode="numeric" value={d.isbn ?? ''} onChange={(e) => set('isbn', e.target.value)} placeholder="9788967471234" /></Field>
            <button type="button" className="btn" onClick={() => setScanIsbn(true)}><ScanLine /> 찍기</button>
            <button type="button" className="btn" disabled={!(d.isbn ?? '').replace(/\D/g, '')} onClick={() => fillFromIsbn()}>정보 가져오기</button>
          </div>
        )}
        <Field label={isBook ? '책 이름' : '프린트 이름'}><input className="input" value={d.title} onChange={(e) => set('title', e.target.value)} required maxLength={200} placeholder={isBook ? '쎈 수학 3-2' : '수학 3단원 형성평가'} /></Field>
        <div className="grid-2">
          <Field label="과목"><input className="input" value={d.subject ?? ''} onChange={(e) => set('subject', e.target.value)} maxLength={40} placeholder="수학" /></Field>
          <Field label="보관 위치"><LocationPicker value={d.location ?? ''} onChange={(v) => set('location', v)} /></Field>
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
        <div className="grid-2">
          <Field label={byRound(d) ? '푼 회차' : isBook ? '읽은 쪽' : '푼 쪽'}><input className="input" type="number" min={0} value={d.pages_done ?? ''} onChange={(e) => set('pages_done', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label={byRound(d) ? '전체 회차' : '전체 쪽'}><input className="input" type="number" min={0} value={d.pages_total ?? ''} onChange={(e) => set('pages_total', e.target.value === '' ? null : Number(e.target.value))} /></Field>
        </div>
        <ExamLink d={d} set={set} />
        {!d.exam_id && <Field label="언제까지 끝낼까요?" hint={d.target_date ? (d.pages_total ? '남은 양을 오늘부터 그날까지 나눠 하루 분량을 알려 줘요. 못 한 날은 남은 날에 다시 나눠요.' : '전체 쪽(또는 회차)이나 단원을 넣어야 하루 분량을 계산해요.') : '정하면 하루에 얼마나 하면 되는지 알려 줘요.'}>
          <div className="row">
            <input className="input grow" type="date" value={d.target_date ?? ''} onChange={(e) => set('target_date', e.target.value || null)} />
            {d.target_date && <button type="button" className="btn btn-sm btn-ghost" onClick={() => set('target_date', null)}>없음</button>}
          </div>
        </Field>}
        {saved && draft.code && <NfcTag code={draft.code} />}
        {saved && <LinkedTasks m={{ ...(draft as Material), ...d } as Material} />}
        {saved && <DaysCalendar materialId={draft.id!} unit={unitWord(d)} />}
        {saved && <UnitsEditor materialId={draft.id!} />}
        {saved && isBook && <PassRow m={draft as Material} onDone={onClose} />}
        {!isBook && (
          <div className="field"><span>라벨을 못 붙일 때</span>
            <div className="mat-alt">
              <label className="btn btn-sm">
                <Camera /> {reading ? '글자 읽는 중…' : d.page_text ? '첫 장 다시 찍기' : '첫 장 찍어 두기'}
                <input type="file" accept="image/*" capture="environment" hidden disabled={reading} onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  setReading(true);
                  try {
                    const text = await readText(f);
                    if (text.replace(/\s/g, '').length < 8) toast('글자를 거의 못 읽었어요. 밝은 곳에서 페이지가 화면에 가득 차게 다시 찍어 주세요.', 'error');
                    else { set('page_text', text); toast('첫 장 글자를 읽었어요. 저장하면 페이지 사진으로 찾을 수 있어요.'); }
                  } catch (err) { if (!reloadIfStale(err)) toast('사진을 읽지 못했어요.', 'error'); } finally { setReading(false); }
                }} />
              </label>
              <button type="button" className="btn btn-sm" onClick={() => setScanAlt(true)}><QrCode /> 학습지에 있는 QR·바코드 연결</button>
            </div>
            <small className="muted">{d.page_text ? `✓ 첫 장 글자 저장됨 (“${d.page_text.replace(/\s+/g, ' ').slice(0, 24)}…”) · ` : ''}여백이 없으면 첫 장을 찍어 두거나 학습지에 원래 있는 QR·바코드를 연결하세요. 구석에 {draft.code || '코드'}를 손으로 적고 직접 입력해도 돼요.</small>
            {!!d.alt_codes?.length && (
              <div className="row-wrap">{d.alt_codes.map((c) => (
                <span key={c} className="mat-code-chip">{c.length > 28 ? `${c.slice(0, 28)}…` : c}<button type="button" aria-label="연결 해제" onClick={() => set('alt_codes', d.alt_codes!.filter((x) => x !== c))}><X size={12} /></button></span>
              ))}</div>
            )}
          </div>
        )}
        <Field label="메모"><textarea className="textarea" rows={2} value={d.note ?? ''} onChange={(e) => set('note', e.target.value)} maxLength={2000} /></Field>
      </form>
      {scanAlt && <ScanDialog title="학습지에 이미 있는 QR·바코드 찍기" onClose={() => setScanAlt(false)} onCode={(code: string) => {
        setScanAlt(false);
        setD((x) => ({ ...x, alt_codes: [...new Set([...(x.alt_codes ?? []), code])].slice(0, 11) }));
        toast('연결했어요. 저장하면 이 코드로도 찾아요.');
      }} />}
      {scanIsbn && <ScanDialog title="책 뒤 ISBN 바코드 찍기" onClose={() => setScanIsbn(false)} onCode={(code: string) => { setScanIsbn(false); set('isbn', code); void fillFromIsbn(code); }} />}
    </Dialog>
  );
}

/** Camera barcode reader (ZXing, loaded only when opened). Reads Code 128 labels and EAN-13 ISBNs. */
/** Camera barcode reader (ZXing, loaded only when shown). Reads Code 128 labels and EAN-13 ISBNs; a code can also be typed. */
export function Scanner({ onCode, onPhoto, hint = '라벨이나 책 뒤 바코드를 네모 안에 맞춰 주세요.', continuous = false }: { onCode: (code: string, viaCamera: boolean) => void; onPhoto?: (video: HTMLVideoElement) => Promise<void>; hint?: string; continuous?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [reading, setReading] = useState(false);
  const [focusDistance, setFocusDistance] = useState<number | null>(null);
  const [focusMessage, setFocusMessage] = useState('');
  const done = useRef(false);
  // The latest handler, so a parent re-render does not restart the camera.
  const handler = useRef(onCode);
  handler.current = onCode;

  const [cam, setCam] = useState<ScanControls | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    let controls: ScanControls | undefined;
    let cancelled = false;
    (async () => {
      try {
        const { startScanner } = await import('../lib/scan');
        if (cancelled || !video.current) return;
        controls = await startScanner(video.current, (text) => {
          if (!continuous && done.current) return;
          if (!continuous) done.current = true;
          navigator.vibrate?.(30);
          handler.current(text, true);
        }, { continuous });
        if (cancelled) controls.stop();
        else {
          setCam(controls);
          setFocusDistance(controls.focus?.distance?.value ?? null);
          setFocusMessage(controls.focus?.autofocusAvailable
            ? '자동 초점이 활성화됐어요.'
            : '자동 초점 응답이 없어요. 아래 버튼으로 다시 시도해 보세요.');
        }
      } catch (e) {
        setError((e as Error)?.name === 'NotAllowedError' ? '카메라 권한이 필요해요. 사이트 설정에서 카메라를 허용해 주세요.' : '카메라를 열지 못했어요. 아래에 코드를 직접 입력해도 돼요.');
      }
    })();
    return () => { cancelled = true; controls?.stop(); };
  }, [continuous]);

  async function refocus() {
    if (!cam?.focus) return;
    const ok = await cam.focus.autofocus();
    setFocusMessage(ok
      ? '중앙 QR에 자동 초점을 다시 맞췄어요.'
      : '카메라가 자동 초점 명령에 응답하지 않아요. 렌즈 테두리를 손으로 돌릴 수 있는 모델인지 확인해 주세요.');
  }

  async function changeFocus(value: number) {
    if (!cam?.focus?.distance) return;
    setFocusDistance(value);
    const ok = await cam.focus.distance.set(value);
    setFocusMessage(ok ? `초점 거리 ${value.toFixed(2)}로 설정했어요.` : '수동 초점 설정을 적용하지 못했어요.');
  }

  return (
    <div className="stack">
      <div className="scan-box">
        <video ref={video} playsInline muted />
        <span className="scan-frame" /><span className="scan-line" />
        {(cam?.torch || cam?.zoom || cam?.focus) && (
          <div className="scan-tools">
            {cam.focus?.supported && <button type="button" onClick={() => void refocus()}>중앙 초점 맞추기</button>}
            {cam.torch && <button type="button" aria-pressed={torchOn} onClick={async () => { await cam.torch!(!torchOn).catch(() => undefined); setTorchOn(!torchOn); }}>{torchOn ? '플래시 끄기' : '플래시'}</button>}
            {cam.zoom && <button type="button" aria-pressed={zoomed} onClick={async () => { const z = cam.zoom!; await z.set(zoomed ? z.min : Math.min(z.max, Math.max(z.min, 2))).catch(() => undefined); setZoomed(!zoomed); }}>{zoomed ? '1×' : '2×'}</button>}
          </div>
        )}
      </div>
      {cam?.focus?.distance && focusDistance != null && (
        <label className="field">
          <span className="between"><span>수동 초점</span><b>{focusDistance.toFixed(2)}</b></span>
          <input
            type="range"
            min={cam.focus.distance.min}
            max={cam.focus.distance.max}
            step={cam.focus.distance.step}
            value={focusDistance}
            onChange={(e) => void changeFocus(Number(e.target.value))}
          />
          <small className="muted">QR 테두리가 가장 선명해지는 지점으로 조절하세요.</small>
        </label>
      )}
      {focusMessage && <p className="small muted" role="status">{focusMessage}</p>}
      {error ? <p className="small danger-text">{error}</p> : <p className="small muted">{hint} 너무 가까우면 초점이 안 맞아요. 한 뼘쯤 떨어뜨려 주세요.</p>}
      {onPhoto && !error && (
        <button type="button" className="btn btn-block" disabled={reading} onClick={async () => {
          if (!video.current) return;
          setReading(true);
          try { await onPhoto(video.current); } finally { setReading(false); }
        }}><Camera /> {reading ? '페이지 글자 읽는 중… (처음엔 몇 초 걸려요)' : '라벨이 없으면: 첫 장이나 표지를 비추고 글자로 찾기'}</button>
      )}
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) handler.current(typed.trim(), false); }}>
        <input className="input grow" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="P-0001 또는 ISBN" aria-label="코드 직접 입력" />
        <button className="btn">찾기</button>
      </form>
    </div>
  );
}
function ScanDialog({ onClose, onCode, title = '바코드 스캔' }: { onClose: () => void; onCode: (code: string, viaCamera: boolean) => void; title?: string }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <Scanner onCode={onCode} />
    </Dialog>
  );
}

/**
 * Batch location changes: scan a location QR (ITPLOC:<encoded name>) once, then scan any number of item labels.
 * The user's existing materials and settings APIs remain the source of truth; no separate inventory is created.
 */
function LocationBatchDialog({ onClose }: { onClose: () => void }) {
  const { settings, refresh } = useSession();
  const { data: items } = useQuery({ queryKey: ['materials'], queryFn: () => get<Material[]>('/api/materials') });
  const qc = useQueryClient();
  const toast = useToast();
  const [destination, setDestination] = useState('');
  const [lastResult, setLastResult] = useState('보관 위치 QR을 먼저 찍거나 아래에서 위치를 선택하세요.');
  const busy = useRef(false);
  const queue = useRef<{ code: string; destination: string }[]>([]);
  const lastScan = useRef({ code: '', at: 0 });
  const saved = settings.materialLocations ?? [];
  const options = [...new Set([...saved, ...(items ?? []).map((m) => m.location).filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'ko'));

  async function setTarget(name: string) {
    const value = name.trim().slice(0, 80);
    if (!value) return;
    setDestination(value);
    setLastResult(`목적지: ${value} · 이제 책 라벨을 차례로 찍으세요.`);
    if (!saved.includes(value)) {
      try {
        await patch('/api/settings', { materialLocations: [...new Set([...saved, value])] });
        refresh();
      } catch {
        // The location is still usable for this move; it can be saved from the item's editor later.
      }
    }
  }

  async function processQueue() {
    if (busy.current) return;
    const next = queue.current.shift();
    if (!next) return;
    busy.current = true;
    try {
      const item = await get<Material>(`/api/materials/lookup/${encodeURIComponent(next.code)}`);
      if (item.location === next.destination) {
        setLastResult(`${item.title} · 이미 ${next.destination}에 있어요.`);
        toast('이미 해당 위치로 등록되어 있어요.');
      } else {
        await patch<Material>(`/api/materials/${item.id}`, { location: next.destination });
        setLastResult(`${item.title} → ${next.destination}`);
        toast(`${item.title} 위치를 바꿨어요.`);
        void qc.invalidateQueries({ queryKey: ['materials'] });
      }
      navigator.vibrate?.(35);
    } catch (error) {
      const message = error instanceof Error ? error.message : '자료를 찾지 못했어요.';
      setLastResult(message);
      toast(message, 'error');
    } finally {
      busy.current = false;
      if (queue.current.length) void processQueue();
    }
  }

  async function handleCode(code: string) {
    const raw = code.trim();
    if (!raw) return;
    const now = Date.now();
    if (lastScan.current.code === raw && now - lastScan.current.at < 1800) return;
    lastScan.current = { code: raw, at: now };
    if (raw.startsWith('ITPLOC:')) {
      let name = '';
      try { name = decodeURIComponent(raw.slice(7)); } catch { name = ''; }
      if (!name.trim()) { toast('위치 QR을 읽지 못했어요.', 'error'); return; }
      await setTarget(name);
      navigator.vibrate?.(45);
      return;
    }
    const target = destination;
    if (!target) {
      toast('먼저 위치 QR을 찍거나 보관 위치를 선택해 주세요.', 'error');
      return;
    }
    // Queue quick scans while a previous item is being saved, so a fast scan is not lost.
    queue.current.push({ code: raw, destination: target });
    void processQueue();
  }

  return (
    <Dialog title="책 보관 위치 이동" onClose={onClose}>
      <div className="stack">
        <div className="notice notice-info small">1. 위치 QR을 한 번 찍어요. 2. 옮길 책의 QR을 연속으로 찍어요. 각 책의 현재 정보와 진도는 그대로 두고 위치만 바꿔요.</div>
        <label className="field">
          <span>이동할 보관 위치</span>
          <select className="select" value={destination} onChange={(e) => void setTarget(e.target.value)}>
            <option value="">위치 QR을 찍거나 선택하세요</option>
            {options.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <div className="mat-insight" role="status"><b>{lastResult}</b></div>
        <Scanner continuous hint={destination ? `현재 목적지: ${destination} · 책 라벨을 차례대로 비춰 주세요. 다른 위치 QR을 찍으면 목적지가 바뀝니다.` : '먼저 위치 QR을 비춰 주세요. 위치를 선택한 뒤 책 라벨을 연속으로 찍어도 돼요.'} onCode={(code) => { void handleCode(code); }} />
      </div>
    </Dialog>
  );
}

/** Print QR labels for saved home locations. These labels are distinct from book QR codes. */
function LocationLabelsDialog({ onClose }: { onClose: () => void }) {
  const { settings, refresh } = useSession();
  const run = useAction();
  const [name, setName] = useState('');
  const [ready, setReady] = useState<Set<string>>(() => new Set());
  const saved = [...new Set(settings.materialLocations ?? [])];
  const printReady = saved.length > 0 && saved.every((value) => ready.has(value));

  async function addLocation(e: FormEvent) {
    e.preventDefault();
    const value = name.trim();
    if (!value || value.length > 80 || saved.includes(value)) return;
    if (await run(() => patch('/api/settings', { materialLocations: [...saved, value] }), '보관 위치를 저장했어요.')) {
      setName('');
      setReady(new Set());
      refresh();
    }
  }

  return (
    <Dialog title="보관 위치 QR 인쇄" onClose={onClose} footer={<><button className="btn" onClick={onClose}>닫기</button><button className="btn btn-primary" disabled={!printReady} onClick={() => window.print()}><Printer /> {printReady ? '위치 라벨 인쇄' : 'QR 준비 중…'}</button></>}>
      <div className="stack">
        <p className="small muted">책장·서랍·가방처럼 집에서 자주 쓰는 위치를 저장하고 QR로 출력해 붙여 두세요. 기존 책 라벨과 다른 위치 전용 QR이에요.</p>
        <form className="row" onSubmit={addLocation}>
          <input className="input grow" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="예: 책장 A · 2단" aria-label="새 보관 위치" />
          <button className="btn" disabled={!name.trim() || name.trim().length > 80 || saved.includes(name.trim())}>위치 추가</button>
        </form>
        {!saved.length ? <p className="notice notice-warn small">먼저 보관 위치를 하나 추가해 주세요.</p> : <p className="small muted">등록된 위치 {saved.length}개 · 모두 인쇄해 붙일 수 있어요.</p>}
      </div>
      {createPortal(
        <div className="label-sheet ls-qr" aria-hidden>
          {saved.map((value) => (
            <div key={value} className="label label-qr-only">
              <div className="label-qr-frame"><Qr value={`ITPLOC:${encodeURIComponent(value)}`} readinessKey={value} onReady={(key) => setReady((old) => old.has(key) ? old : new Set(old).add(key))} onError={() => undefined} /></div>
              <div className="label-qr-caption"><b>{value}</b><small>INFOtype 보관 위치</small></div>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </Dialog>
  );
}

/** Label sheet: one label per item (barcode, code, name, subject), printed on plain paper or label stickers. */
function LabelsDialog({ items, onClose }: { items: Material[]; onClose: () => void }) {
  type LabelSize = 'normal' | 'small' | 'qr';
  const [picked, setPicked] = useState(() => new Set(items.map((m) => m.id)));
  const chosen = items.filter((m) => picked.has(m.id));
  const [size, setSize] = useState<LabelSize>(() => {
    try {
      const saved = localStorage.getItem('label-size');
      return saved === 'normal' || saved === 'small' || saved === 'qr' ? saved : 'normal';
    } catch { return 'normal'; }
  });
  const [readyAssets, setReadyAssets] = useState<Set<string>>(() => new Set());
  const [failedAssets, setFailedAssets] = useState<Set<string>>(() => new Set());
  const pick = (v: LabelSize) => {
    setSize(v);
    setReadyAssets(new Set());
    setFailedAssets(new Set());
    try { localStorage.setItem('label-size', v); } catch { /* ignore */ }
  };
  const togglePicked = (id: string) => {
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
    normal: 'A4 한 장에 24개(3×8). QR과 일반 크기 바코드가 함께 들어가요.',
    small: 'A4 한 장에 65개(5×13). QR과 작은 바코드를 함께 넣고 자료 이름은 생략해요.',
    qr: '정사각형 테두리 안에 QR을 넣고, 아래에 자료 이름과 과목을 표시해요.',
  } as const;
  return (
    <Dialog title="바코드 라벨 인쇄" onClose={onClose} footer={<><button className="btn" onClick={onClose}>닫기</button><button className="btn btn-primary" disabled={!printReady} onClick={() => window.print()}><Printer /> {printReady ? `${chosen.length}장 인쇄` : failedAssets.size ? '코드 생성 실패' : '코드 준비 중…'}</button></>}>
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
          {chosen.map((m) => size === 'qr' ? (
            <div key={m.id} className="label label-qr-only">
              <div className="label-qr-frame">
                <Qr value={m.code} readinessKey={`${m.id}:qr-only`} onReady={markReady} onError={markFailed} />
              </div>
              <div className="label-qr-caption">
                <b>{m.title}</b>
                <small>{[m.subject, KIND_LABEL[m.kind]].filter(Boolean).join(' · ')}</small>
              </div>
            </div>
          ) : (
            <div key={m.id} className={`label label-${size}`}>
              <Qr value={m.code} readinessKey={`${m.id}:${size}-qr`} onReady={markReady} onError={markFailed} />
              <div className="label-side">
                <Barcode
                  value={m.code}
                  height={size === 'small' ? 13 : 34}
                  width={size === 'small' ? 1 : 2}
                  margin={size === 'small' ? 1 : 12}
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

/**
 * After a scan: where this book or printout was left last time, and the button to start.
 * Starting needs the camera scan (a typed code only shows the details), so every sitting begins at the real item.
 */
function StartDialog({ item, viaCamera, onClose, onEdit }: { item: Material; viaCamera: boolean; onClose: () => void; onEdit: () => void }) {
  const run = useAction();
  const qc = useQueryClient();
  const { data: history } = useQuery({ queryKey: ['material-history', item.id], queryFn: () => get<Sitting[]>(`/api/materials/${item.id}/history`) });
  const { data: insight } = useQuery({ queryKey: ['material-insight', item.id], queryFn: () => get<Insight>(`/api/materials/${item.id}/insight`) });
  const isBook = item.kind === 'book';
  const last = history?.[0];
  const pct = item.pages_total ? Math.min(100, Math.round(((item.pages_done ?? 0) / item.pages_total) * 100)) : null;

  async function start() {
    if (await run(() => post(`/api/materials/${item.id}/start`, {}), isBook ? `${startLabel(item)}해요.` : '시작해요.')) {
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
      <div className="stack">
        <div className="start-head">
          <MatThumb m={item} />
          <div>
            <b>{item.title}</b>
            <small>{[item.subject, item.location && `📍${item.location}`, statusLabel(item)].filter(Boolean).join(' · ')}</small>
          </div>
        </div>
        {isBook && (
          <div className="start-progress">
            <div className="between"><b>{at(item, item.pages_done)}까지 했어요</b>{item.pages_total ? <span className="muted small">{item.pages_total}{unitWord(item)} 중 {pct}%</span> : null}</div>
            {pct != null && <span className="mat-progress" style={{ maxWidth: 'none', height: 8 }}><i style={{ width: `${pct}%` }} /></span>}
          </div>
        )}
        <InsightView data={insight} />
        {last?.note && <p className="mat-last-note">📝 {last.note}</p>}
        <div className="small muted">
          {last ? `지난번 ${shortDay(last.started_at)} · ${last.minutes ?? 0}분${isBook && last.page_to != null ? ` · ${span(item, last.page_from ?? 0, last.page_to)}` : ''}` : '처음 시작해요.'}
        </div>
        {history && history.length > 1 && (
          <ul className="start-history">
            {history.slice(1, 4).map((h) => <li key={h.id}><span>{shortDay(h.started_at)}</span><span>{h.minutes ?? 0}분</span>{isBook && <span>{span(item, h.page_from, h.page_to)}</span>}{h.note && <span className="muted">📝 {h.note}</span>}</li>)}
          </ul>
        )}
        {viaCamera ? (
          <button className="btn btn-primary btn-lg btn-block" onClick={start}>{isBook ? startLabel(item) : '풀기 시작'}</button>
        ) : (
          <p className="notice notice-warn small">공부 시작은 바코드를 카메라로 찍어야 해요. 직접 입력한 코드로는 정보만 볼 수 있어요.</p>
        )}
        {!isDone(item.status) && <button className="btn btn-sm" onClick={() => quickStatus('done')}>완료로 표시</button>}
        <button className="btn btn-ghost btn-sm" onClick={onEdit}>정보 수정·라벨</button>
      </div>
    </Dialog>
  );
}

/**
 * 보관 위치: pick one of the saved places (파란 파일, 책장 2칸 …) or add a new one, which is kept for next time.
 * The list is the saved places plus any place already used in 자료함.
 */
function LocationPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { settings, refresh } = useSession();
  const run = useAction();
  const { data: items } = useQuery({ queryKey: ['materials'], queryFn: () => get<Material[]>('/api/materials') });
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const saved = settings.materialLocations ?? [];
  const options = [...new Set([...saved, ...(items ?? []).map((m) => m.location).filter(Boolean), ...(value ? [value] : [])])];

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
        <input className="input grow" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="예: 파란 파일, 책장 2칸"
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
