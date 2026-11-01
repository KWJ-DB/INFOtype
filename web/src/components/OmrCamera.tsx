import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { readCard, type Layout, type ScanResult } from '../lib/omrScan';

/**
 * Live OMR scan: the camera stays open and reads the answer card on its own as soon as
 * all four corner marks are in view — no shutter, no photo picker.
 */
export function OmrCamera({ getLayout, onResult, onClose }: { getLayout: () => Layout | null; onResult: (r: Extract<ScanResult, { ok: true }>) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [hint, setHint] = useState('답안지 네 모서리의 검은 네모가 화면에 다 들어오게 비춰 주세요.');
  const [err, setErr] = useState('');
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    let timer = 0;
    const canvas = document.createElement('canvas');
    const tick = async () => {
      if (stop) return;
      const v = video.current;
      if (v && v.videoWidth) {
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        canvas.getContext('2d')?.drawImage(v, 0, 0);
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
        const layout = getLayout();
        const res = blob && layout ? await readCard(blob, layout).catch(() => null) : null;
        if (stop) return;
        if (res?.ok) {
          stop = true;
          navigator.vibrate?.(60);
          onResult(res);
          return;
        }
        if (res && !res.ok) setHint(res.reason);
      }
      timer = window.setTimeout(() => void tick(), 450);
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        if (stop) { stream.getTracks().forEach((t) => t.stop()); return; }
        if (video.current) { video.current.srcObject = stream; await video.current.play().catch(() => undefined); }
        timer = window.setTimeout(() => void tick(), 250);
      } catch {
        setErr('카메라를 열 수 없어요. 브라우저의 카메라 권한을 확인해 주세요.');
      }
    })();
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return createPortal(
    <div className="omr-cam" role="dialog" aria-label="OMR 스캔">
      <video ref={video} playsInline muted />
      <div className="omr-cam-frame" aria-hidden="true"><i /><i /><i /><i /><span className="omr-cam-line" /></div>
      <button type="button" className="omr-cam-close" onClick={onClose} aria-label="닫기"><X /></button>
      <p className="omr-cam-hint">{err || hint}</p>
    </div>,
    document.body,
  );
}
