import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const migrationPath = path.join(process.cwd(), 'server', 'migrations', '118_planning_v2_core.sql');
const sql = fs.readFileSync(migrationPath, 'utf8');
const recurrenceSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '119_homework_task_recurrence_v2.sql'), 'utf8');
const linksSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '120_homework_material_links_v2.sql'), 'utf8');
const rangesSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '122_homework_multi_ranges_v2.sql'), 'utf8');
const recurringRangesSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '124_homework_rule_ranges.sql'), 'utf8');
const kioskSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '121_kiosk_open_sittings.sql'), 'utf8');
const taskHomeworkUniqueSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '126_task_homework_item_unique.sql'), 'utf8');
const itemDurationSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '123_homework_item_duration_v2.sql'), 'utf8');
const taskKindsSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '124_planning_task_kinds_v2.sql'), 'utf8');
const progressSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '126_homework_range_progress_v2.sql'), 'utf8');
const uniqueHomeworkTaskSql = fs.readFileSync(path.join(process.cwd(), 'server', 'migrations', '125_one_task_per_homework_item_v2.sql'), 'utf8');

test('planning V2 migration is additive and never destroys legacy data', () => {
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.schedule_rules_v2/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.schedule_occurrences_v2/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.homework_assignments_v2/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.task_items_v2/i);
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE)\s+(TABLE|SCHEMA|DATABASE)\b/i);
  assert.doesNotMatch(sql, /\bDELETE\s+FROM\s+public\.(users|passkeys|tasks|timetable|materials|study_sessions)\b/i);
});

test('planning V2 enforces per-user ownership and idempotency', () => {
  assert.match(sql, /user_id uuid NOT NULL REFERENCES public\.users\(id\) ON DELETE CASCADE/i);
  assert.match(sql, /UNIQUE\(user_id, occurrence_key\)/i);
  assert.match(sql, /UNIQUE\(user_id, generator, generation_key\)/i);
  assert.match(sql, /planning_events_v2_idempotency_idx/i);
});

test('planning V2 models explicit homework states and immutable event history', () => {
  assert.match(sql, /'draft','assigned','in_progress','completed','cancelled','no_homework'/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.planning_events_v2/i);
  assert.match(sql, /occurred_at timestamptz NOT NULL DEFAULT now\(\)/i);
});

test('planning V2 has request-level idempotency for retried writes', () => {
  assert.match(sql, /planning_idempotency_v2/);
  assert.match(sql, /PRIMARY KEY\(user_id, request_key\)/);
});

test('planning V2 keeps recurring homework separate from recurring tasks', () => {
  assert.match(recurrenceSql, /CREATE TABLE IF NOT EXISTS public\.homework_rules_v2/i);
  assert.match(recurrenceSql, /CREATE TABLE IF NOT EXISTS public\.homework_rule_items_v2/i);
  assert.match(recurrenceSql, /CREATE TABLE IF NOT EXISTS public\.task_recurrence_rules_v2/i);
});

test('planning V2 preserves material and academy links at item level', () => {
  assert.match(linksSql, /homework_items_v2[\s\S]*ADD COLUMN IF NOT EXISTS material_id/);
  assert.match(linksSql, /homework_item_id/);
  assert.match(linksSql, /task_items_v2[\s\S]*homework_item_id/);
});


test('planning V2 records completed study-session facts for adaptation', () => {
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.study_sessions_v2'));
  assert.match(sql, /actual_minutes/);
  assert.match(sql, /focus_rating/);
  assert.match(sql, /study_sessions_v2_idempotency_idx/);
});

test('kiosk active sitting table exists without changing kiosk seat records', () => {
  assert.ok(kioskSql.includes('CREATE TABLE IF NOT EXISTS public.open_sittings'));
  assert.ok(kioskSql.includes('REFERENCES public.users(id) ON DELETE CASCADE'));
  assert.ok(kioskSql.includes('REFERENCES public.tasks(id) ON DELETE SET NULL'));
  assert.doesNotMatch(kioskSql, /DROP\s+TABLE|TRUNCATE\s+TABLE/i);
});


test('homework items support multiple ranges, non-contiguous questions and custom units', () => {
  assert.match(rangesSql, /ADD COLUMN IF NOT EXISTS ranges jsonb/i);
  assert.match(rangesSql, /jsonb_typeof\(ranges\) = 'array'/i);
  assert.match(rangesSql, /USING gin\(ranges jsonb_path_ops\)/i);
});


test('recurring homework items also preserve multiple mixed-unit ranges', () => {
  assert.match(recurringRangesSql, /ALTER TABLE public\.homework_rule_items_v2/i);
  assert.match(recurringRangesSql, /ADD COLUMN IF NOT EXISTS ranges jsonb/i);
});


test('homework duration and task classification are explicit and indexed', () => {
  assert.match(itemDurationSql, /ADD COLUMN IF NOT EXISTS duration_minutes integer NOT NULL DEFAULT 30/i);
  assert.match(taskKindsSql, /task_items_v2[\s\S]*ADD COLUMN IF NOT EXISTS task_kind/i);
  assert.match(taskKindsSql, /homework_items_v2[\s\S]*ADD COLUMN IF NOT EXISTS task_kind/i);
  assert.match(taskKindsSql, /task_items_v2_user_kind_status_idx/i);
});


test('one homework item cannot create duplicate task rows', () => {
  assert.ok(taskHomeworkUniqueSql.includes('task_items_v2_homework_item_unique'));
  assert.match(taskHomeworkUniqueSql, /UNIQUE INDEX/i);
  assert.ok(taskHomeworkUniqueSql.includes('WHERE homework_item_id IS NOT NULL'));
});


test('homework range progress is stored separately from the original target ranges', () => {
  assert.match(progressSql, /ADD COLUMN IF NOT EXISTS completed_ranges jsonb NOT NULL DEFAULT '\[\]'::jsonb/i);
  assert.match(progressSql, /jsonb_typeof\(completed_ranges\) = 'array'/i);
});


test('one homework item cannot produce duplicate task rows', () => {
  assert.match(uniqueHomeworkTaskSql, /CREATE UNIQUE INDEX IF NOT EXISTS task_items_v2_homework_item_unique_idx/i);
  assert.match(uniqueHomeworkTaskSql, /WHERE homework_item_id IS NOT NULL/i);
});
