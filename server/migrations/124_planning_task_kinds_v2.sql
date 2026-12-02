-- Keep task classification explicit so fixed-slot rules do not depend on fragile title matching.
ALTER TABLE public.task_items_v2
  ADD COLUMN IF NOT EXISTS task_kind text NOT NULL DEFAULT 'normal';
ALTER TABLE public.homework_items_v2
  ADD COLUMN IF NOT EXISTS task_kind text NOT NULL DEFAULT 'normal';
ALTER TABLE public.homework_rule_items_v2
  ADD COLUMN IF NOT EXISTS task_kind text NOT NULL DEFAULT 'normal';

CREATE INDEX IF NOT EXISTS task_items_v2_user_kind_status_idx
  ON public.task_items_v2(user_id, task_kind, status);
