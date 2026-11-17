import { useEffect, useRef, useState } from 'react';
import { OmrSheet } from '../components/OmrSheet';
import { sheetPdf } from '../lib/sheetPdf';

/** Opened in the browser (outside the home-screen app) so the answer card can be printed. Holds no private data. */
export default function OmrPrint() {
  const q = new URLSearchParams(window.location.search);
  const url = q.get('u') || '';
  const code = q.get('c') || '';
  // The card goes out as a landscape A4 PDF (opened in the browser's PDF viewer, then printed from there).
  const box = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState('');
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let url = '';
    const t = setTimeout(async () => {
      const el = box.current?.querySelector<HTMLElement>('.omr-sheet.show');
      if (!el) { setBusy(false); return; }
      try {
        await document.fonts?.ready;
        url = URL.createObjectURL(await sheetPdf(el));
        setPdf(url);
        window.location.href = url;
      } catch { /* the 인쇄 button below falls back to printing the page */ } finally { setBusy(false); }
    }, 900);
    return () => clearTimeout(t);
  }, []);
  const print = () => { if (pdf) window.location.href = pdf; else window.print(); };
  const zoom = Math.min(1, (window.innerWidth - 24) / 1123);
  return (
    <div className="omr-print-page">
      <div className="omr-print-bar"><b>답안지 인쇄</b><button className="btn btn-primary" onClick={print} disabled={busy}>{busy ? '만드는 중' : '인쇄'}</button></div>
      <div className="omr-zoom" style={{ zoom }} ref={box}>
        {q.has('t') ? <OmrSheet show book={q.get('t') || ''} subject="국어" year={new Date().getFullYear()} month={0} grade={1} qr={code ? { url: `${window.location.origin}/materials?omr=${encodeURIComponent(code)}`, code, title: '' } : undefined} /> :
        <OmrSheet show subject={q.get('s') || '국어'} year={Number(q.get('y')) || new Date().getFullYear()} month={Number(q.get('m')) || 0} grade={Number(q.get('g')) || 3} qr={url ? { url, code, title: '' } : undefined} />}
      </div>
    </div>
  );
}
