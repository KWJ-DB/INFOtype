import { ExternalLink, RotateCw } from 'lucide-react';
import { useRef } from 'react';

/**
 * Other sites used inside CheckIn. 통사랑 lets itself be shown in a frame, so it runs right in the page.
 * EBSi does not (its server allows only its own pages to frame it), so it opens in this same window; on the
 * phone's home-screen app that is the in-app browser, and 완료 comes back here.
 */
const SITES = {
  tongsarang: { title: '통사랑', url: 'https://tongsarang.kr/', frame: true },
  ebsi: { title: 'EBSi', url: 'https://www.ebsi.co.kr/ebs/xip/xipa/retrieveSCVMainInfo.ebs?irecord=202603241&targetCd=D100&cookieGradeVal=high1', frame: false },
} as const;

export default function Inside({ site }: { site: keyof typeof SITES }) {
  const s = SITES[site];
  const ref = useRef<HTMLIFrameElement>(null);
  if (!s.frame) {
    window.location.assign(s.url);
    return null;
  }
  return (
    <div className="inside">
      <div className="inside-bar">
        <b>{s.title}</b>
        <button className="icon-btn" aria-label="새로고침" onClick={() => { if (ref.current) ref.current.src = s.url; }}><RotateCw size={18} /></button>
        <a className="icon-btn" aria-label="새 창으로" href={s.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={18} /></a>
      </div>
      <iframe ref={ref} className="inside-frame" src={s.url} title={s.title} allow="fullscreen; autoplay; encrypted-media; picture-in-picture; clipboard-write" referrerPolicy="no-referrer-when-downgrade" />
    </div>
  );
}
