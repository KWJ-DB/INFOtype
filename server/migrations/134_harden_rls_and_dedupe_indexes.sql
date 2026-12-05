-- Harden exposed-schema tables without changing the application's PostgreSQL access model.
-- The application connects as the postgres role (BYPASSRLS); anon/authenticated currently
-- have no table privileges. Enabling RLS here is defense-in-depth against future grants.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n.nspname, c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', r.nspname, r.relname);
  END LOOP;
END
$$;

-- Evaluate auth.uid() once per statement rather than once per candidate row.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='assessments' AND policyname='own assessments') THEN
    EXECUTE 'ALTER POLICY "own assessments" ON public.assessments USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='grades' AND policyname='own grades') THEN
    EXECUTE 'ALTER POLICY "own grades" ON public.grades USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='project_logs' AND policyname='own project logs') THEN
    EXECUTE 'ALTER POLICY "own project logs" ON public.project_logs USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='projects' AND policyname='own projects') THEN
    EXECUTE 'ALTER POLICY "own projects" ON public.projects USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='tasks' AND policyname='own tasks') THEN
    EXECUTE 'ALTER POLICY "own tasks" ON public.tasks USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='timetable' AND policyname='own timetable') THEN
    EXECUTE 'ALTER POLICY "own timetable" ON public.timetable USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)';
  END IF;
END $$;

-- Remove exact duplicate, non-constraint-backed indexes. Keep the PK/unique constraints
-- and the duplicate index names most used by the planner.
DROP INDEX IF EXISTS public.grades_user_subject_term_key;
DROP INDEX IF EXISTS public.integrations_user_provider_key;
DROP INDEX IF EXISTS public.idx_recurring_events_user_weekday;
DROP INDEX IF EXISTS public.idx_weekly_schedule_user_date;

-- The trigger function uses schema-qualified table names; pin search_path to prevent
-- object-shadowing and remove the mutable-search-path advisor warning.
ALTER FUNCTION public.sync_legacy_task_to_planning_v2()
  SET search_path = pg_catalog, public, pg_temp;
