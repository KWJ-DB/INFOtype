// @ts-check
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../config.js';
import { pool } from './pool.js';
import { logger } from '../lib/logger.js';

const DIR = path.join(ROOT, 'server', 'migrations');
const LOCK_ID = 74_210_017; // arbitrary, stable advisory lock key

/** Apply pending SQL migrations in filename order, once each, under an advisory lock. */
export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM public.schema_migrations')).rows.map((r) => r.name));
    const files = (await fs.readdir(DIR)).filter((f) => f.endsWith('.sql')).sort();
    const applied = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await fs.readFile(path.join(DIR, file), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO public.schema_migrations(name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`migration ${file} failed: ${/** @type {Error} */ (error).message}`);
      }
    }
    if (applied.length) logger.info({ applied }, 'database migrations applied');
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    client.release();
  }
}
