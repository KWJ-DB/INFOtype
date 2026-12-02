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


/** Per-subject/task-kind duration estimates from the last 90 days. */
export async function planningTaskEstimates(userId, pairs) {
  const unique=[...new Map((pairs??[]).map(x=>[String(x.subject??'')+'|'+String(x.taskKind??'normal'),{subject:String(x.subject??''),task_kind:String(x.taskKind??'normal')}])).values()];
  if(!unique.length)return {};
  const rows=await many(`
    WITH task_keys AS (
      SELECT DISTINCT subject,task_kind
      FROM jsonb_to_recordset($2::jsonb) AS x(subject text,task_kind text)
    )
    SELECT k.subject,k.task_kind,
      count(s.id) FILTER (WHERE s.outcome='completed')::int AS samples,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY s.actual_minutes)
        FILTER (WHERE s.outcome='completed')::float AS median_minutes
    FROM task_keys k
    LEFT JOIN study_sessions_v2 s ON s.user_id=$1 AND s.subject=k.subject AND s.task_kind=k.task_kind
      AND s.outcome IN ('completed','interrupted') AND s.actual_minutes IS NOT NULL
      AND s.ended_at>now()-interval '90 days'
    GROUP BY k.subject,k.task_kind
  `,[userId,JSON.stringify(unique)]);
  return Object.fromEntries(rows.map(row=>[String(row.subject)+'|'+String(row.task_kind),{
    samples:Number(row.samples??0),
    minutes:Number(row.samples??0)>=3&&Number(row.median_minutes)>0?clamp(round5(Number(row.median_minutes)),5,240):null,
  }]));
}

/** Adaptive daily study budget based on recent real study volume; conservative fallback is eight hours. */
export async function planningDailyStudyStats(userId, from, to) {
  const rows=await many(`
    SELECT (started_at AT TIME ZONE 'Asia/Seoul')::date::text AS date,
      sum(actual_minutes)::int AS minutes
    FROM study_sessions_v2
    WHERE user_id=$1 AND outcome IN ('completed','interrupted')
      AND actual_minutes>0 AND ended_at>now()-interval '45 days'
    GROUP BY 1 ORDER BY 1
  `,[userId]);
  const values=rows.map(row=>Number(row.minutes??0)).filter(n=>n>0).sort((a,b)=>a-b);
  const p75=values.length?values[Math.min(values.length-1,Math.ceil(values.length*0.75)-1)]:480;
  const dailyMaxMinutes=clamp(round5(p75),180,600);
  const studyMinutesByDate=Object.fromEntries(rows.filter(row=>row.date>=from&&row.date<=to).map(row=>[row.date,Number(row.minutes??0)]));
  return {dailyMaxMinutes,studyMinutesByDate,sampleDays:values.length};
}


/** Subject-specific hourly focus scores from recent completed sessions. */
export async function planningFocusBySubjectHour(userId) {
  const rows=await many(`
    SELECT subject,extract(hour FROM started_at AT TIME ZONE 'Asia/Seoul')::int AS hour,
      avg(focus_rating)::float AS focus,count(*)::int AS samples
    FROM study_sessions_v2
    WHERE user_id=$1 AND outcome='completed' AND focus_rating IS NOT NULL
      AND ended_at>now()-interval '90 days'
    GROUP BY subject,2 ORDER BY subject,2
  `,[userId]);
  const result={};
  for(const row of rows){
    const subject=String(row.subject??'');
    (result[subject]??={})[Number(row.hour)]=Number(row.focus);
  }
  return result;
}
