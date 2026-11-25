import { useEffect, useRef, useState } from 'react';
import { Dialog } from './ui';
import { loadModels, openCamera, poseFeatures, readPoses, releaseCameraIfIdle, savePoses } from '../lib/studyWatch';

const SECONDS = 10;
const TICKS = 40;

/** Recording poses for 자세 학습: for ten seconds the camera reads the face (never shown) while a ring fills. */
export function PoseTrain({ kind, onClose }: { kind: 'study' | 'away'; onClose: () => void }) {
  const [left, setLeft] = useState(SECONDS + 3);
  const [got, setGot] = useState(0);
  const [failed, setFailed] = useState('');
  const [done, setDone] = useState(false);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    let stopped = false;
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.autoplay = true; video.setAttribute('playsinline', '');
    Object.assign(video.style, { position: 'fixed', width: '4px', height: '3px', opacity: '0.01', right: '0', bottom: '0', zIndex: '-1', pointerEvents: 'none' });
    document.body.appendChild(video);
    (async () => {
      try {
        const [st, m] = await Promise.all([openCamera(), loadModels()]);
        video.srcObject = st;
        await video.play().catch(() => undefined);
        // a three second count-down to get into the pose, then ten seconds of reading
        for (let i = 3; i > 0 && !stopped; i--) { setLeft(SECONDS + i); await new Promise((r) => setTimeout(r, 1000)); }
        const samples: number[][] = [];
        const t0 = performance.now();
        let last = 0;
        while (!stopped && performance.now() - t0 < SECONDS * 1000) {
          await new Promise((r) => requestAnimationFrame(r));
          setLeft(Math.ceil(SECONDS - (performance.now() - t0) / 1000));
          if (video.readyState < 2 || performance.now() - last < 90) continue;
          last = performance.now();
          try {
            const r = m.face.detectForVideo(video, performance.now());
            const f = r.faceLandmarks?.[0] ? poseFeatures(r.faceLandmarks[0], r.faceBlendshapes?.[0]?.categories ?? []) : null;
            if (f) { samples.push(f); setGot(samples.length); }
          } catch { /* next frame */ }
        }
        if (stopped) return;
        // Turned away, the face often is not seen at all, and that is already counted as not studying:
        // whatever was seen is kept.
        if (samples.length < (kind === 'study' ? 8 : 1)) {
          if (kind === 'away') { setDone(true); setTimeout(() => closeRef.current(), 900); return; }
          setFailed('얼굴을 잘 보지 못했어요.'); return;
        }
        const set = readPoses();
        set[kind] = [...set[kind], ...samples];
        savePoses(set);
        setDone(true);
        setTimeout(() => closeRef.current(), 900);
      } catch {
        setFailed('카메라를 켤 수 없어요.');
      }
    })();
    return () => { stopped = true; video.srcObject = null; video.remove(); releaseCameraIfIdle(); };
  }, [kind]);
  const counting = left > SECONDS;
  const filled = counting ? 0 : Math.round(((SECONDS - left) / SECONDS) * TICKS);
  const color = kind === 'study' ? '#0a84ff' : '#ff9f0a';
  return (
    <Dialog title={kind === 'study' ? '공부 자세 학습' : '딴짓 자세 학습'} onClose={onClose}>
      <div className={`fe${done ? ' is-done' : ''}${failed ? ' is-fail' : ''}`} style={{ ['--pt' as string]: color }}>
        <svg viewBox="0 0 200 200" className="fe-ring pt-ring" aria-hidden>
          {Array.from({ length: TICKS }, (_, i) => {
            const a = (i / TICKS) * Math.PI * 2 - Math.PI / 2;
            return <line key={i} className={i < filled || done ? 'on' : ''} x1={100 + Math.cos(a) * 84} y1={100 + Math.sin(a) * 84} x2={100 + Math.cos(a) * 96} y2={100 + Math.sin(a) * 96} />;
          })}
          {counting ? <text x="100" y="116" textAnchor="middle" className="pt-count">{left - SECONDS}</text> : (
            <g className="fe-face" transform="translate(50 50)">
              <path d="M12 32 V22 Q12 12 22 12 H32" /><path d="M68 12 H78 Q88 12 88 22 V32" /><path d="M88 68 V78 Q88 88 78 88 H68" /><path d="M32 88 H22 Q12 88 12 78 V68" />
              {done ? <path className="fe-tick" d="M30 52 L44 65 L70 37" /> : <><line x1="39" y1="37" x2="39" y2="45" /><line x1="61" y1="37" x2="61" y2="45" /><path d="M50 38 V53 H46.5" /><path d="M39 62 Q50 70 61 62" /></>}
            </g>
          )}
        </svg>
        <p className="fe-msg" role="status">{failed || (done ? `${got}개 저장` : counting ? '자세를 잡아 주세요' : kind === 'study' ? '책, 패드, 필기처럼 공부할 때 자세를 바꿔 가며' : '폰, 옆, 위처럼 딴짓할 때 자세를 바꿔 가며')}</p>
      </div>
    </Dialog>
  );
}
