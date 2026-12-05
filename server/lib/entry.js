// @ts-check
/**
 * 독서실 들고 나기: inside a 교시 nobody goes in or out, only in the breaks (:50 to the hour); 입실 예외 시간
 * (10:00–10:20, 16:00–16:20 by default, set in 설정) lets one come in quietly though a 교시 has begun. Going out has
 * no exception. Minutes since midnight throughout.
 */
export const ENTRY_EXCEPTIONS = [['10:00', '10:20'], ['16:00', '16:20']];
const m = (/** @type {string} */ t) => Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5));

export function entryRules(/** @type {any} */ settings) {
  const times = /** @type {[number, number][]} */ ((settings?.managed?.on ? settings.managed.times ?? [] : []).map((/** @type {[string, string]} */ [a, b]) => [m(a), m(b)]));
  const ex = /** @type {[number, number][]} */ ((settings?.entryExceptions ?? ENTRY_EXCEPTIONS).map((/** @type {[string, string]} */ [a, b]) => [m(a), m(b)]));
  const inPeriod = (/** @type {number} */ t) => times.some(([a, b]) => t > a && t < b);
  const inException = (/** @type {number} */ t) => ex.some(([a, b]) => t >= a && t <= b);
  const canEnter = (/** @type {number} */ t) => !inPeriod(t) || inException(t);
  const canExit = (/** @type {number} */ t) => !inPeriod(t);
  /** the first minute from `from` one can come in */
  const firstEnter = (/** @type {number} */ from) => { for (let t = from; t < 26 * 60; t += 1) if (canEnter(t)) return t; return from; };
  /** the latest minute at or before `by` (not before `floor`) one can go out */
  const lastExit = (/** @type {number} */ by, floor = by - 180) => { for (let t = by; t >= floor; t -= 1) if (canExit(t)) return t; return by; };
  /** the 교시 that holds `t`, if any */
  const periodAt = (/** @type {number} */ t) => times.find(([a, b]) => t > a && t < b) ?? null;
  return { times, exceptions: ex, inPeriod, inException, canEnter, canExit, firstEnter, lastExit, periodAt };
}
