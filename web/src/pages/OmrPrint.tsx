import { useEffect } from 'react';
import { OmrSheet } from '../components/OmrSheet';
import { printScreen } from '../lib/print';

/** Opened in the browser (outside the home-screen app) so the answer card can be printed. Holds no private data. */
export default function OmrPrint() {
  const q = new URLSearchParams(window.location.search);
  const url = q.get('u') || '';
  const code = q.get('c') || '';
  useEffect(() => { const t = setTimeout(() => window.print(), 1200); return () => clearTimeout(t); }, []);
  const zoom = Math.min(1, (window.innerWidth - 24) / 1123);
  return (
    <div className="omr-print-page">
      <div className="omr-print-bar"><b>답안지 인쇄</b><button className="btn btn-primary" onClick={() => printScreen()}>인쇄</button></div>
      <div className="omr-zoom" style={{ zoom }}>
        {q.has('t') ? <OmrSheet show book={q.get('t') || ''} subject="국어" year={new Date().getFullYear()} month={0} grade={1} qr={code ? { url: `${window.location.origin}/materials?omr=${encodeURIComponent(code)}`, code, title: '' } : undefined} /> :
        <OmrSheet show subject={q.get('s') || '국어'} year={Number(q.get('y')) || new Date().getFullYear()} month={Number(q.get('m')) || 0} grade={Number(q.get('g')) || 3} qr={url ? { url, code, title: '' } : undefined} />}
      </div>
    </div>
  );
}
