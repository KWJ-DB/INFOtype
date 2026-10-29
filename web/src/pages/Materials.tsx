import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, FileText, Printer, ScanLine, Search, Trash2 } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { Dialog, Empty, Field, Segmented, Skeleton, useAction, useConfirm, useToast } from '../components/ui';

type Kind = 'print' | 'book' | 'other';
type Status = 'new' | 'doing' | 'done' | 'filed';
export type Material = {
  id: string; kind: Kind; code: string; title: string; subject: string; isbn: string; author: string; publisher: string;
  cover_url: string; received_on: string | null; status: Status; location: string; pages_total: number | null; pages_done: number | null;
  lent_to: string; note: string; created_at: string;
};
type Draft = Partial<Material> & { kind: Kind; title: string };

const STATUS: { value: Status; label: string; book: string }[] = [
  { value: 'new', label: '받음', book: '읽기 전' },
  { value: 'doing', label: '푸는 중', book: '읽는 중' },
  { value: 'done', label: '다 함', book: '다 읽음' },
  { value: 'filed', label: '보관', book: '보관' },
];
const statusLabel = (m: Pick<Material, 'kind' | 'status'>) => STATUS.find((s) => s.value === m.status)?.[m.kind === 'book' ? 'book' : 'label'] ?? '';
const KIND_LABEL: Record<Kind, string> = { print: '프린트', book: '책', other: '기타' };

/** A barcode (Code 128) for a label, drawn by JsBarcode into an SVG. Loaded only when needed. */
function Barcode({ value, height = 44 }: { value: string; height?: number }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    let alive = true;
    void import('jsbarcode').then(({ default: JsBarcode }) => {
      if (alive && ref.current) JsBarcode(ref.current, value, { format: 'CODE128', height, width: 1.8, margin: 0, displayValue: false, background: 'transparent', lineColor: '#111' });
    });
    return () => { alive = false; };
  }, [value, height]);
  return <svg ref={ref} aria-label={`바코드 ${value}`} />;
}

/**
 * 자료함 — every printout and book gets its own barcode label (P-0001, B-0001 …).
 * Stick the label on, scan it later with the phone camera to find the item, see where it is kept and mark its progress.
 * Books can be added by scanning the ISBN barcode on the back cover.
 */
export default function Materials() {
  const { data, isLoading, refetch } = useQuery({ queryKey: ['materials'], queryFn: () => get<Material[]>('/api/materials') });
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [status, setStatus] = useState<'all' | Status>('all');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Draft | null>(null);
  const [scanning, setScanning] = useState(false);
  const [labels, setLabels] = useState<Material[] | null>(null);
  const toast = useToast();

  const list = useMemo(() => {
    const words = q.trim().toLowerCase();
    return (data ?? []).filter((m) => (kind === 'all' || m.kind === kind) && (status === 'all' || m.status === status)
      && (!words || [m.code, m.title, m.subject, m.author, m.location, m.isbn].some((v) => v.toLowerCase().includes(words))));
  }, [data, kind, status, q]);

  async function onScanned(code: string) {
    setScanning(false);
    try {
      const found = await get<Material>(`/api/materials/lookup/${encodeURIComponent(code)}`);
      setEditing(found);
      toast(`${found.code} ${found.title}`);
    } catch {
      const isbn = code.replace(/[^0-9X]/gi, '');
      if (/^(97[89]\d{10}|\d{9}[\dX])$/i.test(isbn)) {
        // A book that is not in the list yet: start adding it with what the ISBN tells us.
        const info = await get<Partial<Material>>(`/api/materials/isbn/${isbn}`).catch(() => ({ isbn } as Partial<Material>));
        setEditing({ kind: 'book', title: info.title ?? '', ...info });
      } else toast(`등록되지 않은 코드예요: ${code}`, 'error');
    }
  }

  const counts = useMemo(() => Object.fromEntries(STATUS.map((s) => [s.value, (data ?? []).filter((m) => (kind === 'all' || m.kind === kind) && m.status === s.value).length])), [data, kind]);

  return (
    <div className="page page-narrow materials-page">
      <div className="page-head">
        <div>
          <h1>자료함</h1>
          <p>프린트와 책마다 바코드를 붙여 두고, 폰으로 찍으면 바로 찾아요.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-primary" onClick={() => setScanning(true)}><ScanLine /> 바코드 스캔</button>
          <button className="btn" onClick={() => setEditing({ kind: 'print', title: '' })}><FileText /> 프린트 추가</button>
          <button className="btn" onClick={() => setEditing({ kind: 'book', title: '' })}><BookOpen /> 책 추가</button>
          <button className="btn" onClick={() => setLabels(list.slice(0, 60))} disabled={!list.length}><Printer /> 라벨 인쇄</button>
        </div>
      </div>

      <Segmented<'all' | Kind> label="종류" value={kind} onChange={setKind} options={[{ value: 'all', label: '전체' }, { value: 'print', label: '프린트' }, { value: 'book', label: '책' }]} />
      <div className="row-wrap" style={{ margin: '10px 0' }}>
        <label className="input-icon grow" style={{ position: 'relative', flex: '1 1 200px' }}>
          <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }} />
          <input className="input" style={{ paddingLeft: 36, width: '100%' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름, 과목, 코드, 보관 위치로 찾기" aria-label="자료 찾기" />
        </label>
      </div>
      <div className="mat-chips">
        <button className={status === 'all' ? 'on' : ''} onClick={() => setStatus('all')}>전부</button>
        {STATUS.map((s) => <button key={s.value} className={status === s.value ? 'on' : ''} onClick={() => setStatus(s.value)}>{kind === 'book' ? s.book : s.label} {counts[s.value] || 0}</button>)}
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
                {m.kind === 'book' && m.cover_url ? <img className="mat-cover" src={m.cover_url} alt="" loading="lazy" /> : <span className={`mat-icon k-${m.kind}`}>{m.kind === 'book' ? <BookOpen size={18} /> : <FileText size={18} />}</span>}
                <span className="mat-main">
                  <b>{m.title}</b>
                  <small>{[m.subject, m.kind === 'book' ? m.author : '', m.location && `📍${m.location}`, m.lent_to && `빌려줌: ${m.lent_to}`].filter(Boolean).join(' · ')}</small>
                  {m.kind === 'book' && m.pages_total ? <span className="mat-progress"><i style={{ width: `${Math.min(100, Math.round(((m.pages_done ?? 0) / m.pages_total) * 100))}%` }} /></span> : null}
                </span>
                <span className="mat-side">
                  <code>{m.code}</code>
                  <span className={`mat-status s-${m.status}`}>{statusLabel(m)}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {editing && <MaterialDialog draft={editing} onClose={() => { setEditing(null); void refetch(); }} onPrint={(m) => setLabels([m])} />}
      {scanning && <ScanDialog onClose={() => setScanning(false)} onCode={onScanned} />}
      {labels && <LabelsDialog items={labels} onClose={() => setLabels(null)} />}
    </div>
  );
}

function MaterialDialog({ draft, onClose, onPrint }: { draft: Draft; onClose: () => void; onPrint: (m: Material) => void }) {
  const run = useAction();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>({ subject: '', location: '', status: 'new', note: '', isbn: '', author: '', publisher: '', lent_to: '', ...draft });
  const [scanIsbn, setScanIsbn] = useState(false);
  const saved = Boolean(draft.id);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  async function fillFromIsbn(isbn = d.isbn ?? '') {
    const info = await run(() => get<Partial<Material>>(`/api/materials/isbn/${encodeURIComponent(isbn)}`));
    if (info) setD((x) => ({ ...x, ...info, title: info.title || x.title }));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const body = { ...d, pages_total: d.pages_total ? Number(d.pages_total) : null, pages_done: d.pages_done != null && d.pages_done !== ('' as unknown) ? Number(d.pages_done) : null };
    const row = await run(() => (saved ? patch<Material>(`/api/materials/${draft.id}`, body) : post<Material>('/api/materials', body)), saved ? '저장했어요.' : '추가했어요. 라벨을 인쇄해 붙여 두세요.');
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
          <Field label="보관 위치"><input className="input" value={d.location ?? ''} onChange={(e) => set('location', e.target.value)} maxLength={80} placeholder="파란 파일, 책장 2칸" /></Field>
        </div>
        {isBook && (
          <div className="grid-2">
            <Field label="지은이"><input className="input" value={d.author ?? ''} onChange={(e) => set('author', e.target.value)} maxLength={120} /></Field>
            <Field label="출판사"><input className="input" value={d.publisher ?? ''} onChange={(e) => set('publisher', e.target.value)} maxLength={120} /></Field>
          </div>
        )}
        <div className="field"><span>상태</span>
          <div className="row-wrap">
            {STATUS.map((s) => <button type="button" key={s.value} className={`btn btn-sm ${d.status === s.value ? 'btn-primary' : ''}`} aria-pressed={d.status === s.value} onClick={() => set('status', s.value)}>{isBook ? s.book : s.label}</button>)}
          </div>
        </div>
        <div className="grid-2">
          <Field label={isBook ? '읽은 쪽' : '푼 쪽'}><input className="input" type="number" min={0} value={d.pages_done ?? ''} onChange={(e) => set('pages_done', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label="전체 쪽"><input className="input" type="number" min={0} value={d.pages_total ?? ''} onChange={(e) => set('pages_total', e.target.value === '' ? null : Number(e.target.value))} /></Field>
        </div>
        <Field label="빌려준 사람" hint="돌려받으면 비워 주세요."><input className="input" value={d.lent_to ?? ''} onChange={(e) => set('lent_to', e.target.value)} maxLength={60} /></Field>
        <Field label="메모"><textarea className="textarea" rows={2} value={d.note ?? ''} onChange={(e) => set('note', e.target.value)} maxLength={2000} /></Field>
      </form>
      {scanIsbn && <ScanDialog title="책 뒤 ISBN 바코드 찍기" onClose={() => setScanIsbn(false)} onCode={(code) => { setScanIsbn(false); set('isbn', code); void fillFromIsbn(code); }} />}
    </Dialog>
  );
}

/** Camera barcode reader (ZXing, loaded only when opened). Reads Code 128 labels and EAN-13 ISBNs. */
function ScanDialog({ onClose, onCode, title = '바코드 스캔' }: { onClose: () => void; onCode: (code: string) => void; title?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const done = useRef(false);

  useEffect(() => {
    let controls: { stop: () => void } | undefined;
    let cancelled = false;
    (async () => {
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        const reader = new BrowserMultiFormatReader();
        if (cancelled || !video.current) return;
        controls = await reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } } }, video.current, (result) => {
          if (result && !done.current) {
            done.current = true;
            navigator.vibrate?.(30);
            controls?.stop();
            onCode(result.getText().trim());
          }
        });
        if (cancelled) controls.stop();
      } catch (e) {
        setError((e as Error)?.name === 'NotAllowedError' ? '카메라 권한이 필요해요. 설정에서 사파리 카메라를 허용해 주세요.' : '카메라를 열지 못했어요. 아래에 코드를 직접 입력해도 돼요.');
      }
    })();
    return () => { cancelled = true; controls?.stop(); };
  }, [onCode]);

  return (
    <Dialog title={title} onClose={onClose}>
      <div className="stack">
        <div className="scan-box"><video ref={video} playsInline muted /><span className="scan-line" /></div>
        {error ? <p className="small danger-text">{error}</p> : <p className="small muted">라벨이나 책 뒤 바코드를 네모 안에 맞춰 주세요.</p>}
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) onCode(typed.trim()); }}>
          <input className="input grow" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="P-0001 또는 ISBN" aria-label="코드 직접 입력" />
          <button className="btn">찾기</button>
        </form>
      </div>
    </Dialog>
  );
}

/** Label sheet: one label per item (barcode, code, name, subject), printed on plain paper or label stickers. */
function LabelsDialog({ items, onClose }: { items: Material[]; onClose: () => void }) {
  const [picked, setPicked] = useState(() => new Set(items.map((m) => m.id)));
  const chosen = items.filter((m) => picked.has(m.id));
  return (
    <Dialog title="바코드 라벨 인쇄" onClose={onClose} footer={<><button className="btn" onClick={onClose}>닫기</button><button className="btn btn-primary" disabled={!chosen.length} onClick={() => window.print()}><Printer /> {chosen.length}장 인쇄</button></>}>
      <div className="stack">
        <p className="small muted">A4 한 장에 24개(3×8)씩 들어가요. 잘라서 프린트 오른쪽 위나 책 표지 안쪽에 붙여 주세요.</p>
        <div className="mat-pick">
          {items.map((m) => (
            <label key={m.id} className="check small"><input type="checkbox" checked={picked.has(m.id)} onChange={() => setPicked((s) => { const n = new Set(s); n.has(m.id) ? n.delete(m.id) : n.add(m.id); return n; })} /> {m.code} {m.title}</label>
          ))}
        </div>
      </div>
      {createPortal(
        <div className="label-sheet" aria-hidden>
          {chosen.map((m) => (
            <div key={m.id} className="label">
              <Barcode value={m.code} height={34} />
              <div className="label-text"><b>{m.code}</b><span>{m.title}</span><small>{[m.subject, KIND_LABEL[m.kind]].filter(Boolean).join(' · ')}</small></div>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </Dialog>
  );
}
