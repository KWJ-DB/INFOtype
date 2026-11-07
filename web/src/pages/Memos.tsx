import { useEffect, useMemo, useState } from 'react';
import { isTouch } from '../lib/device';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageDown, Lightbulb, PenLine, Pin, PinOff, Plus, Search, Trash2 } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { uploadToDrive } from '../lib/drive';
import { relativeTime } from '../lib/format';
import type { Drawing, Memo, MemoColor, Project } from '../lib/types';
import { Dialog, Empty, Field, LoadError, Skeleton, useAction, useConfirm } from '../components/ui';
import { DrawingBoard, drawingToBlob, emptyDrawing, MemoThumb } from '../components/drawing';

const COLORS: { value: MemoColor; label: string; swatch: string }[] = [
  { value: 'plain', label: '기본', swatch: 'var(--surface)' },
  { value: 'yellow', label: '노랑', swatch: '#fff1a8' },
  { value: 'green', label: '초록', swatch: '#c9efd8' },
  { value: 'blue', label: '파랑', swatch: '#cfe0fb' },
  { value: 'pink', label: '분홍', swatch: '#f9d3df' },
  { value: 'purple', label: '보라', swatch: '#e2d6fb' },
];

export default function Memos() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Memo | 'new' | 'draw' | null>(params.get('new') ? 'new' : null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['memos'], queryFn: () => get<Memo[]>('/api/memos') });

  useEffect(() => {
    const id = params.get('open');
    if (id && data) {
      const m = data.find((x) => x.id === id);
      if (m) setOpen(m);
      setParams({}, { replace: true });
    }
  }, [params, data, setParams]);

  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data ?? []).filter((m) => !term || m.title.toLowerCase().includes(term) || m.body.toLowerCase().includes(term));
  }, [data, q]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>아이디어 메모</h1>
          <p>떠오른 생각을 글이나 그림으로 바로 남겨요. Apple Pencil 필압을 지원해요.</p>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setOpen('draw')}><PenLine /> 그림 메모</button>
          <button className="btn btn-primary" onClick={() => setOpen('new')}><Plus /> 새 메모</button>
        </div>
      </div>
      <label className="search-trigger" style={{ maxWidth: 360, marginBottom: 0 }}>
        <Search size={16} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="메모 검색" style={{ border: 0, outline: 0, background: 'transparent', width: '100%' }} />
      </label>
      {isLoading ? (
        <Skeleton h={200} />
      ) : error && !data ? (
        <div className="panel"><LoadError title="메모를 불러오지 못했어요" error={error} onRetry={() => void refetch()} /></div>
      ) : !list.length ? (
        <div className="panel">
          <Empty icon={<Lightbulb />} title={q ? '찾는 메모가 없어요' : '첫 아이디어를 적어 보세요'} action={!q && <button className="btn btn-sm" onClick={() => setOpen('new')}>새 메모</button>}>
            수업 아이디어, 회의 메모, 프로젝트 구상도 좋아요.
          </Empty>
        </div>
      ) : (
        <div className="memo-grid">
          {list.map((m) => (
            <button key={m.id} className={`memo memo-${m.color}`} onClick={() => setOpen(m)}>
              <div className="between">
                {m.title ? <h3 className="ellipsis">{m.title}</h3> : <span />}
                {m.pinned && <Pin size={14} className="muted" />}
              </div>
              {m.drawing && m.drawing.strokes.length > 0 && <MemoThumb drawing={m.drawing} />}
              {m.body && <p>{m.body}</p>}
              <span className="tiny muted">{relativeTime(m.updated_at)}</span>
            </button>
          ))}
        </div>
      )}
      {open && <MemoEditor memo={typeof open === 'string' ? null : open} startDrawing={open === 'draw'} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function MemoEditor({ memo, startDrawing, onClose, projectId }: { memo: Memo | null; startDrawing?: boolean; onClose: () => void; projectId?: string }) {
  const qc = useQueryClient();
  const run = useAction();
  const confirm = useConfirm();
  const { data: projects } = useQuery({ queryKey: ['projects'], queryFn: () => get<Project[]>('/api/projects') });
  const [title, setTitle] = useState(memo?.title ?? '');
  const [body, setBody] = useState(memo?.body ?? '');
  const [color, setColor] = useState<MemoColor>(memo?.color ?? 'plain');
  const [pinned, setPinned] = useState(memo?.pinned ?? false);
  const [project, setProject] = useState(memo?.project_id ?? projectId ?? '');
  const [drawing, setDrawing] = useState<Drawing | null>(memo?.drawing ?? (startDrawing ? emptyDrawing() : null));
  const [saving, setSaving] = useState(false);

  const refresh = () => Promise.all(['memos', 'dashboard', 'project'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const hasContent = Boolean(title.trim() || body.trim() || drawing?.strokes.length);

  async function save() {
    if (!hasContent) return onClose();
    setSaving(true);
    const payload = { title, body, color, pinned, project_id: project || null, drawing: drawing && drawing.strokes.length ? drawing : null };
    const ok = await run(() => (memo ? patch(`/api/memos/${memo.id}`, payload) : post('/api/memos', payload)), memo ? '저장했어요.' : '메모를 추가했어요.');
    setSaving(false);
    if (ok) {
      await refresh();
      onClose();
    }
  }

  async function exportImage() {
    if (!drawing) return;
    const blob = await drawingToBlob(drawing);
    await run(() => uploadToDrive(blob, `${title || '그림 메모'}.png`, { kind: 'drawing', ...(project ? { project_id: project } : {}) }), '그림을 구글 드라이브에 저장했어요.');
    qc.invalidateQueries({ queryKey: ['files'] });
  }

  return (
    <Dialog
      title={memo ? '메모' : '새 메모'}
      size={drawing ? 'xl' : undefined}
      onClose={() => (hasContent && !memo ? save() : onClose())}
      footer={
        <>
          {memo && (
            <button className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => {
              if (!(await confirm({ title: '메모를 삭제할까요?', confirm: '삭제', danger: true }))) return;
              if (await run(() => del(`/api/memos/${memo.id}`), '삭제했어요.')) {
                await refresh();
                onClose();
              }
            }}><Trash2 /> 삭제</button>
          )}
          {drawing && drawing.strokes.length > 0 && <button className="btn" onClick={exportImage}><ImageDown /> 이미지로 저장</button>}
          <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? '저장 중…' : '저장'}</button>
        </>
      }
    >
      <div className="stack" onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && save()}>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="제목 (선택)" style={{ fontSize: 18, fontWeight: 650, border: 0, padding: '4px 0', boxShadow: 'none' }} maxLength={160} />
        {drawing ? (
          <DrawingBoard value={drawing} onChange={setDrawing} />
        ) : (
          <button className="btn btn-sm" style={{ justifySelf: 'start' }} onClick={() => setDrawing(emptyDrawing())}><PenLine /> 그림 추가</button>
        )}
        <textarea className="textarea" value={body} onChange={(e) => setBody(e.target.value)} placeholder="생각나는 대로 적어 보세요" rows={drawing ? 3 : 10} autoFocus={!drawing && !isTouch} />
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div className="swatches" role="group" aria-label="메모 색">
            {COLORS.map((c) => (
              <button key={c.value} className="swatch" style={{ background: c.swatch }} aria-pressed={color === c.value} onClick={() => setColor(c.value)} aria-label={c.label} />
            ))}
          </div>
          <div className="row">
            <Field label="프로젝트" className="row">
              <select className="select input-sm" value={project} onChange={(e) => setProject(e.target.value)} style={{ width: 180 }}>
                <option value="">없음</option>
                {projects?.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </Field>
            <button className="icon-btn" onClick={() => setPinned(!pinned)} aria-pressed={pinned} title={pinned ? '고정 해제' : '위에 고정'}>
              {pinned ? <PinOff /> : <Pin />}
            </button>
          </div>
        </div>
        <p className="tiny faint">⌘/Ctrl + Enter로 저장</p>
      </div>
    </Dialog>
  );
}
