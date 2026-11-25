import { useEffect, useRef, useState } from 'react';
import { Dialog } from './ui';
import { openCamera, releaseCameraIfIdle } from '../lib/studyWatch';
import { describeFace, preloadFaceId } from '../lib/faceId';

const LOOKS = 30;
const TICKS = 40;

/** Registering my face like Face ID setup: a ring of ticks fills as the camera takes a few looks (never shown). */
export function FaceEnroll({ onDone, onClose }: { onDone: (samples: number[][]) => void; onClose: () => void }) {
  const [n, setN] = useState(0);
  const [failed, setFailed] = useState('');
  const [ready, setReady] = useState(false);
  const doneRef = useRef(onDone); doneRef.current = onDone;
  useEffect(() => {
    let stopped = false;
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.autoplay = true; video.setAttribute('playsinline', '');
    Object.assign(video.style, { position: 'fixed', width: '4px', height: '3px', opacity: '0.01', right: '0', bottom: '0', zIndex: '-1', pointerEvents: 'none' });
    document.body.appendChild(video);
    (async () => {
      try {
        preloadFaceId();
        video.srcObject = await openCamera();
        await video.play().catch(() => undefined);
        // first look warms the models up
        await describeFace(video).catch(() => null);
        if (!stopped) setReady(true);
        const looks: number[][] = [];
        const t0 = performance.now();
        while (!stopped && looks.length < LOOKS && performance.now() - t0 < 40000) {
          await new Promise((r) => setTimeout(r, 120));
          if (video.readyState < 2) continue;
          const d = await describeFace(video).catch(() => null);
          if (!d || stopped) continue;
          looks.push(d); setN(looks.length);
        }
        if (stopped) return;
        if (looks.length < LOOKS) { setFailed('얼굴을 잘 보지 못했어요. 밝은 곳에서 화면을 정면으로 봐 주세요.'); return; }
        await new Promise((r) => setTimeout(r, 500));
        doneRef.current(looks);
      } catch (e) {
        const name = (e as { name?: string }).name;
        setFailed(name === 'NotAllowedError' ? '카메라 권한이 꺼져 있어요. 설정에서 이 사이트의 카메라를 허용해 주세요.' : name === 'NotFoundError' ? '카메라를 찾지 못했어요.' : `얼굴 인식을 준비하지 못했어요. (${(e as Error)?.message?.slice(0, 60) || name || '오류'})`);
      }
    })();
    return () => { stopped = true; video.srcObject = null; video.remove(); releaseCameraIfIdle(); };
  }, []);
  const filled = Math.round((n / LOOKS) * TICKS);
  const done = n >= LOOKS;
  return (
    <Dialog title="얼굴 등록" onClose={onClose}>
      <div className={`fe${done ? ' is-done' : ''}${failed ? ' is-fail' : ''}`}>
        <svg viewBox="0 0 200 200" className="fe-ring" aria-hidden>
          {Array.from({ length: TICKS }, (_, i) => {
            const a = (i / TICKS) * Math.PI * 2 - Math.PI / 2;
            return <line key={i} className={i < filled ? 'on' : ''} x1={100 + Math.cos(a) * 84} y1={100 + Math.sin(a) * 84} x2={100 + Math.cos(a) * 96} y2={100 + Math.sin(a) * 96} />;
          })}
          <g className="fe-face" transform="translate(50 50)">
            <path d="M12 32 V22 Q12 12 22 12 H32" /><path d="M68 12 H78 Q88 12 88 22 V32" /><path d="M88 68 V78 Q88 88 78 88 H68" /><path d="M32 88 H22 Q12 88 12 78 V68" />
            {done ? <path className="fe-tick" d="M30 52 L44 65 L70 37" /> : <>
              <line x1="39" y1="37" x2="39" y2="45" /><line x1="61" y1="37" x2="61" y2="45" /><path d="M50 38 V53 H46.5" /><path d="M39 62 Q50 70 61 62" />
            </>}
          </g>
        </svg>
        <p className="fe-msg" role="status">{failed || (done ? '등록할게요' : !ready ? '준비 중' : `화면을 보고 고개를 천천히 둥글게 돌려 주세요 · ${n}/${LOOKS}`)}</p>
      </div>
    </Dialog>
  );
}
