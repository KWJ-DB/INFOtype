/**
 * The kiosk tells the student's own face from anyone else's (a manager walking past): a few pictures of the face are
 * kept on this device only (as numbers, not photos) and each face the camera sees is compared with them.
 */
type FaceApi = typeof import('@vladmandic/face-api');

const KEY = 'infotype.kiosk-face';
/** how many pictures setting up takes, over five directions (they are never replaced by learnt ones) */
export const CORE = 200;
const MODELS = '/models/face';
/** how close a face must be to the kept ones (lower is stricter; 0.6 is the usual line) */
/** 닮은 정도 50% or more (distance 0.5 or less) is the student */
export const MATCH = 0.42;
/** faces kept: the ones from setting up, then more learnt while in use (newest replace the oldest learnt ones) */
const MAX = 400;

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
  let r = await f.detectSingleFace(video, new f.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 })).withFaceLandmarks(true).withFaceDescriptor();
  // a turned or far face: one more, finer look
  if (!r) r = await f.detectSingleFace(video, new f.TinyFaceDetectorOptions({ inputSize: 608, scoreThreshold: 0.25 })).withFaceLandmarks(true).withFaceDescriptor();
  return r?.descriptor ?? null;
}

const LEARN = 'infotype.kiosk-face-learned';
const read = (k: string): number[][] => {
  try {
    const v = JSON.parse(localStorage.getItem(k) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && x.length === 128) : [];
  } catch { return []; }
};
const round = (d: ArrayLike<number>) => Array.from(d, (x) => Math.round(x * 1e5) / 1e5);
/** The set-up faces (from the account) and the ones learnt on this device. */
export function enrolledFaces(): number[][] { return [...read(KEY), ...read(LEARN)]; }
export function saveFaces(list: (Float32Array | number[])[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list.map(round))); localStorage.removeItem(LEARN); } catch { /* storage off */ }
}
export function clearFaces() { try { localStorage.removeItem(KEY); localStorage.removeItem(LEARN); } catch { /* storage off */ } }
/** The account's faces, fetched and kept here (any kiosk signed in as the student uses them at once). */
export async function syncAccountFaces(get: (p: string) => Promise<{ descriptors: number[][] }>): Promise<number[][]> {
  const r = await get('/api/face');
  const list = (r.descriptors ?? []).filter((x) => Array.isArray(x) && x.length === 128);
  const old = JSON.stringify(read(KEY));
  if (JSON.stringify(list.map(round)) !== old) saveFaces(list);
  return enrolledFaces();
}

export function faceDistance(d: Float32Array, kept: number[][]): number {
  let best = Infinity;
  for (const k of kept) {
    let s = 0;
    for (let i = 0; i < 128; i++) { const x = d[i] - k[i]; s += x * x; }
    best = Math.min(best, Math.sqrt(s));
  }
  return best;
}

/** The nearest kept face, and the average of the five nearest (one odd picture alone does not make a match). */
export function faceScore(d: Float32Array, kept: number[][]): { nearest: number; near5: number } {
  const all: number[] = [];
  for (const k of kept) {
    let s = 0;
    for (let i = 0; i < 128; i++) { const x = d[i] - k[i]; s += x * x; }
    all.push(Math.sqrt(s));
  }
  all.sort((a, b) => a - b);
  const top = all.slice(0, Math.min(5, all.length));
  return { nearest: all[0] ?? Infinity, near5: top.length ? top.reduce((a, b) => a + b, 0) / top.length : Infinity };
}

/**
 * Is this face the student's? Close to the kept faces on the whole, not just to one of them: the nearest within 0.45
 * and the five nearest within 0.5 on average (no faces kept yet: nobody is told apart, every face counts).
 */
export function isMe(d: Float32Array, kept = enrolledFaces()): boolean {
  if (!kept.length) return false;
  const { nearest, near5 } = faceScore(d, kept);
  return nearest <= 0.38 && near5 <= MATCH;
}

/**
 * Learning while in use: a face that is surely the student's (very close to the kept ones) but not the same as any
 * of them (a new angle, distance or light) is kept too, so the kiosk gets better at its corner of the desk.
 */
export function learnFace(d: Float32Array, kept: number[][]): number[][] {
  const dist = faceDistance(d, kept);
  // only a face that is surely the student's is learnt (one only roughly alike would widen who counts)
  if (!kept.length || dist >= 0.35 || dist < 0.12) return kept;
  const learnt = [...read(LEARN), round(d)].slice(-(MAX - read(KEY).length));
  try { localStorage.setItem(LEARN, JSON.stringify(learnt)); } catch { /* storage off */ }
  return [...read(KEY), ...learnt];
}
