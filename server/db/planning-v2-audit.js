// @ts-check
// Read-only inventory for planning-system migration design. This script never writes to the database.
import { pool } from './pool.js';

const TABLES = [
  'users', 'tasks', 'timetable', 'recurring_events', 'task_routines', 'routine_runs',
  'homework_series', 'academy_homework_links', 'daily_notes', 'materials',
  'material_task_runs', 'material_sessions', 'study_sessions', 'routine_class_shifts',
  'routine_class_shift_logs', 'material_homework_prompts',
];

try {
  const report = [];
  for (const table of TABLES) {
    const columns = await pool.query(
      'SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position',
      ['public', table],
    );
    if (!columns.rows.length) {
      report.push({ table, exists: false });
      continue;
    }
    const hasUserId = columns.rows.some((row) => row.column_name === 'user_id');
    const stats = await pool.query(
      hasUserId
        ? `SELECT count(*)::int AS rows, count(DISTINCT user_id)::int AS users FROM public."${table}"`
        : `SELECT count(*)::int AS rows FROM public."${table}"`,
    );
    report.push({
      table,
      exists: true,
      rows: stats.rows[0].rows,
      ...(hasUserId ? { users: stats.rows[0].users } : {}),
      columns: columns.rows.map((row) => row.column_name),
    });
  }
  process.stdout.write(JSON.stringify({
    mode: 'READ_ONLY',
    generatedAt: new Date().toISOString(),
    note: 'No rows were inserted, updated, or deleted.',
    tables: report,
  }, null, 2) + '\n');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
