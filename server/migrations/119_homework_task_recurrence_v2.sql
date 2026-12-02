-- Separate recurring homework templates from dated assignments.
-- Supports academy-linked multiple books/items without conflating them with calendar rules.
CREATE TABLE IF NOT EXISTS public.homework_rules_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  weekdays smallint[] NOT NULL DEFAULT '{}'::smallint[],
  timezone text NOT NULL DEFAULT 'Asia/Seoul',
  academy_schedule_rule_id uuid REFERENCES public.schedule_rules_v2(id) ON DELETE SET NULL,
  starts_on date,
  ends_on date,
  active boolean NOT NULL DEFAULT true,
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
  CHECK (array_position(weekdays, NULL) IS NULL),
  CHECK (weekdays <@ ARRAY[0,1,2,3,4,5,6]::smallint[])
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

ALTER TABLE public.homework_assignments_v2
  ADD COLUMN IF NOT EXISTS homework_rule_id uuid REFERENCES public.homework_rules_v2(id) ON DELETE SET NULL;
ALTER TABLE public.homework_assignments_v2
  ADD COLUMN IF NOT EXISTS rule_occurrence_key text;
CREATE UNIQUE INDEX IF NOT EXISTS homework_assignments_v2_rule_occurrence_idx
  ON public.homework_assignments_v2(user_id, homework_rule_id, rule_occurrence_key)
  WHERE homework_rule_id IS NOT NULL AND rule_occurrence_key IS NOT NULL;

-- Recurring personal tasks are separate from homework recurrence.
CREATE TABLE IF NOT EXISTS public.task_recurrence_rules_v2 (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  weekdays smallint[] NOT NULL DEFAULT '{}'::smallint[],
  recurrence jsonb NOT NULL DEFAULT '{}'::jsonb,
  starts_on date,
  ends_on date,
  start_time time,
  duration_minutes integer NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 1 AND 1440),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  active boolean NOT NULL DEFAULT true,
  source text NOT NULL DEFAULT 'manual',
  source_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on),
  CHECK (array_position(weekdays, NULL) IS NULL),
  CHECK (weekdays <@ ARRAY[0,1,2,3,4,5,6]::smallint[])
);
CREATE INDEX IF NOT EXISTS task_recurrence_rules_v2_user_active_idx
  ON public.task_recurrence_rules_v2(user_id, active, starts_on, ends_on);
