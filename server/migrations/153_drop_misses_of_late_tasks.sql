-- A task added after its day was over (homework entered after the class) was marked 못 끝냄 for that day and moved.
-- Those marks are taken back: it was never left undone.
DELETE FROM public.task_checks c USING public.tasks t
 WHERE c.task_id = t.id
   AND ((c.result = 'missed' AND c.note = '그날 끝내지 못함') OR (c.result = 'moved' AND c.note LIKE '%로 옮김'))
   AND t.created_at >= ((c.date + 1)::timestamp + interval '4 hours') AT TIME ZONE 'Asia/Seoul';
