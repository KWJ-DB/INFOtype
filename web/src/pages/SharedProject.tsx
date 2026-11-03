import { useEffect, useState } from 'react';
import { Download, ExternalLink, FileText } from 'lucide-react';
import { bytes, longDate, shortDate, WEEKDAYS, weekdayOf } from '../lib/format';
import { BlockView } from '../components/blocks';
import { SummaryCard, RecentLogs } from '../components/embeds';
import type { PageBlock } from '../lib/types';
import { PageIcon } from '../components/PageIcon';

type Shared = {
  project: { title: string; icon: string; content: PageBlock[]; description: string; category: string; status: 'active' | 'paused' | 'done'; progress: number; start_date: string; due_date: string | null };
  logs: { id: string; log_date: string; kind: 'note' | 'code'; title: string; language: string; note: string; content?: PageBlock[] }[];
  files: { id: string; name: string; size: number; extension: string }[];
};

/** What someone sees when opening a project link: read only, no sign-in, nothing else from the account. */
export default function SharedProject() {
  const token = window.location.pathname.split('/')[2] ?? '';
  const [state, setState] = useState<'loading' | 'gone' | Shared>('loading');

  useEffect(() => {
    let alive = true;
    fetch(`/api/share/${encodeURIComponent(token)}`)
      .then((r) => (r.ok ? (r.json() as Promise<Shared>) : Promise.reject(new Error('gone'))))
      .then((d) => {
        if (!alive) return;
        document.title = `${d.project.title} · INFOtype`;
        setState(d);
      })
      .catch(() => alive && setState('gone'));
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex, nofollow';
    document.head.appendChild(robots);
    return () => {
      alive = false;
      robots.remove();
    };
  }, [token]);

  if (state === 'loading') return <div className="shared-page"><p className="muted">불러오는 중…</p></div>;
  if (state === 'gone') {
    return (
      <div className="shared-page">
        <h1>볼 수 없는 링크예요</h1>
        <p className="muted">공유가 끝났거나 주소가 잘못됐어요. 링크를 보낸 사람에게 새 링크를 부탁해 보세요.</p>
      </div>
    );
  }

  const { project: p, logs, files } = state;
  const embed = (b: PageBlock) => (b.type === 'summary' ? <SummaryCard status={p.status} progress={p.progress} due={p.due_date} logs={logs.length} /> : b.type === 'recent' ? <RecentLogs logs={logs} /> : <p className="small muted">할 일은 공유되지 않아요.</p>);
  const fileInfo = (b: PageBlock) => {
    const f = files.find((x) => x.id === b.fileId);
    return f ? { name: f.name, size: f.size, open: fileUrl(f.id), download: fileUrl(f.id, true) } : { name: b.text, size: 0 };
  };
  const days = new Map<string, Shared['logs']>();
  for (const l of logs) days.set(l.log_date, [...(days.get(l.log_date) ?? []), l]);
  const fileUrl = (id: string, download = false) => `/api/share/${encodeURIComponent(token)}/files/${id}${download ? '?download=1' : ''}`;

  return (
    <div className="shared-page">
      <header className="stack-sm">
        <div className="row-wrap">
          <span className="badge">{p.category}</span>
          {p.status !== 'active' && <span className="badge badge-outline">{p.status === 'done' ? '완료' : '보류'}</span>}
          {p.due_date && <span className="badge badge-outline">마감 {shortDate(p.due_date)}</span>}
        </div>
        <h1>{p.icon && <><PageIcon icon={p.icon} size={30} /> </>}{p.title}</h1>
        {p.description && <p className="pre">{p.description}</p>}
        <div className="stack-sm">
          <div className="between small"><span className="strong">진행률</span><span className="num strong">{p.progress}%</span></div>
          <div className="progress" role="progressbar" aria-valuenow={p.progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${p.progress}%` }} /></div>
          <span className="tiny muted">시작 {longDate(p.start_date, false)}</span>
        </div>
      </header>

      <BlockView blocks={p.content ?? []} embed={embed} fileInfo={fileInfo} />

      {files.length > 0 && (
        <section className="panel panel-flush">
          <div className="panel-head"><h2>파일 {files.length}</h2></div>
          {files.map((f) => (
            <div className="shared-file" key={f.id}>
              <div style={{ minWidth: 0 }}>
                <div className="strong ellipsis">{f.name}</div>
                <div className="tiny muted">{bytes(f.size)}</div>
              </div>
              <div className="row">
                <a className="btn btn-sm" href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer"><ExternalLink /> 열기</a>
                <a className="btn btn-sm" href={fileUrl(f.id, true)}><Download /> 받기</a>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="panel panel-pad">
        {days.size === 0 ? (
          <p className="muted"><FileText size={16} style={{ verticalAlign: '-3px' }} /> 아직 공개된 기록이 없어요.</p>
        ) : (
          <div className="journal">
            {[...days.entries()].map(([date, entries]) => (
              <div className="journal-day" key={date}>
                <div className="journal-date">
                  <b>{shortDate(date)}</b>
                  <span>{WEEKDAYS[weekdayOf(date)]}요일</span>
                </div>
                <div className="journal-entries">
                  {entries.map((l) => (
                    <article key={l.id} className="entry">
                      {l.title && <div className="entry-head"><strong style={{ color: 'var(--ink)' }}>{l.title}</strong></div>}
                      {l.content?.length ? <BlockView blocks={l.content} embed={embed} fileInfo={fileInfo} /> : l.kind === 'code' ? <pre className="code"><span className="code-lang">{l.language}</span><code>{l.note}</code></pre> : <p className="pre">{l.note}</p>}
                    </article>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      <p className="tiny muted">INFOtype에서 공유한 프로젝트예요. 보기만 할 수 있어요.</p>
    </div>
  );
}
