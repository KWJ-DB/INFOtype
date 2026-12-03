// @ts-check
/**
 * 자리 changes, told at once: the parent page and the student app wait on `wait` (a long poll) and are answered the
 * moment the kiosk records something for that student (or after `ms`, when nothing happened).
 */
/** @type {Map<string, { ver: number, waiters: Set<() => void> }>} */
const bus = new Map();
const of = (/** @type {string} */ userId) => { let b = bus.get(userId); if (!b) { b = { ver: Date.now(), waiters: new Set() }; bus.set(userId, b); } return b; };

export const seatVer = (/** @type {string} */ userId) => of(userId).ver;

export function seatChanged(/** @type {string} */ userId) {
  const b = of(userId);
  b.ver += 1;
  for (const w of b.waiters) w();
  b.waiters.clear();
}

/** Resolves when the version moves past `since`, or after `ms`. */
export function seatWait(/** @type {string} */ userId, /** @type {number} */ since, ms = 15_000) {
  const b = of(userId);
  if (!since || b.ver !== since) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); b.waiters.delete(done); resolve(undefined); };
    const t = setTimeout(done, ms);
    b.waiters.add(done);
  });
}
