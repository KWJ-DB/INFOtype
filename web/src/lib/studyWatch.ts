/**
 * Watching a sitting through the front camera, on the device only (no picture leaves it, none is shown):
 * whether you are there, asleep, on your phone or looking away, how often you yawn, and an overall focus score.
 * Head bowed over a book often hides the face, so a person still seen in the frame counts as there.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FaceLandmarker, ObjectDetector } from '@mediapipe/tasks-vision';

export type WatchState = 'off' | 'loading' | 'calibrating' | 'focus' | 'down' | 'away' | 'drowsy' | 'asleep' | 'phone' | 'looking' | 'other' | 'error';
export type WatchStats = {
  seconds: number; focused: number; away: number; drowsy: number; phone: number; looking: number;
  yawns: number; phoneTimes: number; awayTimes: number; drowsyTimes: number; lookingTimes: number; others: number; autoPauses: number;
  blinksPerMin: number; score: number | null; longestFocus: number;
};
export type WatchEvent = { at: number; kind: Exclude<WatchState, 'off' | 'loading' | 'calibrating' | 'focus' | 'down' | 'error'>; sec: number };
export type WatchReport = WatchStats & { events: WatchEvent[] };

const med = (a: number[]) => { const x = [...a].sort((m, n) => m - n); return x.length ? x[Math.floor(x.length / 2)] : 0; };
const blank = (): WatchStats => ({ seconds: 0, focused: 0, away: 0, drowsy: 0, phone: 0, looking: 0, yawns: 0, phoneTimes: 0, awayTimes: 0, drowsyTimes: 0, lookingTimes: 0, others: 0, autoPauses: 0, blinksPerMin: 0, score: null, longestFocus: 0 });

/** How long each thing must last before it counts (seconds). */
const T = { away: 10, drowsy: 2.5, asleep: 15, phone: 2, looking: 8, pauseAway: 60, pauseAsleep: 20, pausePhone: 45, back: 3 };

let models: Promise<{ face: FaceLandmarker; obj: ObjectDetector | null }> | null = null;
function loadModels() {
  if (!models) {
    models = (async () => {
      const v = await import('@mediapipe/tasks-vision');
      const files = await v.FilesetResolver.forVisionTasks('/vision');
      const make = async (delegate: 'GPU' | 'CPU') => v.FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/vision/face_landmarker.task', delegate },
        runningMode: 'VIDEO', numFaces: 2, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
        minFaceDetectionConfidence: 0.4, minFacePresenceConfidence: 0.4, minTrackingConfidence: 0.4,
      });
      const face = await make('GPU').catch(() => make('CPU'));
      const obj = await v.ObjectDetector.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/vision/efficientdet_lite0.tflite', delegate: 'CPU' },
        runningMode: 'VIDEO', scoreThreshold: 0.35, maxResults: 6, categoryAllowlist: ['person', 'cell phone', 'book', 'laptop'],
      }).catch(() => null);
      return { face, obj };
    })();
    models.catch(() => { models = null; });
  }
  return models;
}

/** Head turn and tilt from the face's transformation matrix (degrees). */
function pose(m: number[] | undefined) {
  if (!m || m.length < 16) return null;
  // column-major 4x4; rotation part
  const r20 = m[2], r21 = m[6], r22 = m[10], r10 = m[1], r00 = m[0];
  const yaw = Math.atan2(-r20, Math.hypot(r21, r22)) * 180 / Math.PI;
  const pitch = Math.atan2(r21, r22) * 180 / Math.PI;
  const roll = Math.atan2(r10, r00) * 180 / Math.PI;
  return { yaw, pitch, roll };
}

let audio: AudioContext | null = null;
/** A short tone (a soft one for a nudge, a loud repeated one to wake up). */
export function chime(kind: 'nudge' | 'alarm') {
  try {
    audio ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    void audio.resume();
    const at = audio.currentTime;
    const beeps = kind === 'alarm' ? [0, 0.28, 0.56, 0.84] : [0, 0.18];
    for (const [i, t] of beeps.entries()) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = kind === 'alarm' ? 'square' : 'sine';
      o.frequency.value = kind === 'alarm' ? 880 : i ? 784 : 659;
      g.gain.setValueAtTime(0.0001, at + t);
      g.gain.exponentialRampToValueAtTime(kind === 'alarm' ? 0.35 : 0.15, at + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, at + t + 0.2);
      o.connect(g).connect(audio.destination); o.start(at + t); o.stop(at + t + 0.22);
    }
  } catch { /* no sound */ }
}

export type WatchOptions = {
  /** Pause or resume the sitting; `reason` says why. */
  onPause?: (paused: boolean) => void;
  isPaused?: () => boolean;
  sound?: boolean;
  autoPause?: boolean;
};

export function useStudyWatch(enabled: boolean, opts: WatchOptions = {}) {
  const [state, setState] = useState<WatchState>('off');
  const [stats, setStats] = useState<WatchStats>(blank);
  const optRef = useRef(opts); optRef.current = opts;
  const reportRef = useRef<WatchReport>({ ...blank(), events: [] });

  useEffect(() => {
    if (!enabled) { setState('off'); return; }
    let stopped = false;
    let stream: MediaStream | null = null;
    let raf = 0;
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.setAttribute('playsinline', '');
    // kept off screen: nothing of the camera is shown
    Object.assign(video.style, { position: 'fixed', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none', left: '-10px', top: '-10px' });
    document.body.appendChild(video);

    const s = reportRef.current;
    // live trackers
    let lastFace = 0, lastPerson = 0, lastPhone = -1e9, phoneHits: number[] = [];
    let eyesShutSince = 0, lookingSince = 0, jawSince = 0, blinkShut = false, blinks = 0;
    let base: { yaw: number; pitch: number } | null = null;
    const calib: { yaw: number; pitch: number }[] = [];
    let current: WatchState = 'calibrating';
    let since = performance.now(), focusRun = 0;
    let pausedByMe = false, backSince = 0, alarmAt = 0, nudgeAt = 0;
    const flash = document.createElement('div');
    flash.className = 'watch-flash';
    flash.setAttribute('aria-hidden', 'true');
    document.body.appendChild(flash);
    let lastTick = performance.now(), lastObj = 0, lastFaceRun = 0;
    let face: FaceLandmarker | null = null, obj: ObjectDetector | null = null;

    const enter = (next: WatchState, now: number) => {
      if (next === current) return;
      // close the previous one into the log
      const sec = Math.round((now - since) / 1000);
      if (['away', 'drowsy', 'asleep', 'phone', 'looking', 'other'].includes(current) && sec >= 1) s.events.push({ at: Date.now() - sec * 1000, kind: current as WatchEvent['kind'], sec });
      if (next === 'away') s.awayTimes++;
      if (next === 'drowsy' || (next === 'asleep' && current !== 'drowsy')) s.drowsyTimes++;
      if (next === 'phone') s.phoneTimes++;
      if (next === 'looking') s.lookingTimes++;
      if (next === 'other') s.others++;
      current = next; since = now;
      setState(next);
      // the screen blinks red (sound may not be heard): hard while dozing, softer on the phone or looking away
      flash.className = `watch-flash${next === 'drowsy' || next === 'asleep' ? ' is-alarm' : next === 'phone' || next === 'looking' ? ' is-nudge' : ''}`;
      // and a sound as well
      if (optRef.current.sound !== false) {
        if ((next === 'drowsy' || next === 'asleep') && now - alarmAt > 8000) { alarmAt = now; chime('alarm'); }
        else if ((next === 'phone' || next === 'looking') && now - nudgeAt > 15000) { nudgeAt = now; chime('nudge'); }
      }
    };

    const tick = (now: number) => {
      const dt = Math.min(2, (now - lastTick) / 1000); lastTick = now;
      if (current === 'calibrating' || current === 'loading') return;
      const o = optRef.current;
      const paused = o.isPaused?.() ?? false;
      // time only counts while the sitting runs (or while it is paused by the watcher itself)
      if (!paused || pausedByMe) {
        s.seconds += dt;
        if (current === 'focus' || current === 'down') { s.focused += dt; focusRun += dt; s.longestFocus = Math.max(s.longestFocus, focusRun); } else focusRun = 0;
        if (current === 'away') s.away += dt;
        if (current === 'drowsy' || current === 'asleep') s.drowsy += dt;
        if (current === 'phone') s.phone += dt;
        if (current === 'looking') s.looking += dt;
      }
      const inState = (now - since) / 1000;
      if ((current === 'drowsy' || current === 'asleep') && o.sound !== false && now - alarmAt > 8000) { alarmAt = now; chime('alarm'); }
      // pause when it has gone on too long; resume when back at it
      if (o.autoPause !== false && o.onPause && !paused) {
        if ((current === 'away' && inState >= T.pauseAway) || (current === 'asleep' && inState >= T.pauseAsleep - T.asleep) || (current === 'phone' && inState >= T.pausePhone)) {
          pausedByMe = true; s.autoPauses++; o.onPause(true);
        }
      }
      if (pausedByMe && (current === 'focus' || current === 'down')) {
        if (!backSince) backSince = now;
        if (now - backSince >= T.back * 1000) { pausedByMe = false; backSince = 0; if (paused) o.onPause?.(false); }
      } else backSince = 0;
      if (pausedByMe && !paused && current !== 'away' && current !== 'asleep' && current !== 'phone') pausedByMe = false;
      const mins = s.seconds / 60;
      s.blinksPerMin = mins > 0.5 ? Math.round(blinks / mins) : 0;
      s.score = s.seconds >= 60 ? Math.round((s.focused / s.seconds) * 100) : null;
    };

    const frame = () => {
      if (stopped) return;
      raf = requestAnimationFrame(frame);
      const now = performance.now();
      if (!face || video.readyState < 2 || now - lastFaceRun < 120) return; // about 8 a second
      lastFaceRun = now;
      let res;
      try { res = face.detectForVideo(video, now); } catch { return; }
      const faces = res.faceLandmarks?.length ?? 0;
      // objects about once a second (more often while the face is missing)
      if (obj && now - lastObj > (faces ? 1000 : 500)) {
        lastObj = now;
        try {
          const d = obj.detectForVideo(video, now);
          for (const det of d.detections ?? []) {
            const c = det.categories?.[0];
            if (!c) continue;
            if (c.categoryName === 'person' && c.score > 0.4) lastPerson = now;
            if (c.categoryName === 'cell phone' && c.score > 0.42) { phoneHits.push(now); lastPhone = now; }
          }
          phoneHits = phoneHits.filter((t) => now - t < 4000);
        } catch { /* skip */ }
      }
      let eyes = 0, jaw = 0, p: ReturnType<typeof pose> = null;
      if (faces) {
        lastFace = now; lastPerson = now;
        const bs = res.faceBlendshapes?.[0]?.categories ?? [];
        const get = (n: string) => bs.find((c) => c.categoryName === n)?.score ?? 0;
        eyes = (get('eyeBlinkLeft') + get('eyeBlinkRight')) / 2;
        jaw = get('jawOpen');
        p = pose(res.facialTransformationMatrixes?.[0]?.data as number[] | undefined);
      }
      // first few seconds: the usual way you sit is learnt
      if (current === 'calibrating') {
        if (p) calib.push({ yaw: p.yaw, pitch: p.pitch });
        if (calib.length >= 20 || (now - since > 8000)) {
          if (calib.length >= 5) base = { yaw: med(calib.map((c) => c.yaw)), pitch: med(calib.map((c) => c.pitch)) };
          // counting starts from here, with a fresh grace period
          lastFace = lastPerson = now;
          current = 'focus'; since = now; lastTick = now; setState('focus');
        }
        return;
      }
      // no face while setting up: the usual posture is learnt from the first good look
      if (!base && p) { calib.push({ yaw: p.yaw, pitch: p.pitch }); if (calib.length >= 20) base = { yaw: med(calib.map((c) => c.yaw)), pitch: med(calib.map((c) => c.pitch)) }; }
      // blinks and yawns
      const shut = eyes > 0.55;
      if (shut && !blinkShut) blinks++;
      blinkShut = shut;
      if (jaw > 0.55) { if (!jawSince) jawSince = now; } else { if (jawSince && now - jawSince > 1200) s.yawns++; jawSince = 0; }
      eyesShutSince = faces && shut ? eyesShutSince || now : 0;
      // looking well off to the side (or up), compared with how you usually sit; looking down at the desk is fine
      const off = p && base ? Math.abs(p.yaw - base.yaw) > 28 || p.pitch - base.pitch > 22 : false;
      lookingSince = off ? lookingSince || now : 0;

      let next: WatchState;
      const phoneSeen = phoneHits.length >= 2 && now - lastPhone < 2500;
      // a second face is someone checking in, not a distraction: the first face is still read as usual
      if (phoneSeen) next = current === 'phone' || now - (phoneHits[0] ?? now) >= T.phone * 1000 ? 'phone' : current;
      else if (eyesShutSince && now - eyesShutSince >= T.asleep * 1000) next = 'asleep';
      else if (eyesShutSince && now - eyesShutSince >= T.drowsy * 1000) next = 'drowsy';
      else if (!faces && now - lastPerson >= T.away * 1000) next = 'away';
      else if (!faces) next = now - lastFace < 2000 ? current : current === 'away' ? 'away' : 'down';
      else if (lookingSince && now - lookingSince >= T.looking * 1000) next = 'looking';
      else next = 'focus';
      enter(next, now);
      tick(now);
      if (Math.round(now / 1000) !== Math.round((now - 120) / 1000)) setStats({ ...s });
    };

    (async () => {
      setState('loading');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15, max: 24 } }, audio: false });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.srcObject = stream;
        await video.play().catch(() => undefined);
        const m = await loadModels();
        if (stopped) return;
        face = m.face; obj = m.obj;
        current = 'calibrating'; since = performance.now(); lastTick = since; setState('calibrating');
        raf = requestAnimationFrame(frame);
      } catch {
        setState('error');
      }
    })();
    // the browser stops the camera in the background; start again on return
    const onVis = () => { if (document.visibilityState === 'visible' && stream && video.paused) void video.play().catch(() => undefined); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVis);
      // close the state that was running into the log
      const sec = Math.round((performance.now() - since) / 1000);
      if (['away', 'drowsy', 'asleep', 'phone', 'looking', 'other'].includes(current) && sec >= 1) s.events.push({ at: Date.now() - sec * 1000, kind: current as WatchEvent['kind'], sec });
      stream?.getTracks().forEach((t) => t.stop());
      video.remove();
      flash.remove();
      setStats({ ...s });
    };
  }, [enabled]);

  /** Everything gathered so far, rounded, for saving with the sitting. */
  const report = useCallback((): WatchReport | null => {
    const r = reportRef.current;
    if (r.seconds < 30) return null;
    const round = (n: number) => Math.round(n);
    return { ...r, seconds: round(r.seconds), focused: round(r.focused), away: round(r.away), drowsy: round(r.drowsy), phone: round(r.phone), looking: round(r.looking), longestFocus: round(r.longestFocus), events: r.events.slice(-200) };
  }, []);
  return { state, stats, report };
}

export const watchLabel: Record<WatchState, string> = {
  off: '', loading: '카메라 준비 중', calibrating: '자세 맞추는 중', focus: '집중', down: '집중', away: '자리 비움', drowsy: '조는 중', asleep: '자는 중',
  phone: '폰 보는 중', looking: '딴 곳 보는 중', other: '집중', error: '카메라를 켤 수 없어요',
};

/** "집중 87% · 자리 비움 3분 · 폰 2번" */
export function watchSummary(s: WatchStats) {
  const m = (sec: number) => (sec >= 60 ? `${Math.round(sec / 60)}분` : `${Math.round(sec)}초`);
  const parts: string[] = [];
  if (s.score != null) parts.push(`집중 ${s.score}%`);
  if (s.away >= 10) parts.push(`자리 비움 ${m(s.away)}`);
  if (s.phoneTimes) parts.push(`폰 ${s.phoneTimes}번 ${m(s.phone)}`);
  if (s.drowsyTimes) parts.push(`졸음 ${s.drowsyTimes}번`);
  if (s.lookingTimes) parts.push(`딴 곳 ${s.lookingTimes}번`);
  if (s.yawns) parts.push(`하품 ${s.yawns}번`);
  if (s.autoPauses) parts.push(`자동 정지 ${s.autoPauses}번`);
  if (s.longestFocus >= 300) parts.push(`최장 집중 ${m(s.longestFocus)}`);
  return parts.join(' · ');
}
