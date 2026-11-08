import { useEffect, useMemo, useState } from 'react';
import { SearchField } from 'glisse';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, FilePlus2, Folder, FolderOpen, HardDrive, Search, Trash2 } from 'lucide-react';
import { del, get, post } from '../lib/api';
import { useSession } from '../lib/session';
import { bytes, relativeTime } from '../lib/format';
import type { DriveFile, FileItem, Project } from '../lib/types';
import { Empty, LoadError, Segmented, Skeleton, useAction, useConfirm } from '../components/ui';
import { FileCard, FilePreview, Uploader } from '../components/files';

type Kind = 'all' | FileItem['kind'];

export default function Files() {
  const { me } = useSession();
  const [params, setParams] = useSearchParams();
  const [source, setSource] = useState<'local' | 'drive'>('local');
  const [kind, setKind] = useState<Kind>('all');
  const [q, setQ] = useState('');
  const [preview, setPreview] = useState<FileItem | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['files'], queryFn: () => get<FileItem[]>('/api/files') });
  const { data: projects } = useQuery({ queryKey: ['projects'], queryFn: () => get<Project[]>('/api/projects') });
  const { data: legacy } = useQuery({ queryKey: ['files-legacy'], queryFn: () => get<{ count: number; bytes: number }>('/api/files/legacy') });
  const run = useAction();
  const confirm = useConfirm();
  const qc = useQueryClient();

  useEffect(() => {
    const id = params.get('open');
    if (id && data) {
      const f = data.find((x) => x.id === id);
      if (f) setPreview(f);
      setParams({}, { replace: true });
    }
  }, [params, data, setParams]);

  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data ?? []).filter((f) => (kind === 'all' || f.kind === kind) && (!term || f.original_name.toLowerCase().includes(term)));
  }, [data, kind, q]);
  const total = (data ?? []).reduce((s, f) => s + f.size, 0);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>파일</h1>
          <p>{data ? `${data.length}개 · ${bytes(total)}` : ' '} · 파일은 내 구글 드라이브의 "INFOtype" 폴더에 저장돼요.</p>
        </div>
        <Segmented<'local' | 'drive'> label="파일 위치" value={source} onChange={setSource} options={[{ value: 'local', label: '올린 파일' }, { value: 'drive', label: '내 드라이브' }]} />
      </div>

      {source === 'local' ? (
        <>
          <Uploader />
          {legacy && legacy.count > 0 && (
            <div className="notice notice-warn">
              <Trash2 />
              <span style={{ flex: 1 }}>예전 서버에 올린 파일이 {legacy.count}개({bytes(legacy.bytes)}) 남아 있어요. 지우면 서버 용량이 비워져요. 구글 드라이브 파일은 그대로예요.</span>
              <button className="btn btn-sm btn-danger" onClick={async () => {
                if (!(await confirm({ title: '예전 서버 파일을 모두 지울까요?', body: `${legacy.count}개 파일이 영구 삭제돼요. 되돌릴 수 없어요.`, confirm: '모두 지우기', danger: true }))) return;
                if (await run(() => del<{ removed: number }>('/api/files/legacy'), '예전 서버 파일을 지웠어요.')) {
                  await Promise.all([qc.invalidateQueries({ queryKey: ['files'] }), qc.invalidateQueries({ queryKey: ['files-legacy'] })]);
                }
              }}>모두 지우기</button>
            </div>
          )}
          <div className="between" style={{ flexWrap: 'wrap' }}>
            <Segmented<Kind> label="종류" value={kind} onChange={setKind} options={[{ value: 'all', label: '전체' }, { value: 'notice', label: '공지' }, { value: 'report', label: '보고서' }, { value: 'drawing', label: '그림' }, { value: 'general', label: '일반' }]} />
            <label className="search-trigger" style={{ maxWidth: 280, marginBottom: 0 }}>
              <Search size={16} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="파일 이름 검색" style={{ border: 0, outline: 0, background: 'transparent', width: '100%' }} />
            </label>
          </div>
          {isLoading ? <Skeleton h={200} /> : error && !data ? (
            <div className="panel"><LoadError title="파일을 불러오지 못했어요" error={error} onRetry={() => void refetch()} /></div>
          ) : !list.length ? (
            <div className="panel"><Empty icon={<FolderOpen />} title={q || kind !== 'all' ? '조건에 맞는 파일이 없어요' : '아직 올린 파일이 없어요'}>위 상자에 파일을 끌어다 놓으면 내 구글 드라이브로 바로 올라가요. 파일당 2GB까지예요.</Empty></div>
          ) : (
            <div className="files">{list.map((f) => <FileCard key={f.id} file={f} onOpen={setPreview} />)}</div>
          )}
        </>
      ) : me.integrations.google?.connected ? (
        <DriveBrowser />
      ) : (
        <div className="panel">
          <Empty icon={<HardDrive />} title="Google Drive가 연결되지 않았어요" action={<Link to="/settings/connections" className="btn btn-primary btn-sm">연결하러 가기</Link>}>
            연결하면 파일을 구글 드라이브에 바로 올리고, 드라이브 앱에서 열 수 있어요. 파일은 내 드라이브의 "INFOtype" 폴더에 저장돼요.
          </Empty>
        </div>
      )}
      {preview && <FilePreview file={preview} projects={projects?.map((p) => ({ id: p.id, title: p.title }))} onClose={() => setPreview(null)} />}
    </div>
  );
}

function DriveBrowser() {
  const [stack, setStack] = useState<{ id: string; name: string }[]>([]);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const folder = stack[stack.length - 1]?.id ?? '';
  const run = useAction();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ['drive', folder, term],
    queryFn: () => get<{ files: DriveFile[] }>(`/api/integrations/google/files?${new URLSearchParams({ ...(folder ? { folder } : {}), ...(term ? { q: term } : {}) })}`),
  });
  return (
    <div className="stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); setTerm(q); setStack([]); }}>
        {stack.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setStack(stack.slice(0, -1))}><ArrowLeft /> {stack.length > 1 ? stack[stack.length - 2].name : '내 드라이브'}</button>}
        <SearchField className="g-search" value={q} onValueChange={setQ} placeholder="Drive에서 검색" aria-label="Drive에서 검색" style={{ maxWidth: 320 }} />
        <button className="btn btn-sm">검색</button>
      </form>
      <div className="panel panel-flush">
        {isLoading ? <div className="panel-pad"><Skeleton h={160} /></div> : error ? (
          <Empty title="Drive를 불러오지 못했어요">{(error as Error).message}</Empty>
        ) : !data?.files.length ? <Empty title="파일이 없어요" /> : (
          <div className="list">
            {data.files.map((f) => (
              <div key={f.id} className="list-row">
                {f.folder ? <Folder size={18} /> : <span className="badge" style={{ width: 46, justifyContent: 'center' }}>{(f.name.split('.').pop() || '').slice(0, 4).toUpperCase()}</span>}
                <div className="grow">
                  {f.folder ? <button className="title" style={{ border: 0, background: 'none', padding: 0 }} onClick={() => setStack([...stack, { id: f.id, name: f.name }])}>{f.name}</button> : <div className="title ellipsis">{f.name}</div>}
                  <div className="meta">{f.folder ? '폴더' : `${f.size ? bytes(f.size) + ' · ' : ''}${relativeTime(f.modifiedTime)}`}</div>
                </div>
                {!f.folder && (
                  <>
                    {f.webViewLink && <a className="icon-btn" href={f.webViewLink} target="_blank" rel="noreferrer" title="드라이브에서 열기"><ExternalLink /></a>}
                    <button className="btn btn-sm" title="복사하지 않고 목록에만 추가해요" onClick={async () => { if (await run(() => post('/api/files/link', { drive_file_id: f.id }), '목록에 추가했어요.')) qc.invalidateQueries({ queryKey: ['files'] }); }}><FilePlus2 /> 목록에 추가</button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
