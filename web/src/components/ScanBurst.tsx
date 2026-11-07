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
    const FAST = 2000, SLOW = 6000;
    let wait = FAST;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (!alive || document.hidden) return;
      timer = setTimeout(async () => { await poll(); schedule(); }, wait);
    };
    const quicken = () => { if (wait !== FAST) { wait = FAST; schedule(); } };
    const onVisible = () => { if (!document.hidden) { wait = FAST; void poll().then(schedule); } else if (timer) clearTimeout(timer); };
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
        for (const k of ['material-active', 'material-homework', 'homework-overview', 'tasks', 'dashboard', 'study', 'materials-today']) void qc.invalidateQueries({ queryKey: [k] });
      } else wait = Math.min(SLOW, Math.round(wait * 1.5));
      for (const event of data.events ?? []) {
        // The event listener owns deduplication; the same event is not replayed locally.
        // Bag-packing animations are device-local only. If an older client accidentally
        // persisted one as an account event, treat it as a normal blue submission on
        // the receiving device; orange is reserved for the local bag action.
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
      if (timer) clearTimeout(timer);
      window.removeEventListener('infotype:scan-burst', on);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pointerdown', quicken);
    };
  }, [qc, token]);
  useEffect(() => { if (!shown) return; const t = setTimeout(() => setShown(null), BURST_MS); return () => clearTimeout(t); }, [shown]);
  if (!shown) return null;
  return (
    <div className={`scan-burst is-${shown.kind === 'assign' ? 'homework' : shown.kind}`} key={shown.n} role="status" aria-live="polite">
      <div className="scan-burst-core">
        {/* Face ID style: a big ring spins around, then closes into the result */}
        <span className="sb-spin" aria-hidden="true" />
        <svg className="sb-ring" viewBox="0 0 120 120" aria-hidden="true"><circle className="sb-fill" cx="60" cy="60" r="52" /><circle className="sb-stroke" cx="60" cy="60" r="54" /></svg>
        {shown.kind === 'pack' ? (
          <>
            <svg className="sb-bag" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" /><path d="M8 10h8" /><path d="M8 18h8" /><path d="M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6" /><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" /></svg>
            <span className="sb-badge" aria-hidden="true"><svg viewBox="0 0 52 52"><path d="M14 27l8 8 16-18" /></svg></span>
          </>
        ) : (
          <svg className="sb-check" viewBox="0 0 52 52" aria-hidden="true"><path d="M12 27l10 10 18-21" /></svg>
        )}
        {shown.kind === 'done' && <span className="sb-wave" aria-hidden="true" />}
      </div>
      <p>{shown.title}</p>
      <small>{shown.kind === 'submit' ? '제출 완료' : shown.kind === 'homework' ? '숙제 완료' : shown.kind === 'assign' ? '숙제를 적었어요' : shown.kind === 'done' ? '완료했어요' : shown.kind === 'pack' ? '가방에 넣었어요' : '시작해요'}</small>
    </div>
  );
}
