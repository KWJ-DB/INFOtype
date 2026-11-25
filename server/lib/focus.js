import { z } from './validate.js';

const sec = z.number().min(0).max(86400);
const times = z.number().int().min(0).max(10000);
/** What the camera saw during a sitting: numbers and a short log only (no pictures). */
export const zFocus = z.object({
  seconds: sec, focused: sec, score: z.number().min(0).max(100).nullable(),
  away: sec, drowsy: sec, phone: sec, looking: sec, stranger: sec.optional(),
  yawns: times, phoneTimes: times, awayTimes: times, drowsyTimes: times, lookingTimes: times, others: times,
  strangerTimes: times.optional(), autoPauses: times, blinksPerMin: z.number().min(0).max(200), longestFocus: sec,
  events: z.array(z.object({ at: z.number(), kind: z.string().max(12), sec })).max(200),
});
