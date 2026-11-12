-- 072 put the 11/15 유형편 line of the 아르키매스 homework back, but it was right for it to be gone
-- (no homework that class). Take the line off again and keep it from being made.
INSERT INTO public.routine_task_skips(routine_id, due_date, material_key)
SELECT r.id, DATE '2026-11-15', m.id::text
  FROM public.task_routines r
  JOIN public.materials m ON m.user_id = r.user_id AND m.id = ANY(r.material_ids) AND m.title LIKE '%유형편%'
 WHERE (r.title LIKE '%아르키매스%' OR r.title LIKE '%아키%')
ON CONFLICT DO NOTHING;

DELETE FROM public.tasks t
 USING public.task_routines r, public.materials m
 WHERE t.routine_id = r.id AND t.material_id = m.id
   AND (r.title LIKE '%아르키매스%' OR r.title LIKE '%아키%')
   AND m.title LIKE '%유형편%'
   AND t.due_date = DATE '2026-11-15'
   AND NOT t.completed AND t.material_page_to IS NULL;
