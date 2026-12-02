-- Recurring homework items need the same flexible multi-range structure as dated assignments.
-- This supports pages, problem numbers, rounds/회차, and multiple disjoint ranges without flattening them.
ALTER TABLE public.homework_rule_items_v2
  ADD COLUMN IF NOT EXISTS ranges jsonb NOT NULL DEFAULT '[]'::jsonb;
