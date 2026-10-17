import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Pencil, Share2, Trash2, UploadCloud } from 'lucide-react';
import { api, del, patch } from '../lib/api';
import { bytes, relativeTime } from '../lib/format';
import type { FileItem } from '../lib/types';
import { Dialog, Field, Skeleton, useAction, useConfirm, useToast } from './ui';

const StlViewer = lazy(() => import('./StlViewer'));

export const CODE_EXT = new Set(['py', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'html', 'css', 'json', 'md', 'txt', 'c', 'cpp', 'h', 'hpp', 'java', 'kt', 'swift', 'ino', 'scad', 'xml', 'yaml', 'yml', 'csv', 'sql', 'sh', 'rs', 'go', 'rb', 'php', 'toml', 'ini', 'log']);

export function fileKind(f: FileItem): 'image' | 'pdf' | 'stl' | 'code' | 'video' | 'audio' | 'other' {
  if (f.mime_type.startsWith('image/') && f.extension !== 'svg') return 'image';
  if (f.extension === 'pdf') return 'pdf';
  if (f.extension === 'stl') return 'stl';
  if (CODE_EXT.has(f.extension) || f.extension === 'svg') return 'code';
  if (f.mime_type.startsWith('video/')) return 'video';
  if (f.mime_type.startsWith('audio/')) return 'audio';
  return 'other';
}

export const contentUrl = (f: FileItem, download = false) => `/api/files/${f.id}/content${download ? '?download=1' : ''}`;
const KIND_LABEL: Record<FileItem['kind'], string> = { general: '일반', notice: '공지', report: '보고서', photo: '사진', drawing: '그림' };

export function FileCard({ file, onOpen }: { file: FileItem; onOpen: (f: FileItem) => void }) {
  const kind = fileKind(file);
  return (
    <button className="file" onClick={() => onOpen(file)} title={file.original_name}>
      <div className="file-thumb">{kind === 'image' ? <img src={contentUrl(file)} alt="" loading="lazy" /> : <span>{file.extension.toUpperCase().slice(0, 4) || 'FILE'}</span>}</div>
      <div className="file-name">{file.original_name}</div>
      <div className="file-meta">
        {bytes(file.size)} · {relativeTime(file.created_at)}
        {file.kind !== 'general' && <> · {KIND_LABEL[file.kind]}</>}
      </div>
    </button>
  );
}

/** Drop zone + picker that uploads to /api/files with optional links. */
export function Uploader({ links, onDone, label, accept, compact }: { links?: Record<string, string>; onDone?: (files: FileItem[]) => void; label?: ReactNode; accept?: string; compact?: boolean }) {
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const qc = useQueryClient();
  async function send(list: FileList | File[]) {
    const files = [...list];
    if (!files.length) return;
    const form = new FormData();
    for (const f of files) form.append('files', f, f.name);
    for (const [k, v] of Object.entries(links ?? {})) form.append(k, v);
    setBusy(files.length > 1 ? `${files.length}개 올리는 중…` : `${files[0].name} 올리는 중…`);
    try {
      const r = await api<{ files: FileItem[]; warnings: string[] }>('/api/files', { method: 'POST', body: form });
      toast(`${r.files.length}개 파일을 올렸어요.`);
      for (const w of r.warnings) toast(w, 'error');
      await Promise.all(['files', 'project', 'assessment', 'assessments', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onDone?.(r.files);
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  }
  return (
    <div
      className={`drop ${over ? 'over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        send(e.dataTransfer.files);
      }}
      style={compact ? { padding: 12 } : undefined}
    >
      <input ref={input} type="file" multiple hidden accept={accept} onChange={(e) => e.target.files && send(e.target.files)} />
      <div className="row" style={{ justifyContent: 'center', flexWrap: 'wrap' }}>
        <UploadCloud size={18} />
        <span>{busy ?? label ?? '파일을 끌어다 놓거나'}</span>
        {!busy && (
          <button type="button" className="btn btn-sm" onClick={() => input.current?.click()}>
            파일 선택
          </button>
        )}
      </div>
    </div>
  );
}

function TextPreview({ file }: { file: FileItem }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    fetch(contentUrl(file), { credentials: 'same-origin' })
      .then((r) => r.text())
      .then((t) => setText(t.slice(0, 400_000)))
      .catch(() => setText('내용을 불러오지 못했어요.'));
  }, [file]);
  if (text === null) return <Skeleton h={300} />;
  return (
    <pre className="code" style={{ width: '100%' }}>
      <span className="code-lang">{file.extension}</span>
      {text}
    </pre>
  );
}

export function FilePreview({ file, onClose, projects }: { file: FileItem; onClose: () => void; projects?: { id: string; title: string }[] }) {
  const kind = fileKind(file);
  const run = useAction();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(file.original_name);
  const refresh = () => Promise.all(['files', 'project', 'assessment', 'assessments', 'dashboard'].map((k) => qc.invalidateQueries({ queryKey: [k] })));

  async function share() {
    try {
      const blob = await (await fetch(contentUrl(file), { credentials: 'same-origin' })).blob();
      const shareFile = new File([blob], file.original_name, { type: file.mime_type });
      if (navigator.canShare?.({ files: [shareFile] })) await navigator.share({ files: [shareFile], title: file.original_name });
      else throw new Error('이 브라우저에서는 파일 공유를 지원하지 않아요. 내려받아 보내 주세요.');
    } catch (error) {
      if ((error as Error).name !== 'AbortError') run(async () => { throw error; });
    }
  }

  return (
    <Dialog
      title={<span className="ellipsis" style={{ display: 'block', maxWidth: '60vw' }}>{file.original_name}</span>}
      size="xl"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => {
            if (!(await confirm({ title: '파일을 삭제할까요?', body: file.original_name, confirm: '삭제', danger: true }))) return;
            if (await run(() => del(`/api/files/${file.id}`), '삭제했어요.')) {
              await refresh();
              onClose();
            }
          }}><Trash2 /> 삭제</button>
          <button className="btn" onClick={() => setRenaming(true)}><Pencil /> 이름·연결</button>
          {'share' in navigator && <button className="btn" onClick={share}><Share2 /> 공유</button>}
          <a className="btn btn-primary" href={contentUrl(file, true)}><Download /> 내려받기</a>
        </>
      }
    >
      <div className="stack">
        <div className="preview">
          {kind === 'image' && <img src={contentUrl(file)} alt={file.original_name} />}
          {kind === 'pdf' && <iframe src={contentUrl(file)} title={file.original_name} />}
          {kind === 'code' && <TextPreview file={file} />}
          {kind === 'video' && <video src={contentUrl(file)} controls style={{ maxHeight: '70dvh', width: '100%' }} />}
          {kind === 'audio' && <audio src={contentUrl(file)} controls />}
          {kind === 'stl' && (
            <Suspense fallback={<Skeleton h={400} />}>
              <StlViewer url={contentUrl(file)} />
            </Suspense>
          )}
          {kind === 'other' && <div className="empty"><strong>미리보기를 지원하지 않는 형식이에요</strong><p>내려받아서 열어 주세요.</p></div>}
        </div>
        <div className="small muted">{bytes(file.size)} · {relativeTime(file.created_at)}{file.drive_synced ? ' · Google Drive에 사본 있음' : ''}</div>
        {renaming && (
          <form className="panel panel-pad stack" onSubmit={async (e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            if (await run(() => patch(`/api/files/${file.id}`, { original_name: name, kind: form.get('kind'), ...(projects ? { project_id: form.get('project_id') || null } : {}) }), '저장했어요.')) {
              await refresh();
              setRenaming(false);
            }
          }}>
            <div className="grid-3">
              <Field label="파일 이름"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
              <Field label="종류">
                <select className="select" name="kind" defaultValue={file.kind}>
                  {Object.entries(KIND_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Field>
              {projects && (
                <Field label="프로젝트">
                  <select className="select" name="project_id" defaultValue={file.project_id ?? ''}>
                    <option value="">연결 안 함</option>
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </select>
                </Field>
              )}
            </div>
            <div className="row"><button className="btn btn-primary btn-sm">저장</button><button type="button" className="btn btn-sm" onClick={() => setRenaming(false)}>취소</button></div>
          </form>
        )}
      </div>
    </Dialog>
  );
}
