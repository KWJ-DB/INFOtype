-- Pieces of one repeating homework that lost their "(1/2)" and their homework id were left as full copies.
-- Give them back their homework (by title), drop the piece mark, and keep one open copy per homework and day.
UPDATE tasks t SET routine_item = it->>'id'
FROM task_routines r, jsonb_array_elements(r.items) it
WHERE t.routine_id = r.id AND t.routine_item IS NULL AND t.material_id IS NULL AND NOT t.completed
  AND regexp_replace(t.title, '\s*\((\d+/\d+|남은 \d+분)\)$', '') = r.title || ' · ' || (it->>'title');

UPDATE tasks SET title = regexp_replace(title, '\s*\(\d+/\d+\)$', ''), start_time = NULL, updated_at = now()
WHERE routine_id IS NOT NULL AND NOT completed AND title ~ '\s\(\d+/\d+\)$';


DELETE FROM tasks t USING (
  SELECT id, row_number() OVER (
    PARTITION BY user_id, routine_id, material_id, routine_item, COALESCE(deadline, due_date)
    ORDER BY completed DESC, created_at, id) AS n
  FROM tasks WHERE routine_id IS NOT NULL AND NOT dropped AND material_page_to IS NULL
) d
WHERE t.id = d.id AND d.n > 1 AND NOT t.completed
  AND t.id NOT IN (SELECT task_id FROM material_homework_prompts WHERE task_id IS NOT NULL);
UPDATE tasks t SET duration_minutes = (it->>'minutes')::int
FROM task_routines r, jsonb_array_elements(r.items) it
WHERE t.routine_id = r.id AND t.routine_item = it->>'id' AND NOT t.completed AND (it->>'minutes') ~ '^\d+$';
