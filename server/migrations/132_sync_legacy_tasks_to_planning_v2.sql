-- Keep the legacy task API (including QR homework scans) and Planning V2 in sync.
-- The old row remains the source of truth for legacy-origin tasks; V2 mirrors it
-- under the same ID. V2-origin tasks are never overwritten by this bridge.

CREATE OR REPLACE FUNCTION public.sync_legacy_task_to_planning_v2()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_start time;
  v_deadline timestamptz;
  v_status text;
BEGIN
  IF TG_OP='DELETE' THEN
    UPDATE public.task_items_v2
       SET status='cancelled', updated_at=now()
     WHERE id=OLD.id AND user_id=OLD.user_id AND origin='legacy';
    RETURN OLD;
  END IF;

  v_start := CASE
    WHEN NEW.start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
      THEN left(NEW.start_time,5)::time
    ELSE NULL
  END;
  v_deadline := CASE WHEN NEW.deadline IS NULL THEN NULL
    ELSE (NEW.deadline::timestamp AT TIME ZONE 'Asia/Seoul') END;
  v_status := CASE
    WHEN COALESCE(NEW.dropped,false) THEN 'cancelled'
    WHEN COALESCE(NEW.completed,false) THEN 'completed'
    ELSE 'todo'
  END;

  INSERT INTO public.task_items_v2 (
    id,user_id,title,description,status,priority,planned_date,start_time,duration_minutes,
    deadline,fixed_time,all_day,origin,origin_ref,sort_order,completed_at,
    created_at,updated_at,task_kind
  ) VALUES (
    NEW.id,NEW.user_id,NEW.title,COALESCE(NEW.description,''),
    v_status,
    CASE WHEN NEW.priority IN ('low','normal','high') THEN NEW.priority ELSE 'normal' END,
    NEW.due_date,v_start,LEAST(1440,GREATEST(1,COALESCE(NEW.duration_minutes,30))),
    v_deadline,COALESCE(NEW.fixed,false),COALESCE(NEW.all_day,false),
    'legacy',NEW.id::text,0,
    CASE WHEN COALESCE(NEW.completed,false) THEN COALESCE(NEW.updated_at,NEW.created_at,now()) ELSE NULL END,
    COALESCE(NEW.created_at,now()),COALESCE(NEW.updated_at,NEW.created_at,now()),
    CASE WHEN NEW.kind IN ('listening','mae3bi','vocabulary') THEN NEW.kind
         WHEN NEW.category IN ('listening','mae3bi','vocabulary') THEN NEW.category
         ELSE 'normal' END
  )
  ON CONFLICT (id) DO UPDATE SET
    title=EXCLUDED.title,
    description=EXCLUDED.description,
    status=EXCLUDED.status,
    priority=EXCLUDED.priority,
    planned_date=EXCLUDED.planned_date,
    start_time=EXCLUDED.start_time,
    duration_minutes=EXCLUDED.duration_minutes,
    deadline=EXCLUDED.deadline,
    fixed_time=EXCLUDED.fixed_time,
    all_day=EXCLUDED.all_day,
    completed_at=EXCLUDED.completed_at,
    updated_at=EXCLUDED.updated_at,
    task_kind=EXCLUDED.task_kind
  WHERE public.task_items_v2.origin='legacy';

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tasks_sync_planning_v2 ON public.tasks;
CREATE TRIGGER tasks_sync_planning_v2
AFTER INSERT OR UPDATE OR DELETE ON public.tasks
FOR EACH ROW EXECUTE FUNCTION public.sync_legacy_task_to_planning_v2();
