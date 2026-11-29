import { useEffect, useRef, useState } from 'react';
import { CORE, clearFaces, describeFace, enrolledFaces, faceDistance, isMe, loadFaceId, saveFaces } from '../lib/faceId';
import { openCamera, releaseCameraIfIdle } from '../lib/studyWatch';
import { Dialog } from './ui';

/** 키오스크 얼굴: the student's face kept on this iPad, so the kiosk counts only them (not a passing manager). */
export function KioskFace() {
  const [count, setCount] = useState(() => enrolledFaces().length);
  const [open, setOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  return (
    <div className="list-row kface-row">
      <div className="grow"><div className="title">키오스크 얼굴</div><div className="meta">{count ? '등록됨' : '등록 안 됨'}</div></div>
      {count > 0 && <button className="btn btn-sm" onClick={() => setTesting(true)}>테스트</button>}
      {count > 0 && <button className="btn btn-sm" onClick={() => { clearFaces(); setCount(0); }}>지우기</button>}
      <button className="btn btn-sm btn-primary" onClick={() => setOpen(true)}>{count ? '다시 등록' : '등록'}</button>
      {open && <Enroll onClose={() => setOpen(false)} onDone={(n) => { setCount(n); setOpen(false); }} />}
      {testing && <FaceTest onClose={() => setTesting(false)} />}
    </div>
  );
}

const SHOTS = CORE;

function Enroll({ onClose, onDone }: { onClose: () => void; onDone: (n: number) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'taking' | 'error'>('loading');
  const [got, setGot] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let stop = false;
    void (async () => {
      try {
        const st = await openCamera(true);
        if (stop || !video.current) return;
        video.current.srcObject = st;
        await video.current.play().catch(() => undefined);
        await loadFaceId();
        if (!stop) setState('ready');
      } catch (e) {
        if (!stop) { setState('error'); setError((e as Error).name === 'NotAllowedError' ? '카메라를 쓸 수 없어요. 설정에서 카메라를 허용해 주세요.' : '얼굴 인식을 불러오지 못했어요.'); }
      }
    })();
    return () => { stop = true; releaseCameraIfIdle(true); };
  }, []);

  async function take() {
    if (!video.current) return;
    setState('taking'); setGot(0);
    const list: Float32Array[] = [];
    for (let tries = 0; list.length < SHOTS && tries < SHOTS * 4; tries++) {
      const d = await describeFace(video.current).catch(() => null);
      if (d) { list.push(d); setGot(list.length); }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (list.length < SHOTS / 2) { setState('ready'); setError('얼굴이 잘 안 보여요. 화면 정면을 봐 주세요.'); return; }
    saveFaces(list);
    onDone(list.length);
  }

  return (
    <Dialog title="키오스크 얼굴" onClose={onClose} footer={
      <button className="btn btn-primary" disabled={state !== 'ready'} onClick={() => void take()}>
        {state === 'taking' ? `${got} / ${SHOTS}` : state === 'loading' ? '준비 중' : '등록'}
      </button>
    }>
      <div className="kface">
        <video ref={video} muted playsInline className="kface__v" />
        <div className={`kface__ring${state === 'taking' ? ' is-on' : ''}`} style={{ ['--p' as string]: `${(got / SHOTS) * 360}deg` }} />
      </div>
      {error && <p className="kface__err">{error}</p>}
    </Dialog>
  );
}

/** 테스트: the camera says live whether it sees the student, someone else, or no face (and how close it is). */
function FaceTest({ onClose }: { onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [res, setRes] = useState<{ kind: 'loading' | 'none' | 'me' | 'other'; dist?: number }>({ kind: 'loading' });
  useEffect(() => {
    let stop = false;
    const kept = enrolledFaces();
    void (async () => {
      try {
        const st = await openCamera(true);
        if (stop || !video.current) return;
        video.current.srcObject = st;
        await video.current.play().catch(() => undefined);
        await loadFaceId();
        while (!stop) {
          const d = await describeFace(video.current!).catch(() => null);
          if (stop) break;
          setRes(!d ? { kind: 'none' } : { kind: isMe(d, kept) ? 'me' : 'other', dist: faceDistance(d, kept) });
          await new Promise((r) => setTimeout(r, 500));
        }
      } catch { if (!stop) setRes({ kind: 'none' }); }
    })();
    return () => { stop = true; releaseCameraIfIdle(true); };
  }, []);
  const label = { loading: '준비 중', none: '얼굴 없음', me: '나', other: '다른 사람' }[res.kind];
  return (
    <Dialog title="인식 테스트" onClose={onClose}>
      <div className={`kface is-${res.kind}`}>
        <video ref={video} muted playsInline className="kface__v" />
      </div>
      <div className={`kface-test is-${res.kind}`}>
        <b>{label}</b>
        {res.dist != null && Number.isFinite(res.dist) && <span className="num">닮은 정도 {Math.max(0, Math.round((1 - res.dist) * 100))}%</span>}
      </div>
    </Dialog>
  );
}

