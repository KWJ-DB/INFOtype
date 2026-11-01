import { useEffect, useRef, useState } from 'react';

type CameraCaptureProps = {
  title: string;
  onClose: () => void;
  onCapture: (data: string) => void;
};

/** Small, self-contained cover-photo capture dialog. */
export function CameraCapture({ title, onClose, onCapture }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('이 브라우저에서는 카메라를 사용할 수 없어요.');
      return;
    }
    void navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1600 }, height: { ideal: 1200 } },
    }).then((stream) => {
      if (!active) { stream.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => setError('카메라 미리보기를 시작하지 못했어요.'));
      }
    }).catch(() => setError('카메라 권한을 허용하고 다시 시도해 주세요.'));
    return () => {
      active = false;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, []);

  const capture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setError('카메라가 준비될 때까지 잠시 기다려 주세요.');
      return;
    }
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1800 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) { setError('사진을 처리하지 못했어요.'); return; }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    onCapture(canvas.toDataURL('image/jpeg', 0.88));
    onClose();
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="camera-capture-backdrop" style={{ position: 'fixed', inset: 0, zIndex: 1200, display: 'grid', placeItems: 'center', padding: 16, background: 'rgba(12,18,28,.72)' }}>
      <div style={{ width: 'min(100%, 560px)', overflow: 'hidden', borderRadius: 20, background: 'var(--surface, #fff)', color: 'var(--text, #18202b)', boxShadow: '0 20px 70px rgba(0,0,0,.3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '16px 18px' }}>
          <strong>{title}</strong>
          <button type="button" className="btn btn-sm" onClick={onClose}>닫기</button>
        </div>
        <video ref={videoRef} autoPlay muted playsInline style={{ display: 'block', width: '100%', maxHeight: '65vh', aspectRatio: '4 / 3', objectFit: 'contain', background: '#111' }} />
        {error && <p role="alert" style={{ padding: '8px 18px', color: '#c43d42' }}>{error}</p>}
        <div style={{ display: 'flex', justifyContent: 'center', padding: 16 }}>
          <button type="button" className="btn btn-primary btn-lg" onClick={capture}>사진 촬영</button>
        </div>
      </div>
    </div>
  );
}
