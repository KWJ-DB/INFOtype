/**
 * Camera code reader for 자료함 labels (QR and Code 128), book ISBNs (EAN-13) and codes already printed on worksheets.
 *
 * Why not the library's one-liner: it opens the camera at a low resolution and looks at the whole frame twice a second,
 * so thin printed barcodes were often missed. Here the camera requests full HD at 30 fps with continuous focus.
 * Decoding is paced separately from preview rendering; 4-core/low-power devices scan less aggressively so the
 * video remains smooth. The full image and a rotated copy are still checked periodically for difficult labels.
 */

type Hit = (text: string) => void;
export type ScanControls = {
  stop: () => void;
  /** Present when the camera has a flashlight. */
  torch?: (on: boolean) => Promise<void>;
  /** Present when the camera can zoom; values from the camera's own range. */
  zoom?: { min: number; max: number; set: (v: number) => Promise<void> };
  /** Camera focus controls, when exposed by the USB camera and browser. */
  focus?: {
    autofocus: () => Promise<boolean>;
    distance?: { min: number; max: number; step: number; value: number; set: (v: number) => Promise<boolean> };
    supported: boolean;
    autofocusAvailable: boolean;
  };
};

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

async function nativeDetector(): Promise<Detector | null> {
  const BD = (window as unknown as { BarcodeDetector?: { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector;
  if (!BD) return null;
  try {
    const supported = (await BD.getSupportedFormats?.()) ?? [];
    const want = ['qr_code', 'code_128', 'ean_13', 'ean_8', 'code_39', 'upc_a', 'data_matrix'].filter((f) => supported.includes(f));
    return want.length ? new BD({ formats: want }) : null;
  } catch {
    return null;
  }
}

export async function startScanner(video: HTMLVideoElement, onHit: Hit, options: { continuous?: boolean; stream?: MediaStream } = {}): Promise<ScanControls> {
  const ownsStream = !options.stream;
  const stream = options.stream ?? await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1920, max: 1920 },
      height: { ideal: 1080, max: 1080 },
      frameRate: { ideal: 30, max: 30 },
    },
  });
  const track = stream.getVideoTracks()[0];
  type NumericRange = { min: number; max: number; step?: number };
  type Caps = MediaTrackCapabilities & {
    torch?: boolean;
    zoom?: NumericRange;
    focusMode?: string[];
    focusDistance?: NumericRange;
  };
  type FocusSettings = MediaTrackSettings & { focusDistance?: number };
  const caps = (ownsStream ? track.getCapabilities?.() ?? {} : {}) as Caps;
  const focusModes = caps.focusMode ?? [];
  const focusModeCandidates = focusModes.length
    ? ['continuous', 'single-shot'].filter((mode) => focusModes.includes(mode))
    : ['continuous', 'single-shot'];

  // Ask autofocus to prioritize the center of the preview, where the scan guide sits.
  // Some UVC webcams do not report focusMode in getCapabilities(), so probe the
  // standard autofocus modes and gracefully fall back when the driver rejects them.
  async function autofocus(): Promise<boolean> {
    for (const mode of focusModeCandidates) {
      try {
        await track.applyConstraints({
          advanced: [{
            focusMode: mode,
            pointsOfInterest: [{ x: 0.5, y: 0.5 }],
          } as MediaTrackConstraintSet],
        });
        return true;
      } catch {
        try {
          await track.applyConstraints({ advanced: [{ focusMode: mode } as MediaTrackConstraintSet] });
          return true;
        } catch {
          // Try the next standard autofocus mode.
        }
      }
    }
    return false;
  }

  // Focus is asked for in the background: the preview must not wait for the camera driver.
  let autofocusAtOpen = true;
  if (ownsStream) void autofocus().then((ok) => { autofocusAtOpen = ok; }).catch(() => undefined);

  const focusRange = caps.focusDistance;
  const focusSetting = (track.getSettings() as FocusSettings).focusDistance;
  const focusDistance = focusRange && focusModes.includes('manual') ? {
    min: focusRange.min,
    max: focusRange.max,
    step: focusRange.step && focusRange.step > 0 ? focusRange.step : Math.max((focusRange.max - focusRange.min) / 100, 0.01),
    value: typeof focusSetting === 'number' ? focusSetting : (focusRange.min + focusRange.max) / 2,
    set: async (value: number): Promise<boolean> => {
      try {
        await track.applyConstraints({
          advanced: [{
            focusMode: 'manual',
            focusDistance: Math.min(focusRange.max, Math.max(focusRange.min, value)),
          } as MediaTrackConstraintSet],
        });
        return true;
      } catch {
        return false;
      }
    },
  } : undefined;
  video.srcObject = stream;
  video.setAttribute('playsinline', 'true');
  video.muted = true;
  void video.play().catch(() => undefined);

  const native = await nativeDetector();
  // Decoding runs in a worker (one frame at a time), so the preview never stutters.
  const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
  let reqId = 0;
  const pending = new Map<number, (t: string | null) => void>();
  worker.onmessage = (e: MessageEvent<{ id: number; text: string | null }>) => { pending.get(e.data.id)?.(e.data.text); pending.delete(e.data.id); };
  const decode = (c: HTMLCanvasElement, hard: boolean, tilt: boolean) => new Promise<string | null>((resolve) => {
    const img = ctx.getImageData(0, 0, c.width, c.height);
    const id = ++reqId;
    pending.set(id, resolve);
    worker.postMessage({ id, data: img.data, w: img.width, h: img.height, hard, tilt }, [img.data.buffer]);
  });
  const lowPowerDevice = (navigator.hardwareConcurrency || 8) <= 4;
  const scanDelayMs = lowPowerDevice ? 120 : 40;
  const settings = track.getSettings();
  console.info(
    `[INFOtype scanner] ${track.label || 'camera'} · ${settings.width ?? '?'}×${settings.height ?? '?'} · ${settings.frameRate ?? '?'}fps · ${native ? 'native detector' : 'ZXing'}`,
  );
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  let stopped = false;
  let frame = 0;
  // In continuous mode, a label held in view counts once; the same label can be read again after a short pause.
  const continuous = options.continuous === true;
  const seen = new Map<string, number>();

  /** Draw part of the frame (fractions of the picture), at most `maxW` pixels wide, optionally turned 90°. */
  const grab = (x: number, y: number, w: number, h: number, maxW: number, turn = false, upscale = false) => {
    const vw = video.videoWidth, vh = video.videoHeight;
    const sx = vw * x, sy = vh * y, sw = vw * w, sh = vh * h;
    // The small-QR pass crops around the scan guide and enlarges that crop so
    // the QR finder patterns occupy more pixels for the QR-only decoder.
    const scale = upscale ? Math.min(2, maxW / sw) : Math.min(1, maxW / sw);
    const cw = Math.max(1, Math.round(sw * scale)), ch = Math.max(1, Math.round(sh * scale));
    canvas.width = turn ? ch : cw;
    canvas.height = turn ? cw : ch;
    ctx.save();
    ctx.imageSmoothingEnabled = !upscale;
    if (upscale) ctx.imageSmoothingQuality = 'high';
    if (turn) { ctx.translate(ch, 0); ctx.rotate(Math.PI / 2); }
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, cw, ch);
    ctx.restore();
    return canvas;
  };

  const tick = async () => {
    if (stopped) return;
    // Hidden tab or a burst/dialog animating: don't steal the main thread.
    if (document.hidden) { setTimeout(() => void tick(), 400); return; }
    if (video.readyState >= 2 && video.videoWidth) {
      frame++;
      // Keep the live preview responsive on 4-core ARM boards: scan the center
      // most often, and inspect the full/rotated image less frequently.
      const which = lowPowerDevice
        ? frame % 16 === 0 ? 'turn' : frame % 8 === 0 ? 'full' : frame % 4 === 0 ? 'qr' : 'middle'
        : frame % 10 === 0 ? 'turn' : frame % 6 === 0 ? 'qr' : frame % 3 === 0 ? 'full' : 'middle';
      // Keep a full-resolution whole-frame pass and add a separate enlarged
      // center crop for small QR labels. The crop matches the on-screen guide.
      const thoroughFrame = which === 'full' || which === 'qr';
      const c = which === 'middle'
        ? grab(0.1, 0.2, 0.8, 0.6, 1100)
        : which === 'full'
          ? grab(0, 0, 1, 1, 1280)
          : which === 'qr'
            ? grab(0.25, 0.22, 0.5, 0.56, 1100, false, true)
            : grab(0.15, 0.1, 0.7, 0.8, 1000, true);
      let text: string | null = null;
      if (native) {
        try { text = (await native.detect(c))[0]?.rawValue ?? null; } catch { /* fall through to the worker */ }
      }
      if (!text && !stopped) text = await decode(c, thoroughFrame, which !== 'turn');
      if (text && !stopped) {
        const clean = text.trim();
        if (!continuous) {
          stopped = true;
          stop();
          onHit(clean);
          return;
        }
        const at = seen.get(clean) ?? 0;
        if (Date.now() - at > 4000) onHit(clean);
        seen.set(clean, Date.now());
      }
    }
    setTimeout(() => void tick(), scanDelayMs);
  };

  function stop() {
    stopped = true;
    worker.terminate();
    pending.forEach((r) => r(null));
    pending.clear();
    if (ownsStream) stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  }

  void tick();
  return {
    stop,
    torch: caps.torch ? (on) => track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }) : undefined,
    zoom: caps.zoom && caps.zoom.max > caps.zoom.min
      ? { min: caps.zoom.min, max: caps.zoom.max, set: (v) => track.applyConstraints({ advanced: [{ zoom: v } as MediaTrackConstraintSet] }) }
      : undefined,
    focus: ownsStream ? {
      autofocus,
      distance: focusDistance,
      // Always show a retry action: some UVC drivers accept focus constraints
      // even when they omit focusMode from getCapabilities().
      supported: true,
      get autofocusAvailable() { return autofocusAtOpen; },
    } : undefined,
  };
}
