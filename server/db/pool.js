// @ts-check
import pg from 'pg';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';

// Return DATE columns as 'YYYY-MM-DD' strings and NUMERIC as JS numbers.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
  max: config.databasePoolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 15_000,
});
pool.on('error', (err) => logger.error({ err: err.message }, 'postgres pool error'));

/**
 * @template {Record<string, any>} [T=Record<string, any>]
 * @param {string} text
 * @param {unknown[]} [params]
 * @param {pg.PoolClient | pg.Pool} [client]
 * @returns {Promise<T[]>}
 */
export async function many(text, params = [], client = pool) {
  const r = await client.query(text, /** @type {any[]} */ (params));
  return r.rows;
}

/**
 * @template {Record<string, any>} [T=Record<string, any>]
 * @param {string} text
 * @param {unknown[]} [params]
 * @param {pg.PoolClient | pg.Pool} [client]
 * @returns {Promise<T | undefined>}
 */
export async function one(text, params = [], client = pool) {
  const r = await client.query(text, /** @type {any[]} */ (params));
  return r.rows[0];
}

/** @returns {Promise<number>} affected rows */
export async function exec(/** @type {string} */ text, /** @type {unknown[]} */ params = [], /** @type {pg.PoolClient | pg.Pool} */ client = pool) {
  const r = await client.query(text, /** @type {any[]} */ (params));
  return r.rowCount ?? 0;
}

/**
 * @template T
 * @param {(client: pg.PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Build `SET a=$n, b=$n+1` for a partial update from an already validated patch object.
 * @param {Record<string, unknown>} patch
 * @param {number} [startIndex]
 */
export function buildSet(patch, startIndex = 1) {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  for (const k of keys) if (!/^[a-z_][a-z0-9_]*$/.test(k)) throw new Error(`invalid column ${k}`);
  const values = keys.map((k) => {
    const v = patch[k];
    return v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v;
  });
  return { sql: keys.map((k, i) => `${k}=$${startIndex + i}`).join(', '), values, count: keys.length };
}
