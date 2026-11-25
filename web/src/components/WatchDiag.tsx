import { useEffect, useState } from 'react';
import { Dialog } from './ui';
import { detectFace, loadModels, openCamera, releaseCameraIfIdle } from '../lib/studyWatch';

type Row = { faces: number; ms: number; fps: number; yaw: number | null; pitch: number | null; gazeX: number; up: number; down: number; shut: number; phone: number; person: number; w: number; h: number; dev: string };

/** 카메라 진단: what the camera reads right now, as numbers (never the picture), to see why something is or is not caught. */
export function WatchDiag({ onClose }: { onClose: () => void }) {
  const [r, setR] = useState<Row | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let stopped = false;
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.autoplay = true; video.setAttribute('playsinline', '');
    Object.assign(video.style, { position: 'fixed', width: '4px', height: '3px', opacity: '0.01', right: '0', bottom: '0', zIndex: '-1', pointerEvents: 'none' });
    document.body.appendChild(video);
    const crop = document.createElement('canvas');
    (async () => {
      try {
        const [st, m] = await Promise.all([openCamera(), loadModels()]);
        video.srcObject = st; await video.play().catch(() => undefined);
        const times: number[] = []; let lastUi = 0, lastObj = 0, phone = 0, person = 0;
        while (!stopped) {
          await new Promise((res) => requestAnimationFrame(res));
          if (video.readyState < 2) continue;
          const t0 = performance.now();
          const res = detectFace(m.face, video);
          const ms = performance.now() - t0;
          times.push(t0); while (times.length && t0 - times[0] > 1000) times.shift();
          if (m.obj && t0 - lastObj > 600) {
            lastObj = t0;
            crop.width = 512; crop.height = Math.round(512 * video.videoHeight / (video.videoWidth || 1));
            crop.getContext('2d')?.drawImage(video, 0, 0, crop.width, crop.height);
            const d = m.obj.detect(crop);
            phone = Math.max(0, ...(d.detections ?? []).filter((x) => ['cell phone', 'remote'].includes(x.categories?.[0]?.categoryName ?? '')).map((x) => x.categories[0].score));
            person = Math.max(0, ...(d.detections ?? []).filter((x) => x.categories?.[0]?.categoryName === 'person').map((x) => x.categories[0].score));
          }
          if (t0 - lastUi < 200) continue;
          lastUi = t0;
          const bs = res.faceBlendshapes?.[0]?.categories ?? [];
          const g = (n: string) => bs.find((c) => c.categoryName === n)?.score ?? 0;
          const mx = res.facialTransformationMatrixes?.[0]?.data as number[] | undefined;
          setR({
            faces: res.faceLandmarks?.length ?? 0, ms: Math.round(ms), fps: times.length,
            yaw: mx ? Math.round(Math.atan2(-mx[2], Math.hypot(mx[6], mx[10])) * 180 / Math.PI) : null,
            pitch: mx ? Math.round(Math.atan2(mx[6], mx[10]) * 180 / Math.PI) : null,
            gazeX: Math.round((((g('eyeLookOutLeft') + g('eyeLookInRight')) - (g('eyeLookOutRight') + g('eyeLookInLeft'))) / 2) * 100),
            up: Math.round(((g('eyeLookUpLeft') + g('eyeLookUpRight')) / 2) * 100),
            down: Math.round(((g('eyeLookDownLeft') + g('eyeLookDownRight')) / 2) * 100),
            shut: Math.round(((g('eyeBlinkLeft') + g('eyeBlinkRight')) / 2) * 100),
            phone: Math.round(phone * 100), person: Math.round(person * 100), w: video.videoWidth, h: video.videoHeight, dev: m.delegate,
          });
        }
      } catch (e) { setErr((e as Error)?.message || '카메라를 켤 수 없어요.'); }
    })();
    return () => { stopped = true; video.srcObject = null; video.remove(); releaseCameraIfIdle(); };
  }, []);
  const rows: [string, string][] = r ? [
    ['얼굴', r.faces ? `${r.faces}명` : '없음'],
    ['분석', `${r.ms}ms · ${r.fps}회/초 · ${r.dev}`],
    ['카메라', `${r.w}×${r.h}`],
    ['고개 좌우', r.yaw == null ? '-' : `${r.yaw}°`],
    ['고개 위아래', r.pitch == null ? '-' : `${r.pitch}°`],
    ['눈동자 좌우', `${r.gazeX}`],
    ['눈동자 위 / 아래', `${r.up} / ${r.down}`],
    ['눈 감김', `${r.shut}%`],
    ['폰', `${r.phone}%`],
    ['사람', `${r.person}%`],
  ] : [];
  return (
    <Dialog title="카메라 진단" onClose={onClose}>
      {err ? <p className="muted">{err}</p> : !r ? <p className="muted">준비 중</p> : (
        <dl className="wd">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>)}</dl>
      )}
    </Dialog>
  );
}
