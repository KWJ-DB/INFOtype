-- Planning System V2: additive-only domain foundation.
-- Intentionally does not rewrite or delete legacy tasks, timetable, materials, or study history.
-- New tables are populated only by a later, audited backfill/cutover step.

CREATE TABLE IF NOT EXISTS public.schedule_rules_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  category text NOT NULL DEFAULT 'personal',
  timezone text NOT NULL DEFAULT 'Asia/Seoul',
  recurrence jsonb NOT NULL DEFAULT '{}'::jsonb,
  starts_on date,
  ends_on date,
  start_time time,
  end_time time,
  all_day boolean NOT NULL DEFAULT false,
  location text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
  CHECK (all_day OR ((start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time) IS TRUE))
);
CREATE INDEX IF NOT EXISTS schedule_rules_v2_user_active_idx
  ON public.schedule_rules_v2(user_id, active, starts_on, ends_on);

CREATE TABLE IF NOT EXISTS public.schedule_occurrences_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  rule_id uuid REFERENCES public.schedule_rules_v2(id) ON DELETE SET NULL,
  occurrence_key text NOT NULL,
  title text NOT NULL,
  category text NOT NULL DEFAULT 'personal',
  local_date date NOT NULL,
  start_time time,
  end_time time,
  all_day boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled','changed','cancelled','completed')),
  location text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, occurrence_key),
  CHECK (all_day OR ((start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time) IS TRUE))
);
CREATE INDEX IF NOT EXISTS schedule_occurrences_v2_user_date_idx
  ON public.schedule_occurrences_v2(user_id, local_date, start_time);

CREATE TABLE IF NOT EXISTS public.schedule_exceptions_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES public.schedule_rules_v2(id) ON DELETE CASCADE,
  local_date date NOT NULL,
  exception_type text NOT NULL CHECK (exception_type IN ('cancelled','override')),
  override_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, rule_id, local_date)
);

CREATE TABLE IF NOT EXISTS public.homework_assignments_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  subject text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','assigned','in_progress','completed','cancelled','no_homework')),
  material_id uuid REFERENCES public.materials(id) ON DELETE SET NULL,
  academy_occurrence_id uuid REFERENCES public.schedule_occurrences_v2(id) ON DELETE SET NULL,
  assigned_on date,
  due_on date,
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  notes text NOT NULL DEFAULT '',
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (due_on IS NULL OR assigned_on IS NULL OR due_on >= assigned_on)
);
CREATE INDEX IF NOT EXISTS homework_assignments_v2_user_due_idx
  ON public.homework_assignments_v2(user_id, due_on, status);

CREATE TABLE IF NOT EXISTS public.homework_items_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  assignment_id uuid NOT NULL REFERENCES public.homework_assignments_v2(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '',
  item_order integer NOT NULL DEFAULT 0,
  range_kind text NOT NULL DEFAULT 'none'
    CHECK (range_kind IN ('none','pages','questions','rounds','custom')),
  range_from text,
  range_to text,
  target jsonb NOT NULL DEFAULT '{}'::jsonb,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(assignment_id, item_order)
);
CREATE INDEX IF NOT EXISTS homework_items_v2_user_assignment_idx
  ON public.homework_items_v2(user_id, assignment_id, item_order);

CREATE TABLE IF NOT EXISTS public.task_items_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo'
    CHECK (status IN ('todo','in_progress','completed','postponed','cancelled','skipped')),
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high')),
  planned_date date,
  start_time time,
  duration_minutes integer NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 1 AND 1440),
  deadline timestamptz,
  fixed_time boolean NOT NULL DEFAULT false,
  all_day boolean NOT NULL DEFAULT false,
  origin text NOT NULL DEFAULT 'manual',
  origin_ref text,
  sort_order integer NOT NULL DEFAULT 0,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_items_v2_user_plan_idx
  ON public.task_items_v2(user_id, planned_date, start_time, sort_order);
CREATE INDEX IF NOT EXISTS task_items_v2_user_status_idx
  ON public.task_items_v2(user_id, status, deadline);

CREATE TABLE IF NOT EXISTS public.task_dependencies_v2 (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES public.task_items_v2(id) ON DELETE CASCADE,
  depends_on_task_id uuid NOT NULL REFERENCES public.task_items_v2(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id, task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id)
);

CREATE TABLE IF NOT EXISTS public.planning_entity_links_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  from_type text NOT NULL,
  from_id uuid NOT NULL,
  to_type text NOT NULL,
  to_id uuid NOT NULL,
  relation text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, from_type, from_id, to_type, to_id, relation),
  CHECK (from_type <> to_type OR from_id <> to_id)
);
CREATE INDEX IF NOT EXISTS planning_entity_links_v2_from_idx
  ON public.planning_entity_links_v2(user_id, from_type, from_id);
CREATE INDEX IF NOT EXISTS planning_entity_links_v2_to_idx
  ON public.planning_entity_links_v2(user_id, to_type, to_id);

CREATE TABLE IF NOT EXISTS public.planning_events_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS planning_events_v2_idempotency_idx
  ON public.planning_events_v2(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS planning_events_v2_entity_idx
  ON public.planning_events_v2(user_id, entity_type, entity_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.planning_generation_runs_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  generator text NOT NULL,
  generation_key text NOT NULL,
  range_start date,
  range_end date,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, generator, generation_key)
);

-- Request-level idempotency for retried client writes (especially scanner submissions).
CREATE TABLE IF NOT EXISTS public.planning_idempotency_v2 (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  request_key text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id, request_key)
);
CREATE INDEX IF NOT EXISTS planning_idempotency_v2_entity_idx
  ON public.planning_idempotency_v2(user_id, entity_type, entity_id);


-- Weekday-optional recurrence definitions. Empty weekdays means the recurrence is driven
-- by the recurrence JSON (interval, next academy occurrence, completion/scan event, or manual run).
CREATE TABLE IF NOT EXISTS public.homework_rules_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  weekdays integer[] NOT NULL DEFAULT '{}',
  timezone text NOT NULL DEFAULT 'Asia/Seoul',
  academy_schedule_rule_id uuid REFERENCES public.schedule_rules_v2(id) ON DELETE SET NULL,
  starts_on date,
  ends_on date,
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
  CHECK (weekdays <@ ARRAY[0,1,2,3,4,5,6]::integer[])
);
CREATE INDEX IF NOT EXISTS homework_rules_v2_user_active_idx
  ON public.homework_rules_v2(user_id, active, starts_on, ends_on);

CREATE TABLE IF NOT EXISTS public.homework_rule_items_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES public.homework_rules_v2(id) ON DELETE CASCADE,
  material_id uuid REFERENCES public.materials(id) ON DELETE SET NULL,
  title text NOT NULL DEFAULT '',
  item_order integer NOT NULL DEFAULT 0,
  duration_minutes integer NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 1 AND 1440),
  start_times jsonb NOT NULL DEFAULT '{}'::jsonb,
  day_minutes jsonb NOT NULL DEFAULT '{}'::jsonb,
  range_kind text NOT NULL DEFAULT 'none'
    CHECK (range_kind IN ('none','pages','questions','rounds','custom')),
  range_from text,
  range_to text,
  target jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(rule_id, item_order)
);
CREATE INDEX IF NOT EXISTS homework_rule_items_v2_user_rule_idx
  ON public.homework_rule_items_v2(user_id, rule_id, item_order);

CREATE TABLE IF NOT EXISTS public.task_recurrence_rules_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  weekdays integer[] NOT NULL DEFAULT '{}',
  recurrence jsonb NOT NULL DEFAULT '{}'::jsonb,
  starts_on date,
  ends_on date,
  start_time time,
  duration_minutes integer NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 1 AND 1440),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
  CHECK (weekdays <@ ARRAY[0,1,2,3,4,5,6]::integer[])
);
CREATE INDEX IF NOT EXISTS task_recurrence_rules_v2_user_active_idx
  ON public.task_recurrence_rules_v2(user_id, active, starts_on, ends_on);
