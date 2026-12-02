-- Import school periods using each student's own saved period clock.
-- The legacy timetable stores weekday/period/subject while period start/end times
-- live in users.settings_json.periods; do not invent clock times when unavailable.

INSERT INTO public.schedule_rules_v2 (
  id,user_id,title,category,timezone,recurrence,starts_on,ends_on,start_time,end_time,
  all_day,location,color,source,source_ref,active,created_at,updated_at
)
SELECT
  t.id,t.user_id,t.subject,'school','Asia/Seoul',
  jsonb_build_object(
    'weekdays',jsonb_build_array(t.weekday),
    'period',t.period,
    'week_pattern',COALESCE(NULLIF(t.week_pattern,''),'every'),
    'cycle_start',COALESCE(u.settings_json->>'timetableCycleStart','2026-03-02')
  ),
  NULL,NULL,
  (p->>'start')::time,
  (p->>'end')::time,
  false,
  COALESCE(t.room,''),
  COALESCE(t.color,''),
  'legacy_timetable',
  t.id::text,
  true,
  now(),now()
FROM public.timetable t
JOIN public.users u ON u.id=t.user_id
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(u.settings_json->'periods')='array' THEN u.settings_json->'periods' ELSE '[]'::jsonb END
) AS p
WHERE (p->>'period') ~ '^\\d+$'
  AND (p->>'period')::integer=t.period
  AND (p->>'start') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND (p->>'end') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND (p->>'end') > (p->>'start')
ON CONFLICT (id) DO NOTHING;
