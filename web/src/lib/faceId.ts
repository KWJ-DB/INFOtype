/**
 * My face as numbers: a 128-number descriptor per look, run on the device. The face is found with the same
 * face mesh the camera watch uses (works on iPad), straightened by the eyes and cropped, then described by
 * face-api's recognition model. Only the numbers go to the server; no picture is kept or sent.
 */
import { detectFace, loadModels } from './studyWatch';

type FaceApi = typeof import('@vladmandic/face-api');
let api: Promise<FaceApi> | null = null;
function load() {
  api ??= (async () => {
    const f = await import('@vladmandic/face-api');
    const tf = f.tf as unknown as { setBackend: (b: string) => Promise<boolean>; ready: () => Promise<void>; getBackend: () => string };
    await tf.setBackend('webgl').catch(() => false);
    await tf.ready?.();
    await f.nets.faceRecognitionNet.loadFromUri('/vision/faceapi');
    return f;
  })();
  api.catch(() => { api = null; });
  return api;
}
let usingCpu = false;
let warmed: Promise<void> | null = null;
/** Load both models and run each once on a blank picture: the graphics chip gets its first slow set-up done now, not during the check. */
export const preloadFaceId = () => {
  warmed ??= (async () => {
    const [f, m] = await Promise.all([load(), loadModels()]);
    const c = document.createElement('canvas'); c.width = 150; c.height = 150;
    const x = c.getContext('2d'); if (x) { x.fillStyle = '#888'; x.fillRect(0, 0, 150, 150); }
    try { m.face.detect(c); } catch { /* fine */ }
    try { await f.nets.faceRecognitionNet.computeFaceDescriptor(c); } catch { /* fine */ }
  })().catch(() => { warmed = null; });
  return warmed;
};

const crop = typeof document !== 'undefined' ? document.createElement('canvas') : null;

/** One look at the face in the video: its descriptor, or null when no single clear face is there. */
export async function describeFace(video: HTMLVideoElement, found?: ReturnType<typeof detectFace>): Promise<number[] | null> {
  const [f, m] = await Promise.all([load(), loadModels()]);
  if (!crop || !video.videoWidth) return null;
  let res;
  // the face points just found by the caller are used as they are (no second search)
  if (found) res = found; else try { res = detectFace(m.face, video); } catch { return null; }
  // the nearest (largest) face, wherever it is in the picture
  const faces = res.faceLandmarks ?? [];
  const width = (F: typeof faces[number]) => Math.abs(F[454].x - F[234].x);
  const L = [...faces].sort((a, b) => width(b) - width(a))[0];
  if (!L) return null;
  // a second face just as near: not sure whose look this is
  if (faces.length > 1 && width(faces.find((F) => F !== L)!) > width(L) * 0.8) return null;
  const W = video.videoWidth, H = video.videoHeight;
  const avg = (ids: number[]) => ids.reduce((a, i) => ({ x: a.x + L[i].x * W / ids.length, y: a.y + L[i].y * H / ids.length }), { x: 0, y: 0 });
  const eyeA = avg([33, 133, 159, 145]), eyeB = avg([263, 362, 386, 374]);
  const angle = Math.atan2(eyeB.y - eyeA.y, eyeB.x - eyeA.x);
  const eyeDist = Math.hypot(eyeB.x - eyeA.x, eyeB.y - eyeA.y);
  if (eyeDist < 24) return null; // too far away to read well
  // centre a little below the eyes, a box about 2.4 eye-widths across (like the aligned faces the model learnt on)
  const mid = { x: (eyeA.x + eyeB.x) / 2, y: (eyeA.y + eyeB.y) / 2 };
  const size = eyeDist * 2.4;
  const cx = mid.x - Math.sin(angle) * eyeDist * 0.45, cy = mid.y + Math.cos(angle) * eyeDist * 0.45;
  crop.width = 150; crop.height = 150;
  const ctx = crop.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // a face near the edge of the picture: the part outside is neutral grey, not black
  ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, 150, 150);
  ctx.translate(75, 75);
  ctx.rotate(-angle);
  ctx.scale(150 / size, 150 / size);
  ctx.drawImage(video, -cx, -cy);
  const run = async () => Array.from((await f.nets.faceRecognitionNet.computeFaceDescriptor(crop)) as Float32Array);
  let d = await run();
  // some tablets give broken numbers on the graphics chip: work it out on the processor instead
  const bad = (v: number[]) => v.length !== 128 || v.some((x) => !Number.isFinite(x)) || v.every((x) => x === 0);
  if (bad(d) && !usingCpu) {
    usingCpu = true;
    await (f.tf as unknown as { setBackend: (b: string) => Promise<boolean> }).setBackend('cpu');
    d = await run();
  }
  if (bad(d)) return null;
  return d.map((v) => Math.round(v * 1e5) / 1e5);
}
