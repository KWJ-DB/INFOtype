/**
 * 얼굴 확인: the front camera in a round window over the page, a few looks of the face (numbers, never a photo),
 * for signing in and for saving on a device that has no passkey.
 */
import { describeFace, loadFaceId } from './faceId';

const FACE_SESSION = 'infotype.face-session';
export const faceSession = () => { try { return localStorage.getItem(FACE_SESSION) === '1'; } catch { return false; } };
export const setFaceSession = (on: boolean) => { try { on ? localStorage.setItem(FACE_SESSION, '1') : localStorage.removeItem(FACE_SESSION); } catch { /* storage off */ } };

export class FaceCancelled extends Error { name = 'FaceCancelled'; }

let open: Promise<number[][]> | null = null;

/** Four looks of the face, a little apart in time. Rejects when cancelled or when no face is seen in 20 seconds. */
export function captureFace(): Promise<number[][]> {
  open ??= run().finally(() => { open = null; });
  return open;
}

async function run(): Promise<number[][]> {
  const wrap = document.createElement('div');
  wrap.className = 'facecheck';
  wrap.innerHTML = '<div class="facecheck-ring"><video playsinline muted autoplay></video></div><div class="facecheck-dots"><i></i><i></i><i></i><i></i></div><button type="button" class="facecheck-cancel">취소</button>';
  document.body.appendChild(wrap);
  const video = wrap.querySelector('video')!;
  const dots = [...wrap.querySelectorAll<HTMLElement>('.facecheck-dots i')];
  let cancelled = false;
  let stream: MediaStream | null = null;
  const cancel = new Promise<never>((_, reject) => {
    wrap.querySelector('button')!.addEventListener('click', () => { cancelled = true; reject(new FaceCancelled('취소했어요.')); });
  });
  try {
    const work = (async () => {
      const [s] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false }),
        loadFaceId(),
      ]);
      stream = s;
      if (cancelled) { s.getTracks().forEach((t) => t.stop()); throw new FaceCancelled('취소했어요.'); }
      video.srcObject = s;
      await video.play().catch(() => undefined);
      wrap.classList.add('on');
      const looks: number[][] = [];
      const until = Date.now() + 20_000;
      while (!cancelled && looks.length < 4) {
        if (Date.now() > until) throw new Error('얼굴이 보이지 않아요. 다시 해 주세요.');
        const d = await describeFace(video).catch(() => null);
        if (d) { looks.push(Array.from(d, (x) => Math.round(x * 1e5) / 1e5)); dots[looks.length - 1]?.classList.add('on'); }
        await new Promise((r) => setTimeout(r, 120));
      }
      return looks;
    })();
    work.catch(() => undefined);
    return await Promise.race([work, cancel]);
  } finally {
    cancelled = true;
    (stream as MediaStream | null)?.getTracks().forEach((t) => t.stop());
    wrap.classList.add('out');
    setTimeout(() => wrap.remove(), 200);
  }
}
