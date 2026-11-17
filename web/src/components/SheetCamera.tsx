import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, X } from 'lucide-react';
import { readAnswerSheet } from '../lib/bookSheet';
import { sheetHolder } from '../lib/sheetHolder';

/**
 * Live camera inside the site (no camera app, no shutter sound): as soon as the frame passes `check`
 * (by default: the book's answer sheet with its 회차 readable) it is taken and handed on. The button takes the frame as it is.
 */
export function SheetCamera({ title, onCapture, onClose, check, book }: { title: string; onCapture: (frame: Blob) => void; onClose: () => void; check?: (frame: Blob) => Promise<boolean>; book?: { title: string; code?: string } }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [found, setFound] = useState(false);
  const done = useRef(false);
  const grab = () => new Promise<Blob | null>((resolve) => {
    const el = video.current;
    if (!el || !el.videoWidth) { resolve(null); return; }
    const c = document.createElement('canvas'); c.width = el.videoWidth; c.height = el.videoHeight;
    const ctx = c.getContext('2d');
    if (!ctx) { resolve(null); return; }
    ctx.drawImage(el, 0, 0);
    c.toBlob(resolve, 'image/jpeg', 0.92);
  });
  const finish = (b: Blob) => { if (done.current) return; done.current = true; navigator.vibrate?.([40, 60, 40]); onCapture(b); };

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } } });
        if (stop) { stream.getTracks().forEach((t) => t.stop()); return; }
        const el = video.current!;
        el.srcObject = stream;
        await el.play().catch(() => undefined);
        const holder = check ? null : await sheetHolder(book?.title ?? title, book?.code || undefined);
        while (!stop && !done.current) {
          await new Promise((r) => setTimeout(r, check ? 600 : 350));
          const b = await grab();
          if (!b || stop || done.current) continue;
          const ok = check
            ? await check(b).catch(() => false)
            : await readAnswerSheet(b, 45, holder, { qr: false, ownOnly: true }).then((r) => !('error' in r) && r.round != null).catch(() => false);
          if (ok && !stop) { setFound(true); finish(b); }
        }
      } catch {
        setError('카메라를 열 수 없어요');
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Straight on the page body: a moving page (transform) would otherwise hold the full-screen camera inside it.
  return createPortal(
    <div className="sheet-cam" aria-modal="true" aria-label={`${title} 답안지 스캔`}>
      <video ref={video} playsInline muted />
      <div className={`sheet-cam__frame${found ? ' is-found' : ''}`} aria-hidden />
      <div className="sheet-cam__top"><b>{title}</b><button className="icon-btn" onClick={onClose} aria-label="닫기"><X /></button></div>
      {error ? <p className="sheet-cam__error">{error}</p> : (
        <button className="sheet-cam__shutter" aria-label="지금 찍기" onClick={() => void grab().then((b) => b && finish(b))}><Camera /></button>
      )}
    </div>,
    document.body,
  );
}
