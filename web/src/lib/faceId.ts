/**
 * The kiosk tells the student's own face from anyone else's (a manager walking past): a few pictures of the face are
 * kept on this device only (as numbers, not photos) and each face the camera sees is compared with them.
 */
type FaceApi = typeof import('@vladmandic/face-api');

const KEY = 'infotype.kiosk-face';
const MODELS = '/models/face';
/** how close a face must be to the kept ones (lower is stricter; 0.6 is the usual line) */
const MATCH = 0.5;

let api: Promise<FaceApi> | null = null;
export function loadFaceId(): Promise<FaceApi> {
  api ??= (async () => {
    const f = await import('@vladmandic/face-api');
    await (f.tf as unknown as { ready: () => Promise<void> }).ready();
    await Promise.all([
      f.nets.tinyFaceDetector.loadFromUri(MODELS),
      f.nets.faceLandmark68TinyNet.loadFromUri(MODELS),
      f.nets.faceRecognitionNet.loadFromUri(MODELS),
    ]);
    return f;
  })().catch((e) => { api = null; throw e; });
  return api;
}

/** The numbers of the biggest face in the picture, or null when there is none. */
export async function describeFace(video: HTMLVideoElement): Promise<Float32Array | null> {
  const f = await loadFaceId();
  const r = await f.detectSingleFace(video, new f.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 })).withFaceLandmarks(true).withFaceDescriptor();
  return r?.descriptor ?? null;
}

export function enrolledFaces(): number[][] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && x.length === 128) : [];
  } catch { return []; }
}
export function saveFaces(list: Float32Array[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list.map((d) => Array.from(d, (x) => Math.round(x * 1e5) / 1e5)))); } catch { /* storage off */ }
}
export function clearFaces() { try { localStorage.removeItem(KEY); } catch { /* storage off */ } }

/** Is this face the student's? (no faces kept yet: nobody is told apart, every face counts) */
export function isMe(d: Float32Array, kept = enrolledFaces()): boolean {
  if (!kept.length) return true;
  let best = Infinity;
  for (const k of kept) {
    let s = 0;
    for (let i = 0; i < 128; i++) { const x = d[i] - k[i]; s += x * x; }
    best = Math.min(best, Math.sqrt(s));
  }
  return best < MATCH;
}
