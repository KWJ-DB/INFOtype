-- Copies of one repeating homework piled up from missed days: keep the newest open one (up to today), set the rest aside.
UPDATE tasks t SET dropped = true, updated_at = now() FROM (
  SELECT id, row_number() OVER (PARTITION BY user_id, routine_id, material_id, routine_item ORDER BY COALESCE(deadline, due_date) DESC, created_at DESC) AS n
  FROM tasks WHERE routine_id IS NOT NULL AND vocab_book_id IS NULL AND NOT completed AND NOT dropped
    AND material_page_to IS NULL AND COALESCE(deadline, due_date) <= (now() AT TIME ZONE 'Asia/Seoul')::date
    AND id NOT IN (SELECT task_id FROM material_homework_prompts WHERE task_id IS NOT NULL)
) d WHERE t.id = d.id AND d.n > 1;
