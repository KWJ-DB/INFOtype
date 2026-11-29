/**
 * The kiosk tells the student's own face from anyone else's (a manager walking past): a few pictures of the face are
 * kept on this device only (as numbers, not photos) and each face the camera sees is compared with them.
 */
type FaceApi = typeof import('@vladmandic/face-api');

const KEY = 'infotype.kiosk-face';
/** how many pictures setting up takes (they are never replaced by learnt ones) */
export const CORE = 40;
const MODELS = '/models/face';
/** how close a face must be to the kept ones (lower is stricter; 0.6 is the usual line) */
/** 닮은 정도 70% or more (distance 0.3 or less) is the student */
export const MATCH = 0.3;
/** faces kept: the ones from setting up, then more learnt while in use (newest replace the oldest learnt ones) */
const MAX = 240;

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
  // a bigger look finds a small face (the iPad stands to the side, the student further away)
  const r = await f.detectSingleFace(video, new f.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 })).withFaceLandmarks(true).withFaceDescriptor();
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

export function faceDistance(d: Float32Array, kept: number[][]): number {
  let best = Infinity;
  for (const k of kept) {
    let s = 0;
    for (let i = 0; i < 128; i++) { const x = d[i] - k[i]; s += x * x; }
    best = Math.min(best, Math.sqrt(s));
  }
  return best;
}

/** Is this face the student's? (no faces kept yet: nobody is told apart, every face counts) */
export function isMe(d: Float32Array, kept = enrolledFaces()): boolean {
  if (!kept.length) return true;
  return faceDistance(d, kept) <= MATCH;
}

/**
 * Learning while in use: a face that is surely the student's (very close to the kept ones) but not the same as any
 * of them (a new angle, distance or light) is kept too, so the kiosk gets better at its corner of the desk.
 */
export function learnFace(d: Float32Array, kept: number[][]): number[][] {
  const dist = faceDistance(d, kept);
  if (!kept.length || dist >= MATCH || dist < 0.12) return kept;
  const core = kept.slice(0, CORE);
  const learnt = [...kept.slice(CORE), Array.from(d, (x) => Math.round(x * 1e5) / 1e5)].slice(-(MAX - CORE));
  const next = [...core, ...learnt];
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage off */ }
  return next;
}
