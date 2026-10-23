-- Prevent exact duplicate user-created calendar entries and store each user's profile photo.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS avatar_data text;

-- Keep the oldest row for each byte-for-byte equivalent schedule entry.
WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY user_id, date, title, category, start_time, end_time, location
    ORDER BY created_at, id
  ) AS rn
  FROM public.weekly_schedule_entries
)
DELETE FROM public.weekly_schedule_entries e USING ranked r WHERE e.id=r.id AND r.rn>1;

WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY user_id, title, category, weekday, start_time, end_time, location, color,
      COALESCE(valid_from, DATE '0001-01-01'), COALESCE(valid_until, DATE '9999-12-31')
    ORDER BY created_at, id
  ) AS rn
  FROM public.recurring_events
)
DELETE FROM public.recurring_events e USING ranked r WHERE e.id=r.id AND r.rn>1;

CREATE UNIQUE INDEX IF NOT EXISTS weekly_schedule_no_exact_duplicates
  ON public.weekly_schedule_entries(user_id, date, title, category, start_time, end_time, location);
CREATE UNIQUE INDEX IF NOT EXISTS recurring_events_no_exact_duplicates
  ON public.recurring_events(user_id, title, category, weekday, start_time, end_time, location, color,
    (COALESCE(valid_from, DATE '0001-01-01')), (COALESCE(valid_until, DATE '9999-12-31')));

-- Remove only exact duplicate tasks; retain the oldest row and all non-identical work.
WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY user_id, title, description, due_date, start_time, duration_minutes, category,
      completed, priority, project_id, assessment_id, deadline, recurrence, subtasks, all_day
    ORDER BY created_at, id
  ) AS rn
  FROM public.tasks
)
DELETE FROM public.tasks t USING ranked r WHERE t.id=r.id AND r.rn>1;
