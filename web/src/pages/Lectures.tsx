import { useMemo, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronLeft, Circle, KeyRound, Lock, Plus, Trash2, Video } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { shortDate, todayKST } from '../lib/format';
import { Dialog, Empty, Field, Skeleton, useAction, useConfirm } from '../components/ui';
import { VideoEmbed, youtube } from '../components/media';
import { DateInput } from '../components/DateTimeInput';

type YouTubeMetadata = { available: boolean; title: string; description: string; chapters: { start: number; title: string }[] };

export type Lecture = { id: string; title: string; url: string; academy: string; subject: string; lecture_date: string | null; note: string; watched: boolean; created_at: string };

/** Academy lectures (YouTube links) to watch again. Reading uses the signed-in session; protected changes still use the passkey policy. */
export default function Lectures() {
  const qc = useQueryClient();
  const run = useAction();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['lectures'],
    queryFn: () => get<Lecture[]>('/api/lectures'),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const groups = useMemo(() => {
    const m = new Map<string, Lecture[]>();
    for (const l of data ?? []) {
      const k = l.academy || l.subject || '기타';
      m.set(k, [...(m.get(k) ?? []), l]);
    }
    return [...m.entries()];
  }, [data]);
  const shown = filter ? groups.filter(([k]) => k === filter) : groups;
  const current = data?.find((l) => l.id === openId) ?? null;
  const currentYoutube = current ? youtube(current.url) : null;
  const metadataQuery = useQuery({
    queryKey: ['lecture-youtube-metadata', current?.id],
    queryFn: () => get<YouTubeMetadata>(`/api/lectures/metadata/${currentYoutube!.id}`),
    enabled: !!currentYoutube,
    staleTime: 24 * 60 * 60 * 1000,
    retry: 1,
  });
  const [chapterSelection, setChapterSelection] = useState<{ id: string; start: number } | null>(null);
  const activeStart = chapterSelection?.id === current?.id ? chapterSelection.start : undefined;
  const setCache = (row: Lecture) => qc.setQueryData<Lecture[]>(['lectures'], (old) => old?.map((l) => (l.id === row.id ? row : l)));

  if (isLoading || (isFetching && !data)) return <div className="page"><Skeleton h={40} w={240} /><Skeleton h={360} /></div>;
  if (error || !data) {
    return (
      <div className="page page-narrow">
        <div className="panel lock-panel">
          <Lock />
          <h1>강의 다시보기</h1>
          <p className="muted">로그인 상태에서 강의 목록을 불러오지 못했어요.</p>
          <button className="btn btn-primary btn-lg" onClick={() => refetch()}><KeyRound /> 다시 불러오기</button>
          {error && <p className="small danger-text">{(error as Error).message}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>강의 다시보기</h1>
          <p>학원에서 들은 수업 영상을 모아 두고 사이트 안에서 바로 봐요.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus /> 강의 추가</button>
      </div>

      {!data.length ? (
        <div className="panel"><Empty icon={<Video />} title="아직 강의가 없어요" action={<button className="btn btn-sm" onClick={() => setAdding(true)}>링크 붙여 넣기</button>}>유튜브 링크를 여러 개 한꺼번에 붙여 넣어도 돼요. 제목은 자동으로 채워져요.</Empty></div>
      ) : (
        <>
          {groups.length > 1 && (
            <div className="segmented" role="group" aria-label="학원·과목">
              <button aria-pressed={!filter} onClick={() => setFilter('')}>전체 {data.length}</button>
              {groups.map(([k, ls]) => <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{k} {ls.length}</button>)}
            </div>
          )}
          {!current ? (
            <div className="stack-lg">
              {shown.map(([k, ls]) => (
                <section key={k} className="stack">
                  <div className="section-title"><h2>{k}</h2><span className="small muted">{ls.filter((l) => l.watched).length}/{ls.length} 봤어요</span></div>
                  <div className="lecture-grid">
                    {ls.map((l) => {
                      const yt = youtube(l.url);
                      return (
                        <button key={l.id} className={`lecture-card ${l.watched ? 'is-watched' : ''}`} onClick={() => setOpenId(l.id)}>
                          <span className="lecture-cover">
                            {yt ? <img src={`https://i.ytimg.com/vi/${yt.id}/mqdefault.jpg`} alt="" loading="lazy" /> : <Video />}
                            {l.watched && <span className="lecture-done"><CheckCircle2 /> 봤어요</span>}
                          </span>
                          <b>{l.title || '제목 없는 강의'}</b>
                          <small>{[l.subject && l.subject !== k ? l.subject : '', l.lecture_date && shortDate(l.lecture_date)].filter(Boolean).join(' · ') || '\u00a0'}</small>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : (
          <div className="lectures">
            <div className="lecture-back"><button className="btn btn-sm btn-ghost" onClick={() => setOpenId(null)}><ChevronLeft /> 강의 목록</button></div>
            {current && (
              <section className="lecture-player">
                <VideoEmbed url={current.url} startAt={activeStart} />
                <div className="lecture-info">
                  <div className="between">
                    <h2>{current.title || '제목 없는 강의'}</h2>
                    <button className={`btn btn-sm ${current.watched ? '' : 'btn-primary'}`} onClick={async () => {
                      const row = await run(() => patch<Lecture>(`/api/lectures/${current.id}`, { watched: !current.watched }));
                      if (row) setCache(row);
                    }}>{current.watched ? <><CheckCircle2 /> 봤어요</> : <><Circle /> 다 봤어요</>}</button>
                  </div>
                  <p className="small muted">{[current.academy, current.subject, current.lecture_date && shortDate(current.lecture_date)].filter(Boolean).join(' · ') || '정보 없음'}</p>
                  {metadataQuery.isLoading ? (
                    <p className="small muted">유튜브 설명과 타임라인을 불러오는 중이에요.</p>
                  ) : metadataQuery.data?.available ? (
                    <section className="panel stack" aria-label="영상 설명과 타임라인">
                      <h3>영상 설명</h3>
                      {metadataQuery.data.description ? <p className="small" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{metadataQuery.data.description}</p> : <p className="small muted">등록된 영상 설명이 없어요.</p>}
                      {metadataQuery.data.chapters.length > 0 && <>
                        <h3>타임라인</h3>
                        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                          {metadataQuery.data.chapters.map((chapter) => <button key={chapter.start} type="button" className={activeStart === chapter.start ? 'btn btn-primary btn-sm' : 'btn btn-sm'} onClick={() => setChapterSelection({ id: current.id, start: chapter.start })}>
                            {Math.floor(chapter.start / 60)}:{String(chapter.start % 60).padStart(2, '0')} · {chapter.title}
                          </button>)}
                        </div>
                      </>}
                    </section>
                  ) : metadataQuery.error ? (
                    <div className="small muted">
                      유튜브 설명을 불러오지 못했어요.
                      <button type="button" className="btn btn-sm" onClick={() => metadataQuery.refetch()}>다시 불러오기</button>
                    </div>
                  ) : (
                    <p className="small muted">영상 설명·타임라인을 표시하려면 서버에 YouTube Data API 키(YOUTUBE_API_KEY)를 설정해야 해요.</p>
                  )}
                  <NoteBox key={current.id} lecture={current} onSaved={setCache} />
                  <div className="row">
                    <a className="btn btn-sm" href={current.url} target="_blank" rel="noopener noreferrer">유튜브에서 열기</a>
                    <button className="btn btn-sm btn-danger" onClick={async () => {
                      if (!(await confirm({ title: '이 강의를 지울까요?', confirm: '삭제', danger: true }))) return;
                      if (await run(() => del(`/api/lectures/${current.id}`), '삭제했어요.')) {
                        qc.setQueryData<Lecture[]>(['lectures'], (old) => old?.filter((l) => l.id !== current.id));
                        setOpenId(null);
                      }
                    }}><Trash2 /> 삭제</button>
                  </div>
                </div>
              </section>
            )}
            <aside className="lecture-list panel panel-flush" aria-label="강의 목록">
              {shown.map(([k, ls]) => (
                <div key={k}>
                  <div className="date-group">{k}<span>{ls.filter((l) => l.watched).length}/{ls.length}</span></div>
                  {ls.map((l) => {
                    const yt = youtube(l.url);
                    return (
                      <button key={l.id} className={`lecture-item ${current?.id === l.id ? 'is-on' : ''} ${l.watched ? 'is-watched' : ''}`} onClick={() => setOpenId(l.id)}>
                        {yt ? <img src={`https://i.ytimg.com/vi/${yt.id}/mqdefault.jpg`} alt="" loading="lazy" /> : <span className="lecture-thumb"><Video /></span>}
                        <span className="lecture-text">
                          <b>{l.title || '제목 없는 강의'}</b>
                          <small>{[l.subject && l.subject !== k ? l.subject : '', l.lecture_date && shortDate(l.lecture_date), l.watched ? '봤어요' : ''].filter(Boolean).join(' · ')}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </aside>
          </div>
          )}
        </>
      )}
      {adding && <AddLectures onClose={() => setAdding(false)} onAdded={(rows) => { qc.setQueryData<Lecture[]>(['lectures'], (old) => [...rows, ...(old ?? [])]); }} />}
    </div>
  );
}

function NoteBox({ lecture, onSaved }: { lecture: Lecture; onSaved: (l: Lecture) => void }) {
  const run = useAction();
  const [v, setV] = useState(lecture.note);
  return (
    <textarea
      className="textarea"
      rows={4}
      value={v}
      placeholder="이 강의에서 정리할 내용 (칸을 벗어나면 저장돼요)"
      onChange={(e) => setV(e.target.value)}
      onBlur={async () => {
        if (v === lecture.note) return;
        const row = await run(() => patch<Lecture>(`/api/lectures/${lecture.id}`, { note: v }), '메모를 저장했어요.');
        if (row) onSaved(row);
      }}
      aria-label="강의 메모"
    />
  );
}

function AddLectures({ onClose, onAdded }: { onClose: () => void; onAdded: (rows: Lecture[]) => void }) {
  const run = useAction();
  const [f, setF] = useState({ links: '', academy: '', subject: '', lecture_date: todayKST() });
  const links = f.links.split(/\s+/).map((x) => x.trim()).filter((x) => /^https?:\/\//i.test(x));
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!links.length) return;
    const items = links.map((url) => ({ url, academy: f.academy, subject: f.subject, lecture_date: f.lecture_date || null }));
    const rows = await run(() => post<Lecture[]>('/api/lectures', { items }), `강의 ${links.length}개를 넣었어요.`);
    if (rows) {
      onAdded(rows);
      onClose();
    }
  }
  return (
    <Dialog title="강의 추가" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" form="lecture-form" disabled={!links.length}>{links.length ? `${links.length}개 넣기` : '넣기'}</button></>}>
      <form id="lecture-form" className="stack" onSubmit={save}>
        <Field label="유튜브 링크" hint="여러 개를 줄마다 붙여 넣어도 돼요. 제목은 유튜브에서 가져와요.">
          <textarea className="textarea" rows={5} value={f.links} onChange={(e) => setF({ ...f, links: e.target.value })} placeholder="https://youtu.be/…" autoFocus />
        </Field>
        <div className="grid-3">
          <Field label="학원"><input className="input" value={f.academy} onChange={(e) => setF({ ...f, academy: e.target.value })} placeholder="예: 릴라ET" /></Field>
          <Field label="과목"><input className="input" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="예: 물리1" /></Field>
          <Field label="수업 날짜"><DateInput className="input" value={f.lecture_date} onChange={(e) => setF({ ...f, lecture_date: e.target.value })} /></Field>
        </div>
      </form>
    </Dialog>
  );
}
