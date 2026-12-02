-- Correct the first school-period import filter (the original escaped digit class
-- was too strict under standard_conforming_strings and matched no rows).
-- This is still additive and uses the saved per-user period clock only.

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
  (p.value->>'start')::time,
  (p.value->>'end')::time,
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
) AS p(value)
WHERE (p.value->>'period') ~ '^[0-9]+$'
  AND (p.value->>'period')::integer=t.period
  AND (p.value->>'start') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND (p.value->>'end') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND (p.value->>'end') > (p.value->>'start')
ON CONFLICT (id) DO NOTHING;
