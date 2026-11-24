/**
 * My face as numbers: a 128-number descriptor per look (face-api's recognition model, run on the device).
 * Only these numbers go to the server; no picture is kept or sent.
 */
type FaceApi = typeof import('@vladmandic/face-api');
let api: Promise<FaceApi> | null = null;
function load() {
  api ??= (async () => {
    const f = await import('@vladmandic/face-api');
    await Promise.all([
      f.nets.tinyFaceDetector.loadFromUri('/vision/faceapi'),
      f.nets.faceLandmark68Net.loadFromUri('/vision/faceapi'),
      f.nets.faceRecognitionNet.loadFromUri('/vision/faceapi'),
    ]);
    return f;
  })();
  api.catch(() => { api = null; });
  return api;
}
export const preloadFaceId = () => { void load().catch(() => undefined); };

/** One look at the face in the video: its descriptor, or null when no single clear face is there. */
export async function describeFace(video: HTMLVideoElement): Promise<number[] | null> {
  const f = await load();
  const r = await f.detectSingleFace(video, new f.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 })).withFaceLandmarks().withFaceDescriptor();
  if (!r || r.detection.score < 0.6) return null;
  return Array.from(r.descriptor, (v) => Math.round(v * 1e5) / 1e5);
}
