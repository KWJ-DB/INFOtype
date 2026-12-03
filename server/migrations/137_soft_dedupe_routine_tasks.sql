-- Soft-retire duplicate active routine tasks while preserving completed tasks and history.
-- A named routine item remains the same item even if material linking filled material_id later.
-- Split sittings and remaining-minute rows are separate planned pieces and must not be merged.
WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY user_id, routine_id, COALESCE(deadline,due_date), routine_item,
             CASE WHEN routine_item IS NULL THEN material_id ELSE NULL::uuid END
           ORDER BY completed DESC,
             (material_page_to IS NOT NULL) DESC,
             EXISTS (SELECT 1 FROM material_homework_prompts p WHERE p.task_id=tasks.id) DESC,
             EXISTS (SELECT 1 FROM study_sessions s WHERE s.task_id=tasks.id) DESC,
             EXISTS (SELECT 1 FROM task_checks c WHERE c.task_id=tasks.id) DESC,
             (start_time IS NOT NULL) DESC, created_at ASC, id
         ) AS rn
  FROM public.tasks
  WHERE routine_id IS NOT NULL AND NOT dropped
    AND title !~ '\\s\\(\\d+/\\d+\\)$'
    AND title !~ '\\s\\(남은 \\d+분\\)$'
)
UPDATE public.tasks t
SET dropped=true, updated_at=now()
FROM ranked r
WHERE t.id=r.id AND r.rn>1 AND NOT t.completed
  AND t.material_page_to IS NULL
  AND t.id NOT IN (
    SELECT task_id FROM public.material_homework_prompts
    WHERE task_id IS NOT NULL
  );
