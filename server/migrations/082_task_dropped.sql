-- Crossed out (X) on the planner: the task stays on that page but leaves the to-do lists.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS dropped boolean NOT NULL DEFAULT false;
