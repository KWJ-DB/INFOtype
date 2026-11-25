/**
 * Watching a sitting through the front camera, on the device only (no picture leaves it, none is shown):
 * whether you are there, asleep, on your phone or looking away, how often you yawn, and an overall focus score.
 * Head bowed over a book often hides the face, so a person still seen in the frame counts as there.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FaceLandmarker, ObjectDetector } from '@mediapipe/tasks-vision';

export type WatchState = 'off' | 'loading' | 'calibrating' | 'focus' | 'down' | 'away' | 'drowsy' | 'asleep' | 'phone' | 'looking' | 'other' | 'stranger' | 'error' | 'denied' | 'nocam' | 'stuck';
export type WatchStats = {
  seconds: number; focused: number; away: number; drowsy: number; phone: number; looking: number;
  yawns: number; phoneTimes: number; awayTimes: number; drowsyTimes: number; lookingTimes: number; others: number; autoPauses: number;
  blinksPerMin: number; score: number | null; longestFocus: number; strangerTimes?: number; stranger?: number;
};
export type WatchEvent = { at: number; kind: Exclude<WatchState, 'off' | 'loading' | 'calibrating' | 'focus' | 'down' | 'error'>; sec: number };
export type WatchReport = WatchStats & { events: WatchEvent[] };
/** What the camera sees right now. */
export type WatchLive = { gx?: number; gy?: number; face: boolean; person: boolean; eyes: number | null; dir: string; phone: boolean; inState: number; autoPaused: boolean; fps: number; faces: number };

const med = (a: number[]) => { const x = [...a].sort((m, n) => m - n); return x.length ? x[Math.floor(x.length / 2)] : 0; };
const blank = (): WatchStats => ({ seconds: 0, focused: 0, away: 0, drowsy: 0, phone: 0, looking: 0, yawns: 0, phoneTimes: 0, awayTimes: 0, drowsyTimes: 0, lookingTimes: 0, others: 0, autoPauses: 0, blinksPerMin: 0, score: null, longestFocus: 0 });

/** How long each thing must last before it counts (seconds). */
const T = { away: 2, drowsy: 1.2, asleep: 8, phone: 0.5, looking: 0.8, bowed: 0, pauseAway: 60, pauseAsleep: 20, pausePhone: 40, back: 1 };

type Conn = { start: number; end: number }[];
let models: Promise<{ face: FaceLandmarker; obj: ObjectDetector | null; lines: Conn[]; irises: Conn[]; delegate: string }> | null = null;
export function loadModels() {
  if (!models) {
    models = (async () => {
      const v = await import('@mediapipe/tasks-vision');
      const files = await v.FilesetResolver.forVisionTasks('/vision');
      const make = async (delegate: 'GPU' | 'CPU') => v.FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/vision/face_landmarker.task', delegate },
        runningMode: 'VIDEO', numFaces: 2, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
        minFaceDetectionConfidence: 0.4, minFacePresenceConfidence: 0.4, minTrackingConfidence: 0.4,
      });
      let delegate = 'GPU';
      const face = await make('GPU').catch(() => { delegate = 'CPU'; return make('CPU'); });
      const obj = await v.ObjectDetector.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/vision/efficientdet_lite2.tflite', delegate: 'GPU' },
        runningMode: 'IMAGE', scoreThreshold: 0.2, maxResults: 8, categoryAllowlist: ['person', 'cell phone', 'remote'],
      }).catch(() => v.ObjectDetector.createFromOptions(files, {
        baseOptions: { modelAssetPath: '/vision/efficientdet_lite2.tflite', delegate: 'CPU' },
        runningMode: 'IMAGE', scoreThreshold: 0.2, maxResults: 8, categoryAllowlist: ['person', 'cell phone', 'remote'],
      })).catch(() => null);
      const F = v.FaceLandmarker;
      const lines = [F.FACE_LANDMARKS_FACE_OVAL, F.FACE_LANDMARKS_LEFT_EYE, F.FACE_LANDMARKS_RIGHT_EYE, F.FACE_LANDMARKS_LEFT_EYEBROW, F.FACE_LANDMARKS_RIGHT_EYEBROW, F.FACE_LANDMARKS_LIPS];
      return { face, obj, lines, irises: [F.FACE_LANDMARKS_LEFT_IRIS, F.FACE_LANDMARKS_RIGHT_IRIS], delegate };
    })();
    models.catch(() => { models = null; });
  }
  return models;
}

/** The front camera, opened once and kept: the pad page opens it on arrival so a sitting starts with no asking and no wait. */
let camera: Promise<MediaStream> | null = null;
export function openCamera() {
  const live = (st: MediaStream) => st.getVideoTracks().some((t) => t.readyState === 'live');
  if (camera) {
    camera = camera.then((st) => (live(st) ? st : fresh())).catch(() => fresh());
    return camera;
  }
  camera = fresh();
  return camera;
  function fresh() {
    const p = navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } }, audio: false });
    p.catch(() => { camera = null; });
    return p;
  }
}
/** Let the camera go when nothing is watching (no light left on). */
let watchers = 0;
let releaseTimer = 0;
export function releaseCameraIfIdle(now = false) {
  window.clearTimeout(releaseTimer);
  // kept warm for half a minute, so the next check opens at once
  const go = () => {
    if (watchers > 0 || !camera) return;
    const c = camera; camera = null;
    void c.then((st) => st.getTracks().forEach((t) => t.stop())).catch(() => undefined);
  };
  if (now) go(); else releaseTimer = window.setTimeout(go, 30000);
}
/** Ask for the camera and get the analysis ready ahead of time. */
let primed = false;
export function primeWatch() {
  if (primed || !navigator.mediaDevices?.getUserMedia) return;
  primed = true;
  // asked once now; the camera is let go again right away (no light left on) and opens without asking when a sitting starts
  void openCamera().then((st) => { st.getTracks().forEach((t) => t.stop()); camera = null; }).catch(() => { primed = false; });
  void loadModels().catch(() => undefined);
  // the face matching model too, so the save check does not wait for it
  void import('./faceId').then((f) => f.preloadFaceId()).catch(() => undefined);
}
/** A pad or a computer (a phone lies face down instead of being watched). */
export const watchesHere = () => typeof window !== 'undefined' && !window.matchMedia?.('(pointer: coarse) and (max-width: 640px)').matches;

/**
 * How I sit while studying, learnt over every sitting on this device (head turn and tilt, how far the eyes look
 * down): the usual posture and how much it normally varies. The limits for "looking away" come from it.
 */
type Profile = { n: number; yaw: number; yawVar: number; pitch: number; pitchVar: number; sessions: number };
const PROFILE_KEY = 'infotype.watchProfile2';
function readProfile(): Profile | null {
  try { const v = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null'); return v && typeof v.n === 'number' ? v : null; } catch { return null; }
}
function saveProfile(p: Profile) { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* private */ } }

/**
 * 자세 학습 (Settings): poses I recorded myself as "studying" and as "not studying", on this device. While watching,
 * the nearest recorded poses decide when they clearly agree; otherwise the usual rules do.
 */
export type PoseSet = { study: number[][]; away: number[][] };
const TRAIN_KEY = 'infotype.watchTrain';
export function readPoses(): PoseSet {
  try { const v = JSON.parse(localStorage.getItem(TRAIN_KEY) || 'null'); if (v && Array.isArray(v.study) && Array.isArray(v.away)) return v; } catch { /* none */ }
  return { study: [], away: [] };
}
export function savePoses(p: PoseSet) { try { localStorage.setItem(TRAIN_KEY, JSON.stringify({ study: p.study.slice(-400), away: p.away.slice(-400) })); } catch { /* private */ } }
/** The numbers a pose is told apart by: head turn and tilt, where the pupils look, how far the eyes look down. */
export function poseFeatures(L: { x: number; y: number }[], cats: { categoryName: string; score: number }[]): number[] | null {
  const nose = L[1], left = L[234], right = L[454], eyeL = L[33], eyeR = L[263], chin = L[152];
  if (!nose || !left || !right || !eyeL || !eyeR || !chin) return null;
  const g = (n: string) => cats.find((c) => c.categoryName === n)?.score ?? 0;
  const eyeY = (eyeL.y + eyeR.y) / 2;
  const yaw = (nose.x - left.x) / ((right.x - left.x) || 1e-6);
  const pitch = (nose.y - eyeY) / ((chin.y - eyeY) || 1e-6);
  const gx = ((g('eyeLookOutLeft') + g('eyeLookInRight')) - (g('eyeLookOutRight') + g('eyeLookInLeft'))) / 2;
  const up = (g('eyeLookUpLeft') + g('eyeLookUpRight')) / 2, down = (g('eyeLookDownLeft') + g('eyeLookDownRight')) / 2;
  // weighted so each part counts about the same
  return [yaw * 4, pitch * 4, gx * 1.5, up * 1.5, down * 1.5];
}
/** Nearest recorded poses: 'study' or 'away' when at least 70% of the nearest agree, else null. */
export function judgePose(f: number[], set: PoseSet, k = 9): 'study' | 'away' | null {
  if (set.study.length < 20 || set.away.length < 20) return null;
  const d = (a: number[], b: number[]) => a.reduce((n, v, i) => n + (v - (b[i] ?? 0)) ** 2, 0);
  const all = [...set.study.map((x) => ({ d: d(f, x), s: 1 })), ...set.away.map((x) => ({ d: d(f, x), s: 0 }))].sort((a, b) => a.d - b.d).slice(0, k);
  const study = all.reduce((n, x) => n + x.s, 0) / all.length;
  return study >= 0.7 ? 'study' : study <= 0.3 ? 'away' : null;
}

/** Live head and eye movement for the Face ID mark, sent every frame without re-drawing the page. */
export const watchPose = new EventTarget();
export type PoseDetail = { dx: number; dy: number; gx: number; gy: number; open: number; seen: boolean };

let audio: AudioContext | null = null;
// Sound plays as media: through AirPods when they are in, and also with the iPhone/iPad on silent.
try { const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession; if (s) s.type = 'playback'; } catch { /* older Safari */ }
// Safari lets the voice speak only after a first tap
if (typeof document !== 'undefined') {
  const unlock = () => { try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch { /* none */ } try { audio ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)(); void audio.resume(); } catch { /* none */ } };
  document.addEventListener('pointerdown', unlock, { once: true, capture: true });
}
/** A spoken word in the ear (AirPods when they are in). */
export function say(text: string) {
  try {
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ko-KR'; u.rate = 1.05; u.volume = 1;
    const v = speechSynthesis.getVoices().find((x) => x.lang.startsWith('ko'));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch { /* no voice */ }
}
const SAY: Partial<Record<WatchState, string>> = { phone: '폰 내려놔', looking: '화면 봐', away: '자리로 와', drowsy: '일어나', asleep: '일어나', stranger: '본인 확인이 안 돼요' };
/** A short tone (a soft one for a nudge, a loud repeated one to wake up). */
export function chime(kind: 'nudge' | 'alarm') {
  try {
    audio ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    void audio.resume();
    const at = audio.currentTime;
    // loud on purpose
    const beeps = kind === 'alarm' ? [0, 0.22, 0.44, 0.66, 0.88, 1.1, 1.32, 1.54] : [0, 0.2, 0.4];
    for (const [i, t] of beeps.entries()) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = kind === 'alarm' ? 'sawtooth' : 'square';
      o.frequency.value = kind === 'alarm' ? (i % 2 ? 1320 : 880) : i === 1 ? 1047 : 784;
      g.gain.setValueAtTime(0.0001, at + t);
      g.gain.exponentialRampToValueAtTime(kind === 'alarm' ? 1 : 0.7, at + t + 0.01);
      g.gain.setValueAtTime(kind === 'alarm' ? 1 : 0.7, at + t + 0.15);
      g.gain.exponentialRampToValueAtTime(0.0001, at + t + 0.19);
      o.connect(g).connect(audio.destination); o.start(at + t); o.stop(at + t + 0.2);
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
  const [live, setLive] = useState<WatchLive | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Start the camera again (from a tap, which also satisfies Safari). */
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const optRef = useRef(opts); optRef.current = opts;
  const reportRef = useRef<WatchReport>({ ...blank(), events: [] });

  useEffect(() => {
    if (!enabled) { setState('off'); return; }
    watchers++;
    let stopped = false;
    let stream: MediaStream | null = null;
    let raf = 0;
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.autoplay = true;
    video.setAttribute('playsinline', ''); video.setAttribute('muted', ''); video.setAttribute('autoplay', '');
    // Not shown, but kept inside the screen: Safari stops a muted video it thinks is off screen.
    Object.assign(video.style, { position: 'fixed', width: '4px', height: '3px', opacity: '0.01', pointerEvents: 'none', right: '0', bottom: '0', zIndex: '-1' });
    document.body.appendChild(video);

    const s = reportRef.current;
    // live trackers
    let lastFace = 0, lastPerson = 0, lastPhone = -1e9, phoneHits: number[] = [];
    // 본인 확인: every so often the face is compared with the registered one
    let stranger = false, idTimer = 0;
    let lastOff = false, slip = false, bowedSince = 0, downShutSince = 0;
    // the eyes as they are while looking at the work in this sitting (an upright pad sees them half-lidded and looking down)
    const eyeCal: { blink: number; down: number; gx: number; up: number }[] = [];
    let eyeBase = { blink: 0.2, down: 0.2, gx: 0, up: 0.1 };
    let eyeBaseSet = false;
    let eyesShutSince = 0, lookingSince = 0, jawSince = 0, blinkShut = false, blinks = 0;
    let base: { yaw: number; pitch: number } | null = null;
    const calib: { yaw: number; pitch: number }[] = [];
    let prof = readProfile();
    const poses = readPoses();
    let lastSave = performance.now();
    // the limits come from how much your head normally moves while studying (strict, within bounds)
    const yawLimit = () => 20; // degrees aside from how you sit
    const pitchLimit = () => 0.08;
    let current: WatchState = 'calibrating';
    let since = performance.now(), focusRun = 0;
    let pausedByMe = false, backSince = 0, alarmAt = 0, nudgeAt = 0;
    const flash = document.createElement('div');
    flash.className = 'watch-flash';
    flash.setAttribute('aria-hidden', 'true');
    document.body.appendChild(flash);
    let lastTick = performance.now(), lastObj = 0, lastFaceRun = 0;
    const runs: number[] = [];
    const crop = document.createElement('canvas');
    const cctx = crop.getContext('2d', { willReadFrequently: false });
    let pass = 0;
    let face: FaceLandmarker | null = null, obj: ObjectDetector | null = null;

    // a new state must hold for a moment before it shows, so one odd frame does not flip it back and forth
    let cand: WatchState | null = null, candSince = 0;
    const settle = (next: WatchState, now: number) => {
      if (next === current) { cand = null; return; }
      const good = (x: WatchState) => x === 'focus' || x === 'down';
      if (good(next) && good(current)) { cand = null; enter(next, now); return; }
      if (cand !== next) { cand = next; candSince = now; }
      const hold = good(next) ? 700 : next === 'drowsy' || next === 'asleep' || next === 'stranger' ? 0 : 400;
      if (now - candSince >= hold) { cand = null; enter(next, now); }
    };
    const enter = (next: WatchState, now: number) => {
      if (next === current) return;
      // close the previous one into the log
      const sec = Math.round((now - since) / 1000);
      if (['away', 'drowsy', 'asleep', 'phone', 'looking', 'other', 'stranger'].includes(current) && sec >= 1) s.events.push({ at: Date.now() - sec * 1000, kind: current as WatchEvent['kind'], sec });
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
        if ((next === 'drowsy' || next === 'asleep') && now - alarmAt > 4000) { alarmAt = now; chime('alarm'); say(SAY[next]!); }
        else if ((next === 'phone' || next === 'looking' || next === 'away' || next === 'stranger') && now - nudgeAt > 15000) { nudgeAt = now; chime('nudge'); window.setTimeout(() => say(SAY[next]!), 650); }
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
        // strict: even a moment under the limits (glancing off, eyes shut, a phone seen) is not focus
        if ((current === 'focus' || current === 'down') && !slip) { s.focused += dt; focusRun += dt; s.longestFocus = Math.max(s.longestFocus, focusRun); } else focusRun = 0;
        if (current === 'away') s.away += dt;
        if (current === 'drowsy' || current === 'asleep') s.drowsy += dt;
        if (current === 'phone') s.phone += dt;
        if (current === 'looking') s.looking += dt;
        if (current === 'stranger') s.stranger = (s.stranger ?? 0) + dt;
      }
      if ((current === 'drowsy' || current === 'asleep') && o.sound !== false && now - alarmAt > 4000) { alarmAt = now; chime('alarm'); say(SAY[current]!); }
      if ((current === 'phone' || current === 'looking' || current === 'away' || current === 'stranger') && o.sound !== false && now - nudgeAt > 6000) { nudgeAt = now; chime('nudge'); const c = current; window.setTimeout(() => say(SAY[c]!), 650); }
      // pause when it has gone on too long; resume when back at it
      if (o.autoPause !== false && o.onPause && !paused) {
        // the clock runs only while focused: anything else pauses it at once
        if (['away', 'drowsy', 'asleep', 'phone', 'looking', 'stranger'].includes(current)) {
          pausedByMe = true; s.autoPauses++; o.onPause(true);
        }
      }
      // back to studying: the pause the camera made is lifted (always sent, even if the screen has not caught up yet)
      if (pausedByMe && (current === 'focus' || current === 'down')) {
        if (!backSince) backSince = now;
        if (now - backSince >= T.back * 1000) { pausedByMe = false; backSince = 0; o.onPause?.(false); }
      } else backSince = 0;

      const mins = s.seconds / 60;
      s.blinksPerMin = mins > 0.5 ? Math.round(blinks / mins) : 0;
      s.score = s.seconds >= 60 ? Math.round((s.focused / s.seconds) * 100) : null;
    };

    const frame = () => {
      if (stopped) return;
      raf = requestAnimationFrame(frame);
      const now = performance.now();
      if (!face || video.readyState < 2 || now - lastFaceRun < 66) return; // about 15 a second
      lastFaceRun = now;
      let res;
      try { res = face.detectForVideo(video, now); } catch { return; }
      const faces = res.faceLandmarks?.length ?? 0;
      // objects about once a second (more often while the face is missing)
      if (obj && now - lastObj > 350) {
        lastObj = now;
        try {
          const W = video.videoWidth || 640, H = video.videoHeight || 480;
          // two looks: the whole picture, and the lower part enlarged (where hands hold a phone)
          const look = pass++ % 3;
          const half = look > 0;
          const sx = look === 1 ? 0 : look === 2 ? W * 0.4 : 0, sy = half ? H * 0.35 : 0, sw = half ? W * 0.6 : W, sh = half ? H * 0.65 : H;
          crop.width = 512; crop.height = Math.round(512 * sh / sw);
          cctx?.drawImage(video, sx, sy, sw, sh, 0, 0, crop.width, crop.height);
          const d = obj.detect(crop);
          let best = 0;
          for (const det of d.detections ?? []) {
            const c = det.categories?.[0];
            const bb = det.boundingBox;
            if (!c || !bb) continue;
            const big = (bb.width * bb.height) / (crop.width * crop.height);
            // someone sitting right in front (not a far-off shape in the room)
            if (c.categoryName === 'person' && c.score > 0.5 && big > (half ? 0.2 : 0.12)) lastPerson = now;
            if ((c.categoryName === 'cell phone' || c.categoryName === 'remote') && c.score > best) best = c.score;
          }
          if (best > 0.35 || (best > 0.22 && now - lastPhone < 1500)) { phoneHits.push(now, ...(best > 0.35 ? [now] : [])); lastPhone = now; }
          phoneHits = phoneHits.filter((t) => now - t < 3000);
        } catch { /* skip */ }
      }
      let eyes = 0, jaw = 0, lookDown = 0, gazeX = 0, gazeUp = 0, p: { yaw: number; pitch: number } | null = null;
      if (faces) {
        lastFace = now; lastPerson = now;
        const bs = res.faceBlendshapes?.[0]?.categories ?? [];
        const get = (n: string) => bs.find((c) => c.categoryName === n)?.score ?? 0;
        eyes = (get('eyeBlinkLeft') + get('eyeBlinkRight')) / 2;
        lookDown = (get('eyeLookDownLeft') + get('eyeLookDownRight')) / 2;
        // the pupils: which way the eyes look (in the sitter's terms; the picture is not mirrored)
        gazeX = ((get('eyeLookOutLeft') + get('eyeLookInRight')) - (get('eyeLookOutRight') + get('eyeLookInLeft'))) / 2;
        gazeUp = (get('eyeLookUpLeft') + get('eyeLookUpRight')) / 2;
        jaw = get('jawOpen');
        // which way the head points, from the face itself: nose against the face's sides, and against eyes and chin
        const L = res.faceLandmarks[0];
        const nose = L[1], left = L[234], right = L[454], eyeL = L[33], eyeR = L[263], chin = L[152];
        if (nose && left && right && eyeL && eyeR && chin) {
          const eyeY = (eyeL.y + eyeR.y) / 2;
          const ratioYaw = (nose.x - left.x) / ((right.x - left.x) || 1e-6);
          p = { yaw: ratioYaw, pitch: (nose.y - eyeY) / ((chin.y - eyeY) || 1e-6) };
          // head turn in degrees from the face's 3D pose (more exact than the outline), its direction taken from the outline
          const m = res.facialTransformationMatrixes?.[0]?.data as number[] | undefined;
          if (m && m.length >= 16) {
            const deg = Math.abs(Math.atan2(-m[2], Math.hypot(m[6], m[10])) * 180 / Math.PI);
            p.yaw = (ratioYaw >= 0.5 ? 1 : -1) * deg;
          } else p.yaw = (ratioYaw - 0.5) * 90;
        }
      }
      // first seconds: calibration (the usual way you sit right now), blended with what earlier sittings taught
      if (current === 'calibrating') {
        if (p) calib.push({ yaw: p.yaw, pitch: p.pitch });
        if (faces) eyeCal.push({ blink: eyes, down: lookDown, gx: gazeX, up: gazeUp });
        if (calib.length >= 30 || (now - since > 4000 && calib.length >= 8) || now - since > 8000) {
          if (calib.length >= 5) {
            const now0 = { yaw: med(calib.map((c) => c.yaw)), pitch: med(calib.map((c) => c.pitch)) };
            const w = prof && prof.n > 300 ? 0.4 : 0;
            base = prof && w ? { yaw: now0.yaw * (1 - w) + prof.yaw * w, pitch: now0.pitch * (1 - w) + prof.pitch * w } : now0;
          } else if (prof) base = { yaw: prof.yaw, pitch: prof.pitch };
          // counting starts from here, with a fresh grace period
          lastFace = lastPerson = now;
          current = 'focus'; since = now; lastTick = now; setState('focus');
        }
        return;
      }
      // no face while setting up: the usual posture is learnt from the first good look
      if (!base && p) { calib.push({ yaw: p.yaw, pitch: p.pitch }); if (calib.length >= 12) base = { yaw: med(calib.map((c) => c.yaw)), pitch: med(calib.map((c) => c.pitch)) }; }
      // blinks and yawns
      // eyelids drop when reading down at the desk: that is not dozing
      // The pad stands up on the desk and the book lies in front of it: looking down at the book
      // drops the eyelids (seen from the pad) and that is reading, not dozing.
      if (!eyeBaseSet && eyeCal.length >= 8) {
        eyeBase = { blink: med(eyeCal.map((e) => e.blink)), down: med(eyeCal.map((e) => e.down)), gx: med(eyeCal.map((e) => e.gx)), up: med(eyeCal.map((e) => e.up)) };
        eyeBaseSet = true;
      } else if (!eyeBaseSet && faces) eyeCal.push({ blink: eyes, down: lookDown, gx: gazeX, up: gazeUp });
      // everything compared with this sitting's own baseline
      const readingDown = lookDown > eyeBase.down + 0.18 || (p && base ? p.pitch - base.pitch > 0.05 : false);
      const shut = eyes > Math.max(0.6, eyeBase.blink + 0.28) && !readingDown;
      // eyes shut with the head down for a long time is dozing over the book after all
      downShutSince = faces && eyes > Math.max(0.7, eyeBase.blink + 0.35) && readingDown ? downShutSince || now : 0;
      if (shut && !blinkShut) blinks++;
      blinkShut = shut;
      if (jaw > 0.55) { if (!jawSince) jawSince = now; } else { if (jawSince && now - jawSince > 1200) s.yawns++; jawSince = 0; }
      eyesShutSince = faces && shut ? eyesShutSince || now : downShutSince && now - downShutSince > 25000 ? eyesShutSince || now : 0;
      // looking well off to the side (or up), compared with how you usually sit; looking down at the desk is fine
      // only a head turned well to the side counts (looking between the pad and the book, up or down, is studying)
      // well to the side, or right up (above the pad); pad and book are both fine
      // aside is strict; down (the book) is free
      // looking down at the book, turning left and right is reading across the pages: fine
      // eyes turned well to the side (head still) or rolled up also count; down at the book never does
      const eyesAway = faces > 0 && !readingDown && (Math.abs(gazeX - eyeBase.gx) > 0.4 || gazeUp - eyeBase.up > 0.4);
      let off = (p && base ? (!readingDown && Math.abs(p.yaw - base.yaw) > yawLimit()) || base.pitch - p.pitch > pitchLimit() : false) || eyesAway;
      // the poses taught in 자세 학습 decide when they clearly agree
      if (faces && (poses.study.length || poses.away.length)) {
        const f = poseFeatures(res.faceLandmarks[0], res.faceBlendshapes?.[0]?.categories ?? []);
        const j = f ? judgePose(f, poses) : null;
        if (j === 'study') off = false; else if (j === 'away') off = true;
      }
      if (eyeBaseSet && faces && !shut) eyeBase = { blink: eyeBase.blink * 0.998 + eyes * 0.002, down: eyeBase.down * 0.998 + lookDown * 0.002, gx: eyeBase.gx * 0.998 + gazeX * 0.002, up: eyeBase.up * 0.998 + gazeUp * 0.002 };
      // the usual posture follows slow changes in how you sit
      if (p && base && !off) base = { yaw: base.yaw * 0.995 + p.yaw * 0.005, pitch: base.pitch * 0.995 + p.pitch * 0.005 };
      // learn: what you look like while really studying (focused, not slipping) goes into the profile
      if (p && base && !off && current === 'focus' && !phoneHits.length) {
        const P = prof ?? { n: 0, yaw: p.yaw, yawVar: 0.004, pitch: p.pitch, pitchVar: 0.004, sessions: 0 };
        const a = Math.max(0.002, 1 / Math.min(P.n + 1, 3000));
        const dy = p.yaw - P.yaw, dp = p.pitch - P.pitch;
        prof = { ...P, n: P.n + 1, yaw: P.yaw + a * dy, pitch: P.pitch + a * dp, yawVar: (1 - a) * P.yawVar + a * dy * dy, pitchVar: (1 - a) * P.pitchVar + a * dp * dp };
        if (now - lastSave > 30000) { lastSave = now; saveProfile(prof); }
      }
      if (faces) { lookingSince = off ? lookingSince || now : 0; lastOff = off; }
      // the face just vanished while turned away: still looking away (not bowed over the book)
      else if (!lastOff) lookingSince = 0;

      bowedSince = faces ? 0 : bowedSince || now;
      slip = phoneHits.length >= 2 || (shut && now - eyesShutSince > 800) || (off && now - lookingSince > 1500);
      let next: WatchState;
      if (stranger && faces) { enter('stranger', now); tick(now); return; }
      const phoneSeen = phoneHits.length >= 2 && now - lastPhone < 1500;
      // a second face is someone checking in, not a distraction: the first face is still read as usual
      if (phoneSeen) next = current === 'phone' || now - (phoneHits[0] ?? now) >= T.phone * 1000 ? 'phone' : current;
      else if (eyesShutSince && now - eyesShutSince >= T.asleep * 1000) next = 'asleep';
      else if (eyesShutSince && now - eyesShutSince >= T.drowsy * 1000) next = 'drowsy';
      else if (!faces && now - lastPerson >= T.away * 1000) next = 'away';
      else if (!faces && lookingSince && now - lookingSince >= T.looking * 1000) next = 'looking';
      // head down with no face for a long stretch is not taken on trust
      else if (!faces) next = now - lastFace < 800 ? current : current === 'away' ? 'away' : 'down';
      else if (lookingSince && now - lookingSince >= T.looking * 1000) next = 'looking';
      else next = 'focus';
      settle(next, now);
      tick(now);
      runs.push(now); while (runs.length && now - runs[0] > 2000) runs.shift();
      {
        const dyaw = p && base ? p.yaw - base.yaw : 0, dpitch = p && base ? p.pitch - base.pitch : 0;
        const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
        watchPose.dispatchEvent(new CustomEvent<PoseDetail>('pose', { detail: {
          dx: clamp(-dyaw * 0.4, 9), dy: clamp(dpitch * 50, 8), gx: clamp(-gazeX * 6, 5), gy: clamp((lookDown - gazeUp) * 5, 4),
          open: faces ? Math.max(0.12, Math.min(1, (1 - eyes) / 0.7)) : 1, seen: faces > 0,
        } }));
      }
      // the page itself (numbers, colours) is updated once a second
      if (Math.floor(now / 1000) !== Math.floor((now - 66) / 1000)) {
        setStats({ ...s });
        // head direction in the sitter's own terms (the camera picture is not mirrored)
        const dy = p && base ? p.yaw - base.yaw : 0, dp = p && base ? p.pitch - base.pitch : 0;
        const dir = !p || !base ? '' : dy > 20 ? '왼쪽' : dy < -20 ? '오른쪽' : dp < -0.1 ? '위' : dp > 0.07 ? '아래' : '정면';
        setLive({ gx: Math.round(gazeX * 100) / 100, gy: Math.round((lookDown - gazeUp) * 100) / 100, face: faces > 0, person: now - lastPerson < 1500, eyes: faces ? Math.round((1 - eyes) * 100) : null, dir, phone: phoneSeen, inState: Math.round((now - since) / 1000), autoPaused: pausedByMe, fps: Math.round(runs.length / 2), faces });
      }
    };

    (async () => {
      setState('loading');
      try {
        if (!navigator.mediaDevices?.getUserMedia) { setState('nocam'); return; }
        try {
          stream = await openCamera();
        } catch (e) {
          const name = (e as { name?: string }).name;
          setState(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'nocam');
          return;
        }
        if (stopped) return;
        video.srcObject = stream;
        await video.play().catch(() => undefined);
        const m = await loadModels();
        if (stopped) return;
        face = m.face; obj = m.obj;
        // no picture coming in after a while: say so (a tap on 다시 켜기 starts it again)
        await new Promise<void>((ok) => { const t0 = performance.now(); const wait = () => { if (stopped || video.readyState >= 2 || performance.now() - t0 > 6000) ok(); else setTimeout(wait, 150); }; wait(); });
        if (stopped) return;
        if (video.readyState < 2) { setState('stuck'); return; }
        // a short calibration first (the posture of this sitting), then counting
        current = 'calibrating'; since = performance.now(); lastTick = since; lastFace = lastPerson = since; setState('calibrating');
        raf = requestAnimationFrame(frame);
        const idCheck = async () => {
          if (stopped) return;
          const enrolled = await import('./api').then(({ get }) => get<{ enrolled: boolean }>('/api/auth/face')).then((r) => r.enrolled, () => false);
          if (!enrolled || stopped) return;
          const { describeFace } = await import('./faceId');
          const looks: number[][] = [];
          for (let i = 0; i < 8 && looks.length < 4 && !stopped; i++) {
            const d = await describeFace(video).catch(() => null);
            if (d) looks.push(d);
            await new Promise((r) => setTimeout(r, 120));
          }
          if (looks.length >= 2) {
            const { api } = await import('./api');
            const r = await api<{ match: boolean; live: boolean }>('/api/auth/face-test', { method: 'POST', body: { samples: looks, renew: true }, stepUp: false }).catch(() => null);
            if (r) {
              if (!r.match && r.live) { if (!stranger) { stranger = true; s.strangerTimes = (s.strangerTimes ?? 0) + 1; } }
              else if (r.match) {
                // it is me (and the save check stays fresh, so the keychain does not need to ask)
                if (stranger) { stranger = false; enter('focus', performance.now()); }
              }
            }
          }
          if (!stopped) idTimer = window.setTimeout(() => void idCheck(), stranger ? 3000 : 8000);
        };
        idTimer = window.setTimeout(() => void idCheck(), 3000);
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
      window.clearTimeout(idTimer);
      if (prof) saveProfile({ ...prof, sessions: prof.sessions + 1 });
      document.removeEventListener('visibilitychange', onVis);
      // close the state that was running into the log
      const sec = Math.round((performance.now() - since) / 1000);
      if (['away', 'drowsy', 'asleep', 'phone', 'looking', 'other', 'stranger'].includes(current) && sec >= 1) s.events.push({ at: Date.now() - sec * 1000, kind: current as WatchEvent['kind'], sec });
      video.srcObject = null;
      video.remove();
      watchers--;
      releaseCameraIfIdle();
      flash.remove();
      setStats({ ...s });
    };
  }, [enabled, attempt]);

  /** Everything gathered so far, rounded, for saving with the sitting. */
  const report = useCallback((): WatchReport | null => {
    const r = reportRef.current;
    if (r.seconds < 30) return null;
    const round = (n: number) => Math.round(n);
    return { ...r, seconds: round(r.seconds), focused: round(r.focused), away: round(r.away), drowsy: round(r.drowsy), phone: round(r.phone), looking: round(r.looking), stranger: round(r.stranger ?? 0), longestFocus: round(r.longestFocus), events: r.events.slice(-200) };
  }, []);
  return { state, stats, live, report, retry };
}

export const watchLabel: Record<WatchState, string> = {
  off: '', loading: '카메라 준비 중', calibrating: '자세 맞추는 중', focus: '집중', down: '집중', away: '자리 비움', drowsy: '조는 중', asleep: '자는 중',
  phone: '폰 보는 중', looking: '딴 곳 보는 중', other: '집중', stranger: '다른 사람', error: '분석을 불러오지 못했어요', denied: '카메라 권한이 꺼져 있어요', nocam: '카메라를 찾지 못했어요', stuck: '카메라 화면이 안 들어와요',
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
