-- Bring back the 아르키매스 유형편 repeating-homework days that were deleted by hand; the routine makes them again.
DELETE FROM public.routine_task_skips s
 USING public.task_routines r, public.materials m
 WHERE s.routine_id = r.id
   AND (r.title LIKE '%아르키매스%' OR r.title LIKE '%아키%')
   AND s.material_key = m.id::text
   AND m.user_id = r.user_id
   AND m.title LIKE '%유형%'
   AND s.due_date >= DATE '2026-11-09';
