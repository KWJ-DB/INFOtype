import { useEffect, useRef, useState } from 'react';
import { Camera, Check, X } from 'lucide-react';
import { Dialog } from './ui';

export function CameraCapture({ onCapture, onClose, title = '카메라 촬영' }: {
  onCapture: (jpegDataUrl: string) => void;
  onClose: () => void;
  title?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    void navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    }).then(async (media) => {
      if (!live) { media.getTracks().forEach((track) => track.stop()); return; }
      stream.current = media;
      if (video.current) {
        video.current.srcObject = media;
        await video.current.play().catch(() => undefined);
        if (live) setReady(true);
      }
    }).catch((cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : '카메라를 시작할 수 없어요. 권한을 확인해 주세요.');
    });
    return () => {
      live = false;
      stream.current?.getTracks().forEach((track) => track.stop());
      stream.current = null;
    };
  }, []);

  function capture() {
    const node = video.current;
    if (!node || !node.videoWidth || !node.videoHeight) return;
    const canvas = document.createElement('canvas');
    canvas.width = node.videoWidth;
    canvas.height = node.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) { setError('카메라 화면을 처리하지 못했어요.'); return; }
    context.drawImage(node, 0, 0, canvas.width, canvas.height);
    onCapture(canvas.toDataURL('image/jpeg', 0.88));
    onClose();
  }

  return <Dialog title={title} onClose={onClose} size="wide">
    <div className="camera-capture">
      <video ref={video} autoPlay muted playsInline />
      {!ready && !error && <div className="camera-capture-overlay">카메라 연결 중…</div>}
      {error && <div className="camera-capture-error">{error}</div>}
    </div>
    <div className="between camera-capture-actions">
      <button type="button" className="btn" onClick={onClose}><X/> 닫기</button>
      <button type="button" className="btn btn-primary" disabled={!ready} onClick={capture}><Camera/> 촬영</button>
    </div>
    <p className="tiny muted">사진 앱을 열지 않고 앱 안의 카메라 영상에서 바로 촬영해요.</p>
  </Dialog>;
}
