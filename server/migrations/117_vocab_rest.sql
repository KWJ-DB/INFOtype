-- 단어 split by the placer into a timed part and a "(남은 N분)" rest: the rest goes back into the 단어 task itself
WITH rest AS (
  SELECT r.id, r.user_id, regexp_replace(r.title, '\s*\(남은 \d+분\)$', '') AS base, r.duration_minutes AS mins, r.due_date
    FROM tasks r
   WHERE NOT r.completed AND r.title ~ '\s\(남은 \d+분\)$'
), hit AS (
  SELECT DISTINCT ON (rest.id) rest.id AS rest_id, rest.mins, v.id AS vocab_id
    FROM rest JOIN tasks v ON v.user_id = rest.user_id AND v.title = rest.base AND v.vocab_book_id IS NOT NULL AND NOT v.completed
   ORDER BY rest.id, abs(v.due_date - rest.due_date)
), grown AS (
  UPDATE tasks t SET duration_minutes = t.duration_minutes + h.mins, updated_at = now()
    FROM (SELECT vocab_id, sum(mins)::int AS mins FROM hit GROUP BY vocab_id) h
   WHERE t.id = h.vocab_id
  RETURNING t.id
)
DELETE FROM tasks WHERE id IN (SELECT rest_id FROM hit);
