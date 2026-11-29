-- A routine task moved off its day (missed, rolled over) was made again for that day, over and over.
-- Keep one per routine / book / homework / day: a finished one first, else the oldest.
DELETE FROM tasks t USING (
  SELECT id, row_number() OVER (
    PARTITION BY user_id, routine_id, material_id, routine_item, deadline
    ORDER BY completed DESC, created_at, id) AS n
  FROM tasks WHERE routine_id IS NOT NULL AND deadline IS NOT NULL
) d
WHERE t.id = d.id AND d.n > 1 AND NOT t.completed;
