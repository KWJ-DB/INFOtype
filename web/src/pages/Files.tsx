import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CloudDownload, ExternalLink, Folder, FolderOpen, HardDrive, Search } from 'lucide-react';
import { get, post } from '../lib/api';
import { useSession } from '../lib/session';
import { bytes, relativeTime } from '../lib/format';
import type { DriveFile, FileItem, Project } from '../lib/types';
import { Empty, Segmented, Skeleton, useAction } from '../components/ui';
import { FileCard, FilePreview, Uploader } from '../components/files';

type Kind = 'all' | FileItem['kind'];

export default function Files() {
  const { me } = useSession();
  const [params, setParams] = useSearchParams();
  const [source, setSource] = useState<'local' | 'drive'>('local');
  const [kind, setKind] = useState<Kind>('all');
  const [q, setQ] = useState('');
  const [preview, setPreview] = useState<FileItem | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['files'], queryFn: () => get<FileItem[]>('/api/files') });
  const { data: projects } = useQuery({ queryKey: ['projects'], queryFn: () => get<Project[]>('/api/projects') });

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
          <p>{data ? `${data.length}개 · ${bytes(total)}` : ' '} · 사진, PDF, 코드, STL 3D 모델을 바로 미리 볼 수 있어요.</p>
        </div>
        <Segmented<'local' | 'drive'> label="파일 위치" value={source} onChange={setSource} options={[{ value: 'local', label: 'INFOtype' }, { value: 'drive', label: 'Google Drive' }]} />
      </div>

      {source === 'local' ? (
        <>
          <Uploader />
          <div className="between" style={{ flexWrap: 'wrap' }}>
            <Segmented<Kind> label="종류" value={kind} onChange={setKind} options={[{ value: 'all', label: '전체' }, { value: 'notice', label: '공지' }, { value: 'report', label: '보고서' }, { value: 'drawing', label: '그림' }, { value: 'general', label: '일반' }]} />
            <label className="search-trigger" style={{ maxWidth: 280, marginBottom: 0 }}>
              <Search size={16} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="파일 이름 검색" style={{ border: 0, outline: 0, background: 'transparent', width: '100%' }} />
            </label>
          </div>
          {isLoading ? <Skeleton h={200} /> : !list.length ? (
            <div className="panel"><Empty icon={<FolderOpen />} title={q || kind !== 'all' ? '조건에 맞는 파일이 없어요' : '아직 올린 파일이 없어요'}>위 상자에 파일을 끌어다 놓으면 올라가요. 한 번에 20개, 파일당 100MB까지예요.</Empty></div>
          ) : (
            <div className="files">{list.map((f) => <FileCard key={f.id} file={f} onOpen={setPreview} />)}</div>
          )}
        </>
      ) : me.integrations.google?.connected ? (
        <DriveBrowser />
      ) : (
        <div className="panel">
          <Empty icon={<HardDrive />} title="Google Drive가 연결되지 않았어요" action={<Link to="/settings/connections" className="btn btn-primary btn-sm">연결하러 가기</Link>}>
            연결하면 Drive 파일을 여기서 보고 가져올 수 있고, INFOtype에 올리는 파일의 사본도 Drive에 저장돼요.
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
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Drive에서 검색" style={{ maxWidth: 320 }} />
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
                    <a className="icon-btn" href={`/api/integrations/google/files/${f.id}/content`} target="_blank" rel="noreferrer" title="열기"><ExternalLink /></a>
                    <button className="btn btn-sm" onClick={async () => { if (await run(() => post('/api/integrations/google/import', { fileId: f.id }), 'INFOtype으로 가져왔어요.')) qc.invalidateQueries({ queryKey: ['files'] }); }}><CloudDownload /> 가져오기</button>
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
