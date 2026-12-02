-- Import the existing live planner data into V2 without changing or deleting legacy rows.
-- IDs are reused so later writes can be mirrored safely and repeated deploys remain idempotent.

INSERT INTO public.task_items_v2 (
  id, user_id, title, description, status, priority, planned_date, start_time,
  duration_minutes, deadline, fixed_time, all_day, origin, origin_ref,
  sort_order, completed_at, created_at, updated_at, task_kind
)
SELECT
  t.id,
  t.user_id,
  t.title,
  COALESCE(t.description, ''),
  CASE WHEN COALESCE(t.dropped, false) THEN 'cancelled'
       WHEN COALESCE(t.completed, false) THEN 'completed'
       ELSE 'todo' END,
  CASE WHEN t.priority IN ('low','normal','high') THEN t.priority ELSE 'normal' END,
  t.due_date,
  CASE WHEN t.start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
       THEN left(t.start_time, 5)::time ELSE NULL END,
  LEAST(1440, GREATEST(1, COALESCE(t.duration_minutes, 30))),
  CASE WHEN t.deadline IS NULL THEN NULL
       ELSE (t.deadline::timestamp AT TIME ZONE 'Asia/Seoul') END,
  COALESCE(t.fixed, false),
  COALESCE(t.all_day, false),
  'legacy',
  t.id::text,
  0,
  CASE WHEN COALESCE(t.completed, false)
       THEN COALESCE(t.updated_at, t.created_at, now()) ELSE NULL END,
  COALESCE(t.created_at, now()),
  COALESCE(t.updated_at, t.created_at, now()),
  CASE WHEN t.kind IN ('listening','mae3bi','vocabulary') THEN t.kind
       WHEN t.category IN ('listening','mae3bi','vocabulary') THEN t.category
       ELSE 'normal' END
FROM public.tasks t
ON CONFLICT (id) DO NOTHING;

-- Existing recurring academy/personal events become V2 schedule rules.
INSERT INTO public.schedule_rules_v2 (
  id, user_id, title, category, timezone, recurrence, starts_on, ends_on,
  start_time, end_time, all_day, location, color, source, source_ref, active,
  created_at, updated_at
)
SELECT
  e.id,
  e.user_id,
  e.title,
  CASE
    WHEN e.category IN ('학원','academy') THEN 'academy'
    WHEN e.category IN ('학교','school') THEN 'school'
    WHEN e.category IN ('시험','exam') THEN 'exam'
    WHEN e.category IN ('이동','travel') THEN 'travel'
    WHEN e.category IN ('개인','집','personal') THEN 'personal'
    ELSE 'other'
  END,
  'Asia/Seoul',
  jsonb_build_object('weekdays', jsonb_build_array(e.weekday)),
  e.valid_from,
  e.valid_until,
  CASE WHEN e.start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
       THEN left(e.start_time, 5)::time ELSE NULL END,
  CASE WHEN e.end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
       THEN left(e.end_time, 5)::time ELSE NULL END,
  false,
  COALESCE(e.location, ''),
  COALESCE(e.color, ''),
  'legacy_recurring_event',
  e.id::text,
  true,
  e.created_at,
  e.updated_at
FROM public.recurring_events e
WHERE e.start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
  AND e.end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
  AND left(e.end_time,5) > left(e.start_time,5)
ON CONFLICT (id) DO NOTHING;

-- The existing weekly school timetable is also represented as V2 rules.
INSERT INTO public.schedule_rules_v2 (
  id, user_id, title, category, timezone, recurrence, start_time, end_time,
  all_day, location, color, source, source_ref, active, created_at, updated_at
)
SELECT
  t.id,
  t.user_id,
  t.subject,
  'school',
  'Asia/Seoul',
  jsonb_build_object('weekdays', jsonb_build_array(t.weekday), 'period', t.period),
  CASE WHEN t.start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
       THEN left(t.start_time,5)::time ELSE NULL END,
  CASE WHEN t.end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
       THEN left(t.end_time,5)::time ELSE NULL END,
  false,
  COALESCE(t.room, ''),
  COALESCE(t.color, ''),
  'legacy_timetable',
  t.id::text,
  true,
  now(),
  now()
FROM public.timetable t
WHERE t.start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
  AND t.end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
  AND left(t.end_time,5) > left(t.start_time,5)
ON CONFLICT (id) DO NOTHING;
