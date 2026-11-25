import { z } from './validate.js';

// a camera report is never worth losing a sitting over: odd numbers are brought into range, not refused
const clampTo = (/** @type {number} */ max, int = false) => z.preprocess((v) => { const n = Number(v); if (!Number.isFinite(n)) return 0; const c = Math.min(max, Math.max(0, n)); return int ? Math.round(c) : c; }, z.number());
const sec = clampTo(86400);
const times = clampTo(100000, true);
/** What the camera saw during a sitting: numbers and a short log only (no pictures). */
export const zFocus = z.object({
  seconds: sec, focused: sec, score: z.preprocess((v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.min(100, Math.max(0, Number(v)))), z.number().nullable()),
  away: sec, drowsy: sec, phone: sec, looking: sec, stranger: sec.optional(),
  yawns: times, phoneTimes: times, awayTimes: times, drowsyTimes: times, lookingTimes: times, others: times,
  strangerTimes: times.optional(), autoPauses: times, blinksPerMin: clampTo(1000), longestFocus: sec,
  events: z.preprocess((v) => (Array.isArray(v) ? v.slice(-200) : []), z.array(z.object({ at: z.number(), kind: z.string().max(20), sec }))),
});
