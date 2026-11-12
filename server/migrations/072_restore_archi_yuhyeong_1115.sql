-- 2026-11-15의 아르키매스 반복숙제에서 유형편 줄이 빠져 있었다. 그날 줄을 다시 만들 수 있게 건너뛰기 표시를 지우고,
-- 예전 방식으로 "숙제 없음" 처리돼 닫힌 줄이 있으면 다시 연다. 그 수업의 "숙제 없음" 기록도 지워 다시 입력할 수 있게 한다.
DELETE FROM public.routine_task_skips s
 USING public.task_routines r, public.materials m
 WHERE s.routine_id = r.id
   AND (r.title LIKE '%아르키매스%' OR r.title LIKE '%아키%')
   AND s.material_key = m.id::text
   AND m.user_id = r.user_id
   AND m.title LIKE '%유형편%'
   AND s.due_date = DATE '2026-11-15';

UPDATE public.tasks t
   SET completed = false, title = r.title || ' · ' || m.title, updated_at = now()
  FROM public.task_routines r, public.materials m
 WHERE t.routine_id = r.id AND t.material_id = m.id
   AND (r.title LIKE '%아르키매스%' OR r.title LIKE '%아키%')
   AND m.title LIKE '%유형편%'
   AND t.due_date = DATE '2026-11-15'
   AND t.completed AND t.title LIKE '% 숙제 없음';

DELETE FROM public.material_homework_prompts p
 USING public.materials m
 WHERE p.material_id = m.id AND m.title LIKE '%유형편%'
   AND p.no_homework AND p.prompt_key LIKE '%:2026-11-1_'
   AND substring(p.prompt_key from '\d{4}-\d{2}-\d{2}$') >= '2026-11-10';
