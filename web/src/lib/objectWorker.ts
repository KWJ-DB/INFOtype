/**
 * Looking for a phone (and a person) off the main thread. The object model gives no results on the graphics chip in
 * Safari/Chrome (tested), so it runs on the processor here, where it is accurate but too slow for the page itself.
 */
import { FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision';

let det: ObjectDetector | null = null;
const ready = (async () => {
  const files = await FilesetResolver.forVisionTasks('/vision');
  det = await ObjectDetector.createFromOptions(files, {
    baseOptions: { modelAssetPath: '/vision/efficientdet_lite2.tflite', delegate: 'CPU' },
    runningMode: 'IMAGE', scoreThreshold: 0.15, maxResults: 8, categoryAllowlist: ['person', 'cell phone'],
  });
})();

self.onmessage = async (e: MessageEvent<{ id: number; bmp: ImageBitmap }>) => {
  const { id, bmp } = e.data;
  let out: { name: string; score: number; area: number }[] = [];
  try {
    await ready;
    const r = det!.detect(bmp);
    out = (r.detections ?? []).map((d) => ({ name: d.categories?.[0]?.categoryName ?? '', score: d.categories?.[0]?.score ?? 0, area: ((d.boundingBox?.width ?? 0) * (d.boundingBox?.height ?? 0)) / (bmp.width * bmp.height) }));
  } catch { /* nothing found */ }
  bmp.close();
  (self as unknown as Worker).postMessage({ id, out });
};
