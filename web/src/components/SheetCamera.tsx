import { useEffect, useRef, useState } from 'react';
import { Camera, X } from 'lucide-react';
import { readAnswerSheet } from '../lib/bookSheet';
import { sheetHolder } from '../lib/sheetHolder';

/**
 * Live camera on the book's answer sheet: as soon as the whole sheet is in view and its 회차 can be read,
 * the frame is taken and handed on. The shutter takes the frame as it is.
 */
export function SheetCamera({ title, onCapture, onClose }: { title: string; onCapture: (frame: Blob) => void; onClose: () => void }) {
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
        const holder = await sheetHolder();
        while (!stop && !done.current) {
          await new Promise((r) => setTimeout(r, 350));
          const b = await grab();
          if (!b || stop || done.current) continue;
          const r = await readAnswerSheet(b, 45, holder, { qr: false, ownOnly: true }).catch(() => null);
          if (r && !('error' in r) && r.round != null) { setFound(true); finish(b); }
        }
      } catch {
        setError('카메라를 열 수 없어요');
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="sheet-cam" role="dialog" aria-label={`${title} 답안지 스캔`}>
      <video ref={video} playsInline muted />
      <div className={`sheet-cam__frame${found ? ' is-found' : ''}`} aria-hidden />
      <div className="sheet-cam__top"><b>{title}</b><button className="icon-btn" onClick={onClose} aria-label="닫기"><X /></button></div>
      {error ? <p className="sheet-cam__error">{error}</p> : (
        <button className="sheet-cam__shutter" aria-label="지금 찍기" onClick={() => void grab().then((b) => b && finish(b))}><Camera /></button>
      )}
    </div>
  );
}
