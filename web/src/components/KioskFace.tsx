import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ScanFace } from 'lucide-react';
import { CORE, clearFaces, describeFace, enrolledFaces, faceDistance, isMe, loadFaceId, saveFaces, syncAccountFaces } from '../lib/faceId';
import { del, get, put } from '../lib/api';
import { openCamera, releaseCameraIfIdle } from '../lib/studyWatch';
import { Dialog, useAction } from './ui';

/** 키오스크 얼굴: the student's face kept on this iPad, so the kiosk counts only them (not a passing manager). */
export function KioskFace() {
  const [count, setCount] = useState(() => enrolledFaces().length);
  useEffect(() => { void syncAccountFaces((p) => get(p)).then((l) => setCount(l.length)).catch(() => undefined); }, []);
  const [open, setOpen] = useState(false);
  const run = useAction();
  const [testing, setTesting] = useState(false);
  return (
    <div className="list-row kface-row">
      <div className="grow"><div className="title">키오스크 얼굴</div><div className="meta">{count ? '등록됨' : '등록 안 됨'}</div></div>
      {count > 0 && <button className="btn btn-sm" onClick={() => setTesting(true)}>테스트</button>}
      {count > 0 && <button className="btn btn-sm" onClick={async () => { if (await run(() => del('/api/face'), '지웠어요.')) { clearFaces(); setCount(0); } }}>지우기</button>}
      <button className="btn btn-sm btn-primary" onClick={() => setOpen(true)}>{count ? '다시 등록' : '등록'}</button>
      {open && <Enroll onClose={() => setOpen(false)} onDone={(n) => { setCount(n); setOpen(false); }} />}
      {testing && <FaceTest onClose={() => setTesting(false)} />}
    </div>
  );
}

const SHOTS = CORE;
// ten looks: straight (near, as sitting, leaning back), each side, up, down (as over a book), and the corners
const STEPS = [
  { label: '정면', icon: <ScanFace size={40} /> },
  { label: '가까이', icon: <ScanFace size={52} /> },
  { label: '멀리', icon: <ScanFace size={28} /> },
  { label: '왼쪽', icon: <ArrowLeft size={40} /> },
  { label: '오른쪽', icon: <ArrowRight size={40} /> },
  { label: '위', icon: <ArrowUp size={40} /> },
  { label: '아래', icon: <ArrowDown size={40} /> },
  { label: '왼쪽 아래', icon: <ArrowDown size={40} style={{ transform: 'rotate(45deg)' }} /> },
  { label: '오른쪽 아래', icon: <ArrowDown size={40} style={{ transform: 'rotate(-45deg)' }} /> },
  { label: '정면', icon: <ScanFace size={40} /> },
];

function Enroll({ onClose, onDone }: { onClose: () => void; onDone: (n: number) => void }) {
  const run = useAction();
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

  // five directions, a few seconds each: straight, left, right, up, down (the arrow shows which way)
  const [step, setStep] = useState(-1);
  async function take() {
    if (!video.current) return;
    setState('taking'); setGot(0); setError('');
    const list: Float32Array[] = [];
    const per = SHOTS / STEPS.length;
    for (let k = 0; k < STEPS.length; k++) {
      setStep(k);
      await new Promise((r) => setTimeout(r, 1100));
      let n = 0;
      for (let tries = 0; n < per && tries < per * 4; tries++) {
        const d = await describeFace(video.current).catch(() => null);
        if (d) { list.push(d); n++; setGot(list.length); }
        await new Promise((r) => setTimeout(r, 120));
      }
    }
    setStep(-1);
    if (list.length < SHOTS / 3) { setState('ready'); setError('얼굴이 잘 안 보여요. 다시 해 주세요.'); return; }
    // kept on the account: every kiosk signed in as the student uses it at once
    const saved = await run(() => put('/api/face', { descriptors: list.map((d) => Array.from(d, (x) => Math.round(x * 1e5) / 1e5)) }), '얼굴을 등록했어요.');
    if (!saved) { setState('ready'); return; }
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
        {step >= 0 && <div className="kface__dir" aria-label={STEPS[step].label}>{STEPS[step].icon}<span className="kface__lbl">{STEPS[step].label}</span></div>}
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

