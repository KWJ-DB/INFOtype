// @ts-check
import { many, one } from '../db/pool.js';

const clamp = (/** @type {number} */ n, /** @type {number} */ min, /** @type {number} */ max) => Math.max(min, Math.min(max, n));
const round5 = (/** @type {number} */ n) => Math.round(n / 5) * 5;

/**
 * Estimate a task's duration from reliable completed V2 sessions.
 * Explicit user duration always wins. Fewer than three completed samples use the safe default.
 * @param {string} userId
 * @param {{subject?:string,taskKind?:string,explicitMinutes?:number|null,defaultMinutes?:number}} input
 */
export async function estimatePlanningDuration(userId, input) {
  if (Number(input.explicitMinutes) > 0) {
    return { minutes: clamp(Number(input.explicitMinutes), 1, 1440), source: 'user', samples: 0 };
  }
  const stats = await one(
    `SELECT count(*) FILTER (WHERE outcome='completed')::int AS samples,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY actual_minutes) FILTER (WHERE outcome='completed')::float AS median_minutes,
            avg(focus_rating) FILTER (WHERE outcome='completed')::float AS avg_focus,
            avg(interruption_count)::float AS avg_interruptions,
            count(*) FILTER (WHERE outcome='completed')::int AS completed,
            count(*) FILTER (WHERE outcome='interrupted')::int AS interrupted
       FROM study_sessions_v2
      WHERE user_id=$1 AND subject=$2 AND task_kind=$3
        AND outcome IN ('completed','interrupted')
        AND ended_at > now() - interval '90 days'
        AND actual_minutes IS NOT NULL`,
    [userId, input.subject ?? '', input.taskKind ?? 'normal'],
  );
  const row = stats ?? { samples: 0, median_minutes: null, avg_focus: null, avg_interruptions: null, completed: 0, interrupted: 0 };
  const samples = Number(row.samples ?? 0);
  if (samples < 3 || !Number(row.median_minutes)) {
    return { minutes: clamp(Number(input.defaultMinutes) || 30, 5, 240), source: 'default', samples };
  }
  return {
    minutes: clamp(round5(Number(row.median_minutes)), 5, 240),
    source: 'history',
    samples,
    completionRatio: Number(row.completed ?? 0) / Math.max(1, Number(row.completed ?? 0) + Number(row.interrupted ?? 0)),
    averageFocus: row.avg_focus == null ? null : Number(row.avg_focus),
    averageInterruptions: Number(row.avg_interruptions ?? 0),
  };
}

/** Hourly focus scores from recent completed sessions; keyed 0–23 in Asia/Seoul. */
export async function planningFocusByHour(userId) {
  const rows = await many(
    `SELECT extract(hour FROM started_at AT TIME ZONE 'Asia/Seoul')::int AS hour,
            avg(focus_rating)::float AS focus,
            count(*)::int AS samples
       FROM study_sessions_v2
      WHERE user_id=$1 AND outcome='completed' AND focus_rating IS NOT NULL
        AND ended_at > now() - interval '90 days'
      GROUP BY 1 ORDER BY 1`,
    [userId],
  );
  return Object.fromEntries(rows.map(row => [Number(row.hour), {
    score: Number(row.focus), samples: Number(row.samples),
  }]));
}
