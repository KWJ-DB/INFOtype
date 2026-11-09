-- 아르키매스 쎈 Wednesday homework is pages 92–104.
UPDATE public.tasks t
   SET title = rt.title || ' · ' || m.title || ' 92–104쪽', material_page_from = 92, material_page_to = 104, material_range = '', updated_at = now()
  FROM public.task_routines rt, public.materials m
 WHERE t.routine_id = rt.id AND t.material_id = m.id
   AND (rt.title LIKE '%아르키매스%' OR rt.title LIKE '%아키%') AND m.title LIKE '%쎈%'
   AND t.due_date = DATE '2026-11-11' AND t.material_page_to = 104;
