-- Tasks left split as "(1/2)" "(2/2)": open pieces of one task are joined into one (time added up, on the
-- earliest piece's day and time); a single piece left on its own just loses the "(k/n)".
DO $$
DECLARE
  g record;
  keep uuid;
BEGIN
  FOR g IN
    SELECT user_id, regexp_replace(title, '\s*\(\d+/\d+\)$', '') AS base, category, project_id, assessment_id,
           array_agg(id ORDER BY due_date, start_time NULLS LAST, created_at) AS ids,
           sum(duration_minutes)::int AS minutes, count(*) AS n
      FROM public.tasks
     WHERE NOT completed AND routine_id IS NULL AND title ~ '\s\(\d+/\d+\)$'
     GROUP BY user_id, regexp_replace(title, '\s*\(\d+/\d+\)$', ''), category, project_id, assessment_id
  LOOP
    keep := g.ids[1];
    IF g.n > 1 THEN
      UPDATE public.tasks SET title = g.base, duration_minutes = g.minutes, updated_at = now() WHERE id = keep;
      DELETE FROM public.tasks WHERE id = ANY(g.ids[2:]);
    ELSIF NOT EXISTS (
      SELECT 1 FROM public.tasks c
       WHERE c.user_id = g.user_id AND c.completed AND c.title ~ '\s\(\d+/\d+\)$'
         AND regexp_replace(c.title, '\s*\(\d+/\d+\)$', '') = g.base
    ) THEN
      UPDATE public.tasks SET title = g.base, updated_at = now() WHERE id = keep;
    END IF;
  END LOOP;
END $$;
