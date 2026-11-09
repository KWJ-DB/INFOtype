-- Homework given at an academy class belongs on the repeating homework's next day after the class.
-- Entries written onto the class day itself move to that next blank day; the class day goes back to blank.
DO $$
DECLARE
  r record;
  nxt record;
BEGIN
  FOR r IN
    SELECT p.user_id, p.material_id, p.task_id, substring(p.prompt_key from '(\d{4}-\d{2}-\d{2})$')::date AS class_date,
           t.routine_id, t.title, t.material_page_from, t.material_page_to, t.material_range, t.completed, t.due_date,
           rt.title AS rtitle, m.title AS mtitle
      FROM public.material_homework_prompts p
      JOIN public.tasks t ON t.id = p.task_id
      JOIN public.task_routines rt ON rt.id = t.routine_id
      LEFT JOIN public.materials m ON m.id = t.material_id
     WHERE p.prompt_key LIKE 'academy:%' AND p.task_id IS NOT NULL AND NOT p.no_homework
       AND t.material_page_to IS NOT NULL AND NOT t.completed
       AND t.due_date = substring(p.prompt_key from '(\d{4}-\d{2}-\d{2})$')::date
  LOOP
    SELECT id INTO nxt FROM public.tasks
     WHERE user_id = r.user_id AND routine_id = r.routine_id AND material_id IS NOT DISTINCT FROM r.material_id
       AND id <> r.task_id AND NOT completed AND material_page_to IS NULL
       AND due_date > r.class_date AND due_date <= r.class_date + 7
     ORDER BY due_date LIMIT 1;
    IF FOUND THEN
      UPDATE public.tasks SET title = r.title, material_page_from = r.material_page_from, material_page_to = r.material_page_to,
             material_range = COALESCE(r.material_range, ''), updated_at = now()
       WHERE id = nxt.id;
      UPDATE public.tasks SET material_page_from = NULL, material_page_to = NULL, material_range = '',
             title = CASE WHEN r.mtitle IS NULL THEN r.rtitle ELSE r.rtitle || ' · ' || r.mtitle END, updated_at = now()
       WHERE id = r.task_id;
      UPDATE public.material_homework_prompts SET task_id = nxt.id
       WHERE user_id = r.user_id AND material_id = r.material_id AND task_id = r.task_id;
    END IF;
  END LOOP;
END $$;
