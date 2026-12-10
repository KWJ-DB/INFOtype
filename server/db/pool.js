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
  // Opening a connection to the database (~70 ms away, with TLS) takes several round trips, about 0.4 s.
  // So a few connections stay open between requests instead of closing after 30 s of quiet.
  min: config.isWorker ? 0 : Math.min(2, config.databasePoolMax),
  idleTimeoutMillis: config.isWorker ? 5_000 : 10 * 60_000,
  keepAlive: !config.isWorker,
  connectionTimeoutMillis: 15_000,
});
pool.on('error', (err) => logger.error({ err: err.message }, 'postgres pool error'));

/** Open the kept connections now (at start) and touch them every few minutes so neither side drops them. */
export function keepConnectionsWarm() {
  const n = Math.min(2, config.databasePoolMax);
  const warm = () => Promise.all(Array.from({ length: n }, () => pool.query('select 1'))).catch(() => undefined);
  void warm();
  setInterval(warm, 4 * 60_000).unref();
}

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
 * Serialize a multi-query workflow across all API instances, not just this Node process.
 * The dedicated connection holds a session advisory lock while the callback uses the pool.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withAdvisoryLock(key, fn) {
  const client = await pool.connect();
  const lockKey = `infotype:${key}`;
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockKey]);
    return await fn();
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lockKey]).catch(() => {});
    client.release();
  }
}

/**
 * Build `SET a=$n, b=$n+1` for a partial update from an already validated patch object.
 * @param {Record<string, unknown>} patch
 * @param {number} [startIndex]
 */
export function buildSet(patch, startIndex = 1, arrayColumns = /** @type {string[]} */ ([])) {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  for (const k of keys) if (!/^[a-z_][a-z0-9_]*$/.test(k)) throw new Error(`invalid column ${k}`);
  const values = keys.map((k) => {
    const v = patch[k];
    // Postgres array columns (uuid[], text[]) take the list itself; everything else that is an object is jsonb.
    if (arrayColumns.includes(k)) return v;
    return v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v;
  });
  return { sql: keys.map((k, i) => `${k}=$${startIndex + i}`).join(', '), values, count: keys.length };
}
