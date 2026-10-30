import { del, get, post } from './api';

export type CameraSide = 'station' | 'camera';
export type CameraSignal = { id: number; from: CameraSide; type: 'offer' | 'answer'; payload: RTCSessionDescriptionInit };
export type CameraRoom = { roomId: string; joinCode: string };

export async function createCameraRoom() {
  return post<CameraRoom>('/api/home-camera/rooms', {});
}

export async function joinCameraRoom(joinCode: string) {
  return post<{ roomId: string }>('/api/home-camera/rooms/join', { joinCode });
}

export async function sendCameraSignal(roomId: string, side: CameraSide, type: 'offer' | 'answer', payload: RTCSessionDescriptionInit) {
  return post<{ id: number }>(`/api/home-camera/rooms/${encodeURIComponent(roomId)}/messages`, { side, type, payload });
}

export function listenCameraSignals(
  roomId: string,
  side: CameraSide,
  onSignal: (signal: CameraSignal) => void | Promise<void>,
  onError?: (error: unknown) => void,
) {
  let stopped = false;
  let cursor = 0;
  let timer = 0;
  let delay = 900;
  let failures = 0;

  const poll = async () => {
    if (stopped) return;
    try {
      const result = await get<{ cursor: number; messages: CameraSignal[] }>(
        `/api/home-camera/rooms/${encodeURIComponent(roomId)}/messages?side=${side}&after=${cursor}`,
      );
      cursor = Math.max(cursor, result.cursor || 0);
      failures = 0;
      delay = 900;
      for (const signal of result.messages ?? []) {
        if (stopped) break;
        try { await onSignal(signal); } catch (error) { onError?.(error); }
      }
    } catch (error) {
      failures++;
      if (failures === 1 || failures % 5 === 0) onError?.(error);
      delay = Math.min(5000, 900 * 2 ** Math.min(failures, 3));
    }
    if (!stopped) timer = window.setTimeout(() => void poll(), delay);
  };

  void poll();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}

export function createCameraPeer() {
  return new RTCPeerConnection({
    iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
    iceCandidatePoolSize: 2,
  });
}

export async function waitForCameraIce(peer: RTCPeerConnection, timeoutMs = 8000) {
  if (peer.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => { if (peer.iceGatheringState === 'complete') finish(); };
    const timer = window.setTimeout(finish, timeoutMs);
    peer.addEventListener('icegatheringstatechange', check);
    check();
  });
}

export async function closeCameraRoom(roomId: string) {
  try { await del(`/api/home-camera/rooms/${encodeURIComponent(roomId)}`); } catch { /* Room expires automatically. */ }
}
