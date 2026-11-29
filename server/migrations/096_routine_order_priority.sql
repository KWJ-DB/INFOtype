-- 맨 먼저 / 맨 마지막 is an order, not 중요: undo the priority the last version set on named homeworks.
UPDATE tasks SET priority = 'normal' WHERE routine_item IS NOT NULL AND NOT completed AND priority <> 'normal';
