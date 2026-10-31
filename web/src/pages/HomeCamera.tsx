import { useEffect, useRef, useState } from 'react';
import { Camera, Clock3 } from 'lucide-react';
import { closeCameraRoom, createCameraPeer, joinCameraRoom, listenCameraSignals, sendCameraSignal, waitForCameraIce } from '../lib/home-camera';

type WakeLock = { release: () => Promise<void> };
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLock> } };

const clockTime = (date: Date) => date.toLocaleTimeString('ko-KR', {
  timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const clockDate = (date: Date) => date.toLocaleDateString('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
});

export default function HomeCamera() {
  const [now, setNow] = useState(() => new Date());
  const [joinCode, setJoinCode] = useState('');
  const [status, setStatus] = useState('라즈베리파이 연결 코드를 입력하세요.');
  const [active, setActive] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [wakeLocked, setWakeLocked] = useState(false);
  const [error, setError] = useState('');
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const roomIdRef = useRef('');
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const stopSignalsRef = useRef<(() => void) | null>(null);
  const wakeLockRef = useRef<WakeLock | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => () => {
    stopSignalsRef.current?.();
    peerRef.current?.close();
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    void wakeLockRef.current?.release();
    if (roomIdRef.current) void closeCameraRoom(roomIdRef.current);
  }, []);

  async function keepScreenAwake() {
    try {
      const lock = await (navigator as WakeLockNavigator).wakeLock?.request('screen');
      if (lock) {
        wakeLockRef.current = lock;
        setWakeLocked(true);
        lock.release().then(() => {
          if (wakeLockRef.current === lock) {
            wakeLockRef.current = null;
            setWakeLocked(false);
          }
        }).catch(() => undefined);
      }
    } catch {
      setWakeLocked(false);
    }
  }

  useEffect(() => {
    const onVisibilityChange = () => {
      // iOS releases screen wake locks when the page is hidden; reacquire when Safari returns.
      if (document.visibilityState === 'visible' && cameraStreamRef.current?.active && !wakeLockRef.current) {
        void keepScreenAwake();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  async function connect() {
    const code = joinCode.toUpperCase().replace(/[^23456789ABCDEFGHJKLMNPQRSTUVWXYZ]/g, '').slice(0, 8);
    if (code.length !== 8) {
      setError('라즈베리파이 화면에 나온 8자리 코드를 입력해 주세요.');
      return;
    }
    setError('');
    // A failed or manually retried pairing must not leave an old camera track open.
    stopSignalsRef.current?.();
    stopSignalsRef.current = null;
    peerRef.current?.close();
    peerRef.current = null;
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    if (roomIdRef.current) await closeCameraRoom(roomIdRef.current);
    roomIdRef.current = '';
    await keepScreenAwake();
    setStatus('라즈베리파이와 연결하는 중…');
    setActive(false);
    setConnecting(true);
    let stream: MediaStream | null = null;
    let peer: RTCPeerConnection | null = null;
    try {
      const joined = await joinCameraRoom(code);
      roomIdRef.current = joined.roomId;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { exact: 'user' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
      cameraStreamRef.current = stream;
      peer = createCameraPeer();
      peerRef.current = peer;
      for (const track of stream.getVideoTracks()) peer.addTrack(track, stream);
      peer.onconnectionstatechange = () => {
        if (peer?.connectionState === 'connected') {
          setStatus('연결됨 · 전면 카메라 송출 중');
          setActive(true);
          setConnecting(false);
        } else if (peer?.connectionState === 'failed') {
          setStatus('연결이 끊겼어요. 다시 연결해 주세요.');
          setActive(false);
          setConnecting(false);
        } else if (peer?.connectionState === 'disconnected') {
          setStatus('연결이 잠시 끊겼어요. 재연결을 기다리는 중…');
          setActive(false);
        }
      };

      stopSignalsRef.current = listenCameraSignals(joined.roomId, 'camera', async (signal) => {
        if (signal.type !== 'offer' || !peer || peer.signalingState !== 'stable') return;
        await peer.setRemoteDescription(signal.payload);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        await waitForCameraIce(peer);
        if (peer.localDescription) {
          await sendCameraSignal(joined.roomId, 'camera', 'answer', peer.localDescription);
          setStatus('영상 연결을 마무리하는 중…');
        }
      }, (reason) => {
        if (reason instanceof Error) setError(reason.message);
      });
      setStatus('카메라를 켰어요. 라즈베리파이 응답을 기다리는 중…');
    } catch (reason) {
      stream?.getTracks().forEach((track) => track.stop());
      peer?.close();
      cameraStreamRef.current = null;
      setConnecting(false);
      stopSignalsRef.current?.();
      stopSignalsRef.current = null;
      setError(reason instanceof Error ? reason.message : '카메라를 연결하지 못했어요.');
      setStatus('연결하지 못했어요.');
      if (roomIdRef.current) {
        void closeCameraRoom(roomIdRef.current);
        roomIdRef.current = '';
      }
    }
  }

  async function disconnect() {
    stopSignalsRef.current?.();
    stopSignalsRef.current = null;
    peerRef.current?.close();
    peerRef.current = null;
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    setActive(false);
    setConnecting(false);
    setStatus('카메라 송출을 종료했어요.');
    if (roomIdRef.current) await closeCameraRoom(roomIdRef.current);
    roomIdRef.current = '';
    await wakeLockRef.current?.release().catch(() => undefined);
    wakeLockRef.current = null;
    setWakeLocked(false);
  }

  const timeText = clockTime(now);

  return (
    <main className={'home-camera' + (active ? ' is-clock-only' : '')}>
      {active ? (
        <section className="home-camera-clock home-camera-clock-live" aria-label="현재 시각">
          <div className="home-camera-date">{clockDate(now)}</div>
          <div className="home-camera-flip" role="timer" aria-label={timeText}>
            {timeText.split('').map((character, index) => character === ':' ? (
              <span className="home-camera-flip-separator" key={index}>:</span>
            ) : (
              <span className="home-camera-flip-tile" key={index + '-' + character}>
                <span className="home-camera-flip-upper">{character}</span>
                <span className="home-camera-flip-lower">{character}</span>
                <span className="home-camera-flip-motion">{character}</span>
              </span>
            ))}
          </div>
          <div className="home-camera-clock-caption"><Clock3 size={17} /> KST · 대한민국 표준시</div>
        </section>
      ) : (
        <>
          <div className="home-camera-top">
            <span className="home-camera-brand">INFOtype <small>HOME CAMERA</small></span>
            <span className="home-camera-setup-state">{connecting ? '연결 중' : '연결 대기'}</span>
          </div>

          <section className="home-camera-clock" aria-label="현재 시각">
            <div className="home-camera-date">{clockDate(now)}</div>
            <div className="home-camera-flip" role="timer" aria-label={timeText}>
              {timeText.split('').map((character, index) => character === ':' ? (
                <span className="home-camera-flip-separator" key={index}>:</span>
              ) : (
                <span className="home-camera-flip-tile" key={index + '-' + character}>
                  <span className="home-camera-flip-upper">{character}</span>
                  <span className="home-camera-flip-lower">{character}</span>
                  <span className="home-camera-flip-motion">{character}</span>
                </span>
              ))}
            </div>
            <div className="home-camera-clock-caption"><Clock3 size={17} /> KST · 대한민국 표준시</div>
          </section>

          <section className="home-camera-panel">
            <div className="home-camera-panel-head">
              <span><Camera size={19} /> 전면 카메라 연결</span>
              <span className="home-camera-status">{status}</span>
            </div>

            {!active && !connecting ? (
              <form className="home-camera-join" onSubmit={(event) => { event.preventDefault(); void connect(); }}>
                <label htmlFor="home-camera-code">라즈베리파이 연결 코드</label>
                <input id="home-camera-code" autoCapitalize="characters" autoCorrect="off" autoComplete="off"
                  maxLength={8} value={joinCode} onChange={(event) => setJoinCode(event.target.value.toUpperCase().replace(/[^23456789ABCDEFGHJKLMNPQRSTUVWXYZ]/g, ''))}
                  placeholder="8자리 코드" />
                <button type="submit" disabled={joinCode.length !== 8}><Camera size={18} /> 카메라 연결</button>
              </form>
            ) : (
              <button className="home-camera-stop" type="button" onClick={() => void disconnect()}>{connecting ? '연결 취소' : '카메라 송출 끄기'}</button>
            )}
            {error && <p className="home-camera-error" role="alert">{error}</p>}
            <p className="home-camera-hint">{wakeLocked ? '화면 켜짐 유지가 활성화됐어요.' : '시계와 카메라를 계속 켜 두려면 자동 잠금을 해제해 주세요.'}</p>
          </section>
        </>
      )}
    </main>
  );
}
