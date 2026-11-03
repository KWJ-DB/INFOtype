import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, Camera, CheckCircle2, MapPin, Play, Square, Wifi, WifiOff } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { Scanner } from './Materials';
import { unlockScanSound } from '../lib/scan-feedback';
import { closeCameraRoom, createCameraPeer, createCameraRoom, listenCameraSignals, sendCameraSignal, waitForCameraIce } from '../lib/home-camera';
import type { Active, Material } from './Materials';

type Mode = 'home' | 'location' | 'study';

export default function HomeStation() {
  const { settings, refresh } = useSession();
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>('home');
  const [destination, setDestination] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const [selected, setSelected] = useState<Material | null>(null);
  const [page, setPage] = useState(0);
  const [scanKey, setScanKey] = useState(0);
  const [message, setMessage] = useState('무엇을 할까요?');
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraRoom, setCameraRoom] = useState<{ roomId: string; joinCode: string } | null>(null);
  const [cameraState, setCameraState] = useState<'off' | 'waiting' | 'connecting' | 'connected' | 'error'>('off');
  const [cameraError, setCameraError] = useState('');
  const cameraPeerRef = useRef<RTCPeerConnection | null>(null);
  const cameraRoomIdRef = useRef('');
  const stopCameraSignalsRef = useRef<(() => void) | null>(null);
  const locations = useMemo(() => [...new Set(settings.materialLocations ?? [])], [settings.materialLocations]);

  async function disconnectPhoneCamera(removeRoom = true) {
    stopCameraSignalsRef.current?.();
    stopCameraSignalsRef.current = null;
    cameraPeerRef.current?.close();
    cameraPeerRef.current = null;
    setCameraStream(null);
    setCameraState('off');
    setCameraRoom(null);
    setCameraError('');
    const roomId = cameraRoomIdRef.current;
    cameraRoomIdRef.current = '';
    if (removeRoom && roomId) await closeCameraRoom(roomId);
  }

  async function connectPhoneCamera() {
    setMode('home');
    await disconnectPhoneCamera();
    setCameraState('waiting');
    setCameraError('');
    try {
      const room = await createCameraRoom();
      cameraRoomIdRef.current = room.roomId;
      setCameraRoom(room);
      const peer = createCameraPeer();
      cameraPeerRef.current = peer;
      peer.addTransceiver('video', { direction: 'recvonly' });
      peer.ontrack = (event) => {
        const incoming = event.streams[0] ?? new MediaStream([event.track]);
        setCameraStream(incoming);
        setCameraState('connected');
        setCameraError('');
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'connected') setCameraState('connected');
        else if (peer.connectionState === 'connecting') setCameraState('connecting');
        else if (peer.connectionState === 'failed') {
          setCameraState('error');
          setCameraError('아이폰과 직접 연결하지 못했어요. 두 기기가 같은 Wi-Fi에 연결되어 있는지 확인해 주세요.');
        } else if (peer.connectionState === 'disconnected') setCameraState('connecting');
      };
      stopCameraSignalsRef.current = listenCameraSignals(room.roomId, 'station', async (signal) => {
        if (signal.type !== 'answer' || peer.signalingState !== 'have-local-offer') return;
        await peer.setRemoteDescription(signal.payload);
        setCameraState('connecting');
      }, (reason) => {
        if (reason instanceof Error) setCameraError(reason.message);
      });
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await waitForCameraIce(peer);
      if (!peer.localDescription) throw new Error('카메라 연결 정보를 만들지 못했어요.');
      await sendCameraSignal(room.roomId, 'station', 'offer', peer.localDescription);
      setCameraState('waiting');
      setMessage('아이폰에서 /home-camera를 열고 연결 코드를 입력하세요.');
    } catch (error) {
      setCameraState('error');
      setCameraError(error instanceof Error ? error.message : '아이폰 카메라 연결을 준비하지 못했어요.');
    }
  }

  useEffect(() => () => {
    stopCameraSignalsRef.current?.();
    cameraPeerRef.current?.close();
    const roomId = cameraRoomIdRef.current;
    if (roomId) void closeCameraRoom(roomId);
  }, []);

  const { data: active, isLoading: activeLoading, refetch: refreshActive } = useQuery({
    queryKey: ['material-active'],
    queryFn: () => get<Active | null>('/api/materials/active'),
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (!destination && locations.length) setDestination(locations[0]);
  }, [destination, locations]);

  useEffect(() => {
    if (!active) return;
    const next = active.progress_unit === 'round'
      ? (active.page_from ?? active.pages_done ?? 0) + 1
      : (active.page_from ?? active.pages_done ?? 0);
    setPage(next);
  }, [active?.id, active?.page_from, active?.pages_done, active?.progress_unit]);

  async function saveLocation(name: string) {
    const value = name.trim().slice(0, 80);
    if (!value) return;
    try {
      if (!locations.includes(value)) {
        await patch('/api/settings', { materialLocations: [...locations, value] });
        await refresh();
      }
      setDestination(value);
      setNewLocation('');
      setMessage(`보관 위치를 ‘${value}’로 선택했어요. 책을 스캔하세요.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '보관 위치를 저장하지 못했어요.');
    }
  }

  async function moveBook(code: string) {
    if (!destination) {
      setMessage('먼저 이동할 위치를 선택하세요.');
      return;
    }
    try {
      const item = await get<Material>(`/api/materials/lookup/${encodeURIComponent(code)}`);
      if (item.kind !== 'book') {
        setMessage('등록된 책 QR 라벨을 스캔해 주세요.');
        return;
      }
      await patch(`/api/materials/${item.id}`, { location: destination });
      setMessage(`${item.title} → ${destination} 옮겼어요`);
      navigator.vibrate?.(45);
      void qc.invalidateQueries({ queryKey: ['materials'] });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '책을 찾거나 위치를 변경하지 못했어요.');
    }
  }

  async function findBook(code: string) {
    try {
      const item = await get<Material>(`/api/materials/lookup/${encodeURIComponent(code)}`);
      if (item.kind !== 'book') {
        setMessage('등록된 책 QR 라벨을 스캔해 주세요.');
        setScanKey((key) => key + 1);
        return;
      }
      setSelected(item);
      setMessage(`${item.title}을(를) 찾았어요.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '등록된 책을 찾지 못했어요.');
      setScanKey((key) => key + 1);
    }
  }

  async function startStudy() {
    if (!selected) return;
    try {
      await post(`/api/materials/${selected.id}/start`, {});
      setSelected(null);
      await refreshActive();
      setMessage('공부를 시작했어요.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '공부를 시작하지 못했어요.');
    }
  }

  async function finishStudy() {
    if (!active) return;
    try {
      if (active.kind === 'book') {
        await post(`/api/materials/sessions/${active.id}/finish`, { page_to: Math.max(0, page) });
      } else {
        await post(`/api/materials/sessions/${active.id}/finish`, { done: true });
      }
      await Promise.all([
        refreshActive(),
        qc.invalidateQueries({ queryKey: ['materials'] }),
        qc.invalidateQueries({ queryKey: ['material-history', active.material_id] }),
      ]);
      setMode('home');
      setMessage('공부 기록을 저장했어요.');
      navigator.vibrate?.([40, 60, 40]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '공부 기록을 저장하지 못했어요.');
    }
  }

  function goHome() {
    setMode('home');
    setSelected(null);
    setMessage('무엇을 할까요?');
  }

  return (
    <main className="home-station">
      <header className="home-station-header">
        <div className="home-station-brand"><span className="home-station-mark">I</span><div><b>INFOtype</b><small>HOME STATION</small></div></div>
        <div className="home-station-header-actions">
          <span className={'home-station-camera-state' + (cameraState === 'connected' ? ' is-connected' : '')}>
            {cameraState === 'connected' ? <Wifi size={15} /> : <WifiOff size={15} />}
            {cameraState === 'connected' ? '아이폰 연결됨' : '카메라'}
          </span>
          <button className="home-station-pair-button" type="button" onClick={() => void connectPhoneCamera()}><Camera size={16} /> 아이폰 연결</button>
          {mode !== 'home' && <button className="home-station-back" type="button" onClick={goHome}><ArrowLeft size={18} /> 처음</button>}
        </div>
      </header>

      {mode === 'home' && (
        <section className="home-station-content home-station-screen-home">
          <div className="home-station-welcome"><span>HOME</span><h1>무엇을 할까요?</h1></div>
          {active && (
            <div className="home-station-active" role="status">
              <span className="home-station-live" />
              <span><b>공부 진행 중 · {active.title}</b><small>아래 ‘공부 마치기’에서 진도를 저장하세요.</small></span>
              <Square size={22} />
            </div>
          )}
          {cameraRoom && cameraState !== 'connected' && (
            <div className="home-station-pair-card" role="status">
              <div><b>아이폰에서 카메라 연결</b><small>아이폰 Safari에서 https://infotype.pages.dev/home-camera 를 열고 아래 코드를 입력하세요.</small></div>
              <strong>{cameraRoom.joinCode}</strong>
              {cameraError && <small className="home-station-pair-error">{cameraError}</small>}
            </div>
          )}
          {cameraState === 'connected' && (
            <div className="home-station-pair-connected" role="status"><Wifi size={17} /> 아이폰 후면 카메라 연결 완료 · 아래 기능에서 책을 스캔할 수 있어요.</div>
          )}
          {cameraState === 'error' && !cameraRoom && cameraError && <p className="home-station-pair-error" role="alert">{cameraError}</p>}
          <div className="home-station-actions">
            <button type="button" className="home-station-action location" onClick={() => { void unlockScanSound(); setMode('location'); setMessage('책을 옮길 위치를 선택한 뒤 책 QR을 스캔하세요.'); }}>
              <MapPin size={38} strokeWidth={1.8} /><b>위치 변경</b><span>보관 위치를 선택하고 책을 스캔</span>
            </button>
            <button type="button" className="home-station-action study" onClick={() => { void unlockScanSound(); setMode('study'); setSelected(null); setMessage(active ? '진행 중인 공부를 마무리하세요.' : '공부할 책의 QR을 스캔하세요.'); }}>
              <BookOpen size={38} strokeWidth={1.8} /><b>{active ? '공부 마치기' : '공부하기'}</b><span>{active ? '진도와 공부 시간을 저장' : '책을 스캔하고 시작 버튼 누르기'}</span>
            </button>
          </div>
          <p className="home-station-status">{activeLoading ? '공부 상태 확인 중…' : message}</p>
        </section>
      )}

      {mode === 'location' && (
        <section className="home-station-content home-station-screen-location">
          <div className="home-station-welcome"><span>LOCATION</span><h1>책 위치 변경</h1><p>위치를 선택한 다음 책 라벨을 카메라에 보여 주세요.</p></div>
          <div className="home-station-location-picker">
            <label htmlFor="home-station-location">이동할 위치</label>
            <select id="home-station-location" value={destination} onChange={(e) => { setDestination(e.target.value); setMessage(`선택한 위치: ${e.target.value}`); }}>
              <option value="">위치를 선택하세요</option>
              {locations.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <form onSubmit={(e) => { e.preventDefault(); void saveLocation(newLocation); }}>
              <input value={newLocation} onChange={(e) => setNewLocation(e.target.value)} maxLength={80} placeholder="새 위치 이름 (예: 책장 2단)" />
              <button type="submit" disabled={!newLocation.trim()}>추가</button>
            </form>
          </div>
          <div className="home-station-camera"><Scanner continuous manualEntry={false} scanSound sourceStream={cameraStream} hint="선택한 위치로 옮길 책의 기존 QR·바코드를 차례로 비춰 주세요." onCode={(code) => { void moveBook(code); }} /></div>
          <p className="home-station-status" role="status">{message}</p>
        </section>
      )}

      {mode === 'study' && (
        <section className="home-station-content home-station-screen-study">
          <div className="home-station-welcome"><span>STUDY</span><h1>{active ? '공부 중' : selected ? '공부 시작' : '책 스캔'}</h1><p>{active ? '끝낸 쪽이나 회차를 입력하고 저장하세요.' : '공부할 책의 기존 QR 라벨을 카메라에 보여 주세요.'}</p></div>
          {active ? (
            <div className="home-station-study-card">
              <span className="home-station-live" />
              <h2>{active.title}</h2>
              <p>{active.code} · {active.progress_unit === 'round' ? '회차 기록' : '쪽수 기록'}</p>
              <label>{active.progress_unit === 'round' ? '마지막으로 끝낸 회차' : '끝낸 쪽수'}</label>
              <input type="number" min={0} max={5000} value={page} onChange={(e) => setPage(Number(e.target.value))} />
              <button type="button" className="home-station-primary" onClick={() => void finishStudy()}><CheckCircle2 size={22} /> 종료하고 저장</button>
            </div>
          ) : selected ? (
            <div className="home-station-study-card">
              <h2>{selected.title}</h2>
              <p>{selected.code} · 현재 {selected.progress_unit === 'round' ? `${selected.pages_done ?? 0}회` : `p.${selected.pages_done ?? 0}`}</p>
              <button type="button" className="home-station-primary" onClick={() => void startStudy()}><Play size={22} fill="currentColor" /> 공부 시작</button>
              <button type="button" className="home-station-secondary" onClick={() => { setSelected(null); setMessage('다른 책을 스캔하세요.'); }}>다른 책 스캔</button>
            </div>
          ) : (
            <div className="home-station-camera"><Scanner key={scanKey} manualEntry={false} scanSound sourceStream={cameraStream} hint="등록된 책의 QR·바코드를 카메라에 보여 주세요." onCode={(code) => { void findBook(code); }} /></div>
          )}
          <p className="home-station-status" role="status">{message}</p>
        </section>
      )}
      <footer className="home-station-footer">INFOtype · 개인 자료함</footer>
    </main>
  );
}
