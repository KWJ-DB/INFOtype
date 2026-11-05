import { useState } from 'react';
import { ExternalLink, Link2, PlayCircle } from 'lucide-react';

/** The YouTube video id and start time in a link, or null for anything else. */
export function youtube(url: string): { id: string; start: number; shorts: boolean } | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id = '';
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v') ?? '';
    else {
      const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/);
      id = m?.[1] ?? '';
    }
  }
  if (!/^[\w-]{6,20}$/.test(id)) return null;
  const t = u.searchParams.get('t') ?? u.searchParams.get('start') ?? '';
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  const start = m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
  return { id, start, shorts: u.pathname.startsWith('/shorts/') };
}

export const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim());

/** A YouTube video played right on the page (privacy-enhanced mode), or a plain link for other video sites. */
export function VideoEmbed({ url, startAt }: { url: string; startAt?: number }) {
  const yt = youtube(url);
  if (!yt) return <Bookmark url={url} />;
  const start = startAt ?? yt.start;
  const src = `https://www.youtube-nocookie.com/embed/${yt.id}?rel=0&modestbranding=1&playsinline=1${start ? `&start=${start}` : ''}`;
  return (
    <div className={`video ${yt.shorts ? 'is-shorts' : ''}`}>
      <iframe src={src} title="YouTube 영상" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
    </div>
  );
}

/** A link shown as a card: the site and the address, with the video thumbnail for YouTube links. */
export function Bookmark({ url, title }: { url: string; title?: string }) {
  const yt = youtube(url);
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    /* shown as typed */
  }
  return (
    <a className="bookmark" href={url} target="_blank" rel="noopener noreferrer">
      <span className="bookmark-text">
        <b className="ellipsis">{title || host}</b>
        <span className="tiny muted ellipsis">{url}</span>
      </span>
      {yt ? <img className="bookmark-thumb" src={`https://i.ytimg.com/vi/${yt.id}/mqdefault.jpg`} alt="" loading="lazy" /> : <ExternalLink className="bookmark-ic" />}
    </a>
  );
}

/** Editor for a video or bookmark block: paste a link, then it shows the video or the card. */
export function LinkBlockEditor({ type, url, onChange }: { type: 'video' | 'bookmark'; url: string; onChange: (url: string) => void }) {
  const [v, setV] = useState(url);
  const [editing, setEditing] = useState(!url);
  if (!editing && url) {
    return (
      <div className="link-block">
        {type === 'video' ? <VideoEmbed url={url} /> : <Bookmark url={url} />}
        <button type="button" className="link-btn tiny no-print" onClick={() => setEditing(true)}>링크 바꾸기</button>
      </div>
    );
  }
  const commit = () => {
    const next = v.trim();
    if (next && !isUrl(next)) return;
    onChange(next);
    if (next) setEditing(false);
  };
  return (
    <div className="link-input">
      {type === 'video' ? <PlayCircle /> : <Link2 />}
      <input
        className="input input-sm"
        value={v}
        autoFocus
        placeholder={type === 'video' ? '유튜브 링크를 붙여 넣으면 바로 재생돼요' : '링크를 붙여 넣으면 카드로 보여요'}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
        aria-label={type === 'video' ? '영상 링크' : '북마크 링크'}
      />
      {v && !isUrl(v) && <span className="tiny danger-text">https://로 시작하는 링크를 넣어 주세요.</span>}
    </div>
  );
}
