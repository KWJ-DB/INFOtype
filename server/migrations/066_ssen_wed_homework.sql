-- 아르키매스 쎈: Wednesday (2026-11-11) homework up to page 104, written on that repeating-homework day,
-- and Monday's class marked as entered so the scan does not ask again.
DO $$
DECLARE
  r record;
  t record;
  ev record;
  tid uuid;
BEGIN
  FOR r IN
    SELECT DISTINCT ON (rt.user_id) rt.id AS routine_id, rt.user_id, rt.title AS rtitle, m.id AS material_id, m.title AS mtitle, m.subject
      FROM public.task_routines rt
      JOIN public.materials m ON m.user_id = rt.user_id
       AND (m.id = rt.material_id OR m.id = ANY(COALESCE(rt.material_ids, ARRAY[]::uuid[])))
     WHERE (rt.title LIKE '%아르키매스%' OR rt.title LIKE '%아키%') AND m.title LIKE '%쎈%'
     ORDER BY rt.user_id, (m.title LIKE '%유형%'), m.created_at
  LOOP
    SELECT id INTO t FROM public.tasks
     WHERE user_id = r.user_id AND routine_id = r.routine_id AND material_id = r.material_id AND due_date = DATE '2026-11-11'
     ORDER BY (material_page_to IS NULL) DESC, created_at LIMIT 1;
    IF FOUND THEN
      tid := t.id;
      UPDATE public.tasks SET title = r.rtitle || ' · ' || r.mtitle || ' 104쪽까지', material_page_from = 104, material_page_to = 104,
             material_range = '', completed = false, updated_at = now()
       WHERE id = tid;
    ELSE
      tid := gen_random_uuid();
      INSERT INTO public.tasks(id, user_id, title, description, due_date, duration_minutes, category, priority, material_id, material_ids,
                               routine_id, material_page_from, material_page_to, all_day, created_at, updated_at)
      VALUES (tid, r.user_id, r.rtitle || ' · ' || r.mtitle || ' 104쪽까지', '반복 숙제', DATE '2026-11-11', 30, COALESCE(NULLIF(r.subject, ''), '숙제'),
              'normal', r.material_id, ARRAY[r.material_id], r.routine_id, 104, 104, true, now(), now());
    END IF;
    FOR ev IN
      SELECT l.academy_event_id FROM public.academy_homework_links l JOIN public.recurring_events e ON e.id = l.academy_event_id
       WHERE l.user_id = r.user_id AND l.routine_id = r.routine_id AND e.weekday = 1
    LOOP
      INSERT INTO public.material_homework_prompts(user_id, material_id, prompt_key, task_id, no_homework)
      VALUES (r.user_id, r.material_id, 'academy:' || ev.academy_event_id::text || ':2026-11-09', tid, false)
      ON CONFLICT DO NOTHING;
      UPDATE public.material_homework_prompts SET task_id = tid, no_homework = false
       WHERE user_id = r.user_id AND material_id = r.material_id AND prompt_key = 'academy:' || ev.academy_event_id::text || ':2026-11-09';
    END LOOP;
  END LOOP;
END $$;
