// @ts-check
/**
 * 주간 리포트, the way 그린램프 sends it every Monday: 출석 일수, 공부 시간, and in place of 벌점 the 관리 교시 missed
 * (and how many of them without a reason). From the parent view's days.
 */
export function weekSummary(/** @type {any[]} */ days) {
  let attend = 0, minutes = 0, missed = 0, noReason = 0, cafe = 0;
  for (const d of days) {
    const been = (d.visits?.length ?? 0) > 0 || Number(d.studied || 0) > 0;
    if (been) attend += 1;
    minutes += Number(d.studied || 0);
    cafe += Number(d.cafe || 0);
    for (const p of d.managed ?? []) {
      if (p.status !== 'missed') continue;
      missed += 1;
      if (!p.reason) noReason += 1;
    }
  }
  return { attend, minutes, missed, noReason, cafe, days: days.length };
}

export const hoursWord = (/** @type {number} */ m) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);
