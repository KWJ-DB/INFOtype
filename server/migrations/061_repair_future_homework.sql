-- Repeating-homework slots for classes that have not happened yet were sometimes filled or ticked
-- (a book title like "Step 2" was read as a page range). Move such a range back to the latest
-- past slot of the same homework and book, and reopen the future slot.
DO $$
DECLARE
  f record;
  p record;
  today date := (now() AT TIME ZONE 'Asia/Seoul')::date;
BEGIN
  FOR f IN
    SELECT t.id, t.user_id, t.routine_id, t.material_id, t.due_date, t.title, t.material_page_from, t.material_page_to,
           t.material_range, r.title AS rtitle, m.title AS mtitle
      FROM public.tasks t
      JOIN public.task_routines r ON r.id = t.routine_id
      LEFT JOIN public.materials m ON m.id = t.material_id
     WHERE t.routine_id IS NOT NULL AND t.completed AND t.due_date > today
       AND t.title NOT LIKE '% 숙제 없음'
  LOOP
    IF f.material_page_to IS NOT NULL THEN
      SELECT id INTO p FROM public.tasks
       WHERE user_id = f.user_id AND routine_id = f.routine_id
         AND material_id IS NOT DISTINCT FROM f.material_id
         AND id <> f.id AND due_date <= today AND due_date >= today - 7
         AND material_page_to IS NULL AND title NOT LIKE '% 숙제 없음'
       ORDER BY due_date DESC LIMIT 1;
      IF FOUND THEN
        UPDATE public.tasks SET title = f.title, material_page_from = f.material_page_from,
               material_page_to = f.material_page_to, material_range = COALESCE(f.material_range, ''),
               completed = true, updated_at = now()
         WHERE id = p.id;
      ELSE
        CONTINUE;
      END IF;
    END IF;
    UPDATE public.tasks
       SET completed = false, material_page_from = NULL, material_page_to = NULL, material_range = '',
           title = CASE WHEN f.mtitle IS NULL THEN f.rtitle ELSE f.rtitle || ' · ' || f.mtitle END,
           updated_at = now()
     WHERE id = f.id;
  END LOOP;
END $$;
