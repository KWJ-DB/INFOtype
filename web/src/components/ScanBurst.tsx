import { pauseQuietUntil } from '../pages/materials-common';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { get, put } from '../lib/api';
import { localAnimation, publishAnimation, wasAnimationSeen, type AnimationKind } from '../lib/animations';

/** The full-screen "got it" beat: a ring draws, fills, a check draws with a chime, the name rises. */
export const BURST_MS = 3800;

/** A short bright two-note chime (made here with Web Audio, no sound file). */
let ctx: AudioContext | null = null;
function audio() {
  try { ctx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)(); } catch { return null; }
  return ctx;
}
// iOS only lets sound play after a touch: wake the audio on the first one.
if (typeof window !== 'undefined') {
  const unlock = () => { const a = audio(); if (a && a.state === 'suspended') void a.resume(); const b = a?.createBuffer(1, 1, 22050); if (a && b) { const s = a.createBufferSource(); s.buffer = b; s.connect(a.destination); s.start(0); } };
  window.addEventListener('touchend', unlock, { once: true, passive: true });
  window.addEventListener('pointerdown', unlock, { once: true, passive: true });
}
/** The sound the user picked (Settings), kept with the account and cached on each device. */
const SOUND_KEY = 'infotype.scanSound';
let custom: AudioBuffer | null = null;
let customFor = '';
let current: string | null = (() => { try { return localStorage.getItem(SOUND_KEY); } catch { return null; } })();
export function customSound(): string | null { return current; }
function remember(dataUrl: string | null) {
  current = dataUrl;
  custom = null; customFor = '';
  try { if (dataUrl) localStorage.setItem(SOUND_KEY, dataUrl); else localStorage.removeItem(SOUND_KEY); } catch { /* the memory copy still plays */ }
}
/** Save the sound for every device on this account. */
export async function setCustomSound(dataUrl: string | null) {
  await put('/api/me/sound', { data: dataUrl });
  remember(dataUrl);
}
/** Pick up the account's sound (another device may have changed it). */
export async function syncCustomSound() {
  const r = await get<{ data: string | null }>('/api/me/sound').catch(() => undefined);
  if (r && r.data !== current) remember(r.data);
}
async function loadCustom(a: AudioContext) {
  const url = customSound();
  if (!url) return null;
  if (custom && customFor === url) return custom;
  // Decode the data URL by hand: the site's security policy blocks fetch() on data: addresses.
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  custom = await a.decodeAudioData(bytes.buffer);
  customFor = url;
  return custom;
}
// Decode early so the sound plays on time.
if (typeof window !== 'undefined') setTimeout(() => { const a = audio(); if (a) void loadCustom(a).catch(() => undefined); }, 1500);

export function chime(delay = 0) {
  const a = audio();
  if (!a) return;
  if (a.state === 'suspended') void a.resume().catch(() => undefined);
  if (customSound()) {
    void loadCustom(a).then((buf) => {
      if (!buf) return;
      const src = a.createBufferSource();
      src.buffer = buf;
      src.connect(a.destination);
      src.start(a.currentTime + Math.max(0, delay - 0.05));
    }).catch(() => undefined);
    return;
  }
  // A short, glassy "payment done" bell: two quick strikes, each with bell-like (inharmonic) partials.
  const t0 = a.currentTime + delay;
  const out = a.createGain();
  out.gain.value = 0.34;
  const hp = a.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 500;
  hp.connect(out);
  out.connect(a.destination);
  ([[1567.98, 0, 0.9], [2349.32, 0.11, 1]] as const).forEach(([f, at, level]) => {
    for (const [mult, vol, len] of [[1, 1, 0.9], [2.76, 0.22, 0.35], [5.4, 0.08, 0.18], [0.5, 0.12, 0.5]] as const) {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = 'sine';
      o.frequency.value = f * mult;
      g.gain.setValueAtTime(0, t0 + at);
      g.gain.linearRampToValueAtTime(vol * level, t0 + at + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
      o.connect(g).connect(hp);
      o.start(t0 + at);
      o.stop(t0 + at + len + 0.05);
    }
  });
}
export function scanBurst(
  title: string,
  kind: AnimationKind = 'start',
  send?: (event: { event_key: string; title: string; kind: Exclude<AnimationKind, 'pack'> }) => Promise<unknown>,
) {
  if (kind === 'pack') localAnimation(title, kind);
  else publishAnimation(title, kind, send);
}

export function ScanBurstHost({ token }: { token?: string } = {}) {
  const [shown, setShown] = useState<{ title: string; kind: AnimationKind; n: number } | null>(null);
  const qc = useQueryClient();
  useEffect(() => {
    let n = 0;
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail as { title?: string; kind?: AnimationKind; event_key?: string } | string;
      const o: { title?: string; kind?: AnimationKind; event_key?: string } = typeof d === 'string' ? { title: d } : d;
      if (typeof o.event_key === 'string' && wasAnimationSeen(o.event_key)) return;
      setShown({ title: o.title ?? '', kind: o.kind ?? 'start', n: ++n });
      // a sitting started or ended here or elsewhere: the bar and lists follow at once
      for (const k of ['material-active', 'tasks', 'study']) void qc.invalidateQueries({ queryKey: [k] });
      chime(1.02);
    };
    window.addEventListener('infotype:scan-burst', on);
    void syncCustomSound();
    let cursor = 0;
    let initialized = false;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Cheap on the free request budget: ask only while this screen is visible, and back off
    // (2s → 6s) while nothing happens. Touching the screen, coming back to it, or any event
    // makes it quick again. (It used to ask every 0.65s, on every screen, even in the background.)
    let FAST = 2000, SLOW = 6000;
    let wait = FAST;
    // Live push: the server sends every change the moment it happens (one long request instead of polling).
    let es: EventSource | null = null;
    const refreshAll = () => { for (const k of ['material-active', 'material-homework', 'homework-overview', 'tasks', 'dashboard', 'study', 'materials-today', 'planner']) void qc.invalidateQueries({ queryKey: [k] }); };
    const openLive = () => {
      if (es || typeof EventSource === 'undefined' || document.hidden) return;
      es = new EventSource(token ? `/calendar/feed/${token}.events` : '/api/animations/stream', { withCredentials: !token });
      es.onopen = () => { FAST = 15000; SLOW = 30000; wait = FAST; };
      es.onerror = () => { FAST = 2000; SLOW = 6000; wait = FAST; };
      es.onmessage = (m) => {
        let d: { type?: string; event?: { event_key: string; title: string; kind: AnimationKind; id?: number }; active?: unknown };
        try { d = JSON.parse(m.data); } catch { return; }
        if (d.type === 'active' && Date.now() > pauseQuietUntil) qc.setQueryData(['material-active'], d.active ?? null);
        if (d.type === 'animation' && d.event) {
          if (d.event.id) cursor = Math.max(cursor, d.event.id);
          if ((d.event.kind as string) !== 'pause') window.dispatchEvent(new CustomEvent('infotype:scan-burst', { detail: { title: d.event.title, kind: d.event.kind === 'pack' ? 'submit' : d.event.kind, event_key: d.event.event_key } }));
        }
        refreshAll();
      };
    };
    const closeLive = () => { es?.close(); es = null; FAST = 2000; SLOW = 6000; };
    openLive();
    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (!alive || document.hidden) return;
      timer = setTimeout(async () => { await poll(); schedule(); }, wait);
    };
    const quicken = () => { if (wait !== FAST) { wait = FAST; schedule(); } };
    const onVisible = () => { if (!document.hidden) { openLive(); wait = FAST; void poll().then(schedule); } else { closeLive(); if (timer) clearTimeout(timer); } };
    const poll = async () => {
      const after = initialized ? cursor : undefined;
      const data = token
        ? await fetch(`/calendar/feed/${token}.scan`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'animations', ...(after !== undefined ? { after } : {}) }),
          }).then(async (r) => r.ok ? r.json() : null).catch(() => null) as { events: { id: number; event_key: string; title: string; kind: AnimationKind }[]; cursor: number } | null
        : await get<{ events: { id: number; event_key: string; title: string; kind: AnimationKind }[]; cursor: number }>(after !== undefined ? `/api/animations?after=${after}` : '/api/animations').catch(() => null);
      if (!alive || !data) { wait = Math.min(SLOW, Math.round(wait * 1.5)); return; }
      initialized = true;
      cursor = Math.max(cursor, data.cursor || 0);
      if (data.events?.length) {
        wait = FAST;
        // Something happened on the other device (iPad ↔ phone): a sitting started or ended, homework was
        // written down or finished. Refresh exactly what that changes, right away.
        for (const k of ['material-active', 'material-homework', 'homework-overview', 'tasks', 'dashboard', 'study', 'materials-today', 'planner']) void qc.invalidateQueries({ queryKey: [k] });
      } else wait = Math.min(SLOW, Math.round(wait * 1.5));
      for (const event of data.events ?? []) {
        // The event listener owns deduplication; the same event is not replayed locally.
        // Bag-packing animations are device-local only. If an older client accidentally
        // persisted one as an account event, treat it as a normal blue submission on
        // the receiving device; orange is reserved for the local bag action.
        if ((event.kind as string) === 'pause') continue;
        const kind = event.kind === 'pack' ? 'submit' : event.kind;
        window.dispatchEvent(new CustomEvent('infotype:scan-burst', { detail: { title: event.title, kind, event_key: event.event_key } }));
      }
    };
    void poll().then(schedule);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('pointerdown', quicken, { passive: true });
    return () => {
      alive = false;
      closeLive();
      if (timer) clearTimeout(timer);
      window.removeEventListener('infotype:scan-burst', on);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pointerdown', quicken);
    };
  }, [qc, token]);
  useEffect(() => { if (!shown) return; const t = setTimeout(() => setShown(null), BURST_MS); return () => clearTimeout(t); }, [shown]);
  if (!shown) return null;
  return <DoneSheet key={shown.n} kind={shown.kind} title={shown.title} onClose={() => setShown(null)} />;
}

/** A black card in the middle; each moment has its own colour and its own drawn symbol. */
function DoneSheet({ kind, title, onClose }: { kind: AnimationKind; title: string; onClose: () => void }) {
  const meta = DONE_META[kind];
  return (
    <div className={`done-pop is-${kind}`} role="status" aria-live="polite" onClick={onClose}>
      <div className="done-pop__card">
        <PopGlyph kind={kind} />
        <b className="done-pop__label">{meta.label}</b>
        {title && <p className="done-pop__title">{title}</p>}
      </div>
    </div>
  );
}

/** The drawn symbol of each moment (lines draw themselves in). */
export function PopGlyph({ kind }: { kind: AnimationKind | 'login' }) {
  const ring = <circle className="pg-ring" cx="50" cy="50" r="40" pathLength="1" />;
  const inner = (() => {
    switch (kind) {
      case 'start': return <path className="pg-draw pg-fill" d="M42 34 L66 50 L42 66 Z" pathLength="1" />;
      case 'done': return <path className="pg-draw" d="M31 52 L44 64 L70 37" pathLength="1" />;
      case 'homework': return <>
        <path className="pg-draw" d="M26 34c8-3 16-3 24 2 8-5 16-5 24-2v32c-8-3-16-3-24 2-8-5-16-5-24-2Z" pathLength="1" />
        <path className="pg-draw pg-late" d="M50 36v32" pathLength="1" />
      </>;
      case 'assign': return <>
        <path className="pg-draw" d="M32 66 L34 58 L60 32 L68 40 L42 66 Z" pathLength="1" />
        <path className="pg-draw pg-late" d="M30 74h40" pathLength="1" />
      </>;
      case 'pack': return <>
        <path className="pg-draw" d="M32 42h36l-3 30H35Z" pathLength="1" />
        <path className="pg-draw pg-late" d="M42 42v-4a8 8 0 0 1 16 0v4" pathLength="1" />
      </>;
      case 'submit': return <>
        <path className="pg-draw" d="M30 50 L70 32 L58 70 L48 54 Z" pathLength="1" />
        <path className="pg-draw pg-late" d="M48 54 L70 32" pathLength="1" />
      </>;
      default: return <>
        <circle className="pg-draw" cx="50" cy="42" r="10" pathLength="1" />
        <path className="pg-draw pg-late" d="M32 70c3-9 10-13 18-13s15 4 18 13" pathLength="1" />
      </>;
    }
  })();
  return <svg className="done-pop__glyph" viewBox="0 0 100 100" aria-hidden>{ring}{inner}</svg>;
}

const DONE_META: Record<AnimationKind, { label: string }> = {
  start: { label: '공부 시작' },
  done: { label: '완료' },
  homework: { label: '숙제 완료' },
  assign: { label: '숙제 기록' },
  pack: { label: '가방에 넣었어요' },
  submit: { label: '제출 완료' },
};

/** Each moment has its own symbol and motion, all drawn in the one blue. */
export function DoneGlyph({ kind }: { kind: AnimationKind | 'login' }) {
  if (kind === 'start') return (
    <svg className="dg dg-start" viewBox="0 0 96 96"><defs><linearGradient id="dgFillS" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#5b8cff" /><stop offset="1" stopColor="#2f5fe0" /></linearGradient><radialGradient id="dgShineS" cx=".35" cy=".25" r=".6"><stop offset="0" stopColor="#fff" stopOpacity=".45" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient></defs><circle className="dg-track" cx="48" cy="48" r="40" /><circle className="dg-sweep" cx="48" cy="48" r="40" /><path className="dg-play" d="M41 34 L62 48 L41 62 Z" /></svg>
  );
  if (kind === 'homework') return (
    <svg className="dg dg-homework" viewBox="0 0 96 96"><path className="dg-book" d="M16 26c10-4 22-4 32 3 10-7 22-7 32-3v44c-10-4-22-4-32 3-10-7-22-7-32-3Z" /><path className="dg-spine" d="M48 29v44" /><g className="dg-badge"><circle cx="70" cy="70" r="16" /><path d="M63 70l5 5 9-10" /></g></svg>
  );
  if (kind === 'assign') return (
    <svg className="dg dg-assign" viewBox="0 0 96 96"><rect className="dg-page" x="22" y="14" width="52" height="68" rx="10" /><path className="dg-line l1" d="M32 34h32" /><path className="dg-line l2" d="M32 46h32" /><path className="dg-line l3" d="M32 58h20" /><path className="dg-pencil" d="M60 70l18-18 6 6-18 18h-6z" /></svg>
  );
  if (kind === 'pack') return (
    <svg className="dg dg-pack" viewBox="0 0 96 96"><g className="dg-bag"><path d="M26 40a14 14 0 0 1 14-14h16a14 14 0 0 1 14 14v34a6 6 0 0 1-6 6H32a6 6 0 0 1-6-6Z" /><path d="M38 26v-4a6 6 0 0 1 6-6h8a6 6 0 0 1 6 6v4" /><path d="M36 54h24" /></g><g className="dg-badge"><circle cx="70" cy="70" r="16" /><path d="M63 70l5 5 9-10" /></g></svg>
  );
  if (kind === 'submit') return (
    <svg className="dg dg-submit" viewBox="0 0 96 96"><defs><linearGradient id="dgFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#5b8cff" /><stop offset="1" stopColor="#2f5fe0" /></linearGradient><radialGradient id="dgShine" cx=".35" cy=".25" r=".6"><stop offset="0" stopColor="#fff" stopOpacity=".45" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient></defs><circle className="dg-disc" cx="48" cy="48" r="40" /><circle className="dg-shine" cx="48" cy="48" r="40" /><g className="dg-plane"><path d="M28 50 70 30 58 70 48 54Z" /><path d="M48 54 70 30" /></g><path className="dg-sent" d="M30 50 66 33 56 66 47 54Z M47 54 66 33" /></svg>
  );
  if (kind === 'login') return (
    <svg className="dg dg-login" viewBox="0 0 96 96"><g className="dg-face"><path d="M18 34V26a8 8 0 0 1 8-8h8M62 18h8a8 8 0 0 1 8 8v8M78 62v8a8 8 0 0 1-8 8h-8M34 78h-8a8 8 0 0 1-8-8v-8" /><path d="M36 38v6M60 38v6M48 40v12h-4M38 62c6 5 14 5 20 0" /></g><circle className="dg-ring" cx="48" cy="48" r="40" /><path className="dg-tick" d="M30 49l12 12 24-26" /></svg>
  );
  return (
    <svg className="dg dg-done" viewBox="0 0 96 96"><defs><linearGradient id="dgFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#5b8cff" /><stop offset="1" stopColor="#2f5fe0" /></linearGradient><radialGradient id="dgShine" cx=".35" cy=".25" r=".6"><stop offset="0" stopColor="#fff" stopOpacity=".45" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient></defs><circle className="dg-disc" cx="48" cy="48" r="40" /><circle className="dg-shine" cx="48" cy="48" r="40" /><path className="dg-tick" d="M30 49l12 12 24-26" /></svg>
  );
}
