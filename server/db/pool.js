// @ts-check
import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';

// Return DATE columns as 'YYYY-MM-DD' strings and NUMERIC as JS numbers.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

const poolOptions = {
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
  max: config.isWorker ? 5 : config.databasePoolMax,
  min: config.isWorker ? 0 : Math.min(2, config.databasePoolMax),
  idleTimeoutMillis: config.isWorker ? 1_000 : 10 * 60_000,
  keepAlive: !config.isWorker,
  connectionTimeoutMillis: 15_000,
};

/**
 * Workers must not reuse a PostgreSQL client or Pool across request contexts.
 * Hyperdrive performs the durable connection pooling outside the isolate, so a
 * short-lived driver Pool is created for each incoming request/scheduled event.
 */
const requestPoolStorage = new AsyncLocalStorage();
const registeredListeners = new Map();

function createRequestPool() {
  // Hyperdrive bindings may only expose their connection string while handling a
  // request, not during isolate/module initialization.
  const hyperdrive = /** @type {any} */ (globalThis).__INFOtypeWorkerBindings?.HYPERDRIVE;
  const connectionString = hyperdrive?.connectionString || config.databaseUrl;
  if (!connectionString) throw new Error('Cloudflare Worker database connection is unavailable: HYPERDRIVE binding is required.');
  const requestPool = new pg.Pool({ ...poolOptions, connectionString });
  for (const [event, listeners] of registeredListeners) {
    for (const listener of listeners) requestPool.on(event, listener);
  }
  return requestPool;
}

function activeRequestPool() {
  const current = requestPoolStorage.getStore();
  if (!current?.pool) throw new Error('Database access outside an INFOtype Worker request context.');
  return current.pool;
}

function registerPoolListener(method, event, listener) {
  if (method === 'on' || method === 'once') {
    let set = registeredListeners.get(event);
    if (!set) registeredListeners.set(event, (set = new Set()));
    set.add(listener);
    const current = requestPoolStorage.getStore();
    if (current?.pool) current.pool[method](event, listener);
    return pool;
  }
  const set = registeredListeners.get(event);
  set?.delete(listener);
  if (set && !set.size) registeredListeners.delete(event);
  const current = requestPoolStorage.getStore();
  if (current?.pool) current.pool[method](event, listener);
  return pool;
}

const workerPool = new Proxy({}, {
  get(_target, property) {
    if (property === 'on' || property === 'once' || property === 'removeListener' || property === 'off') {
      return (event, listener) => registerPoolListener(property, event, listener);
    }
    if (property === 'removeAllListeners') {
      return (event) => {
        if (event === undefined) registeredListeners.clear();
        else registeredListeners.delete(event);
        const current = requestPoolStorage.getStore();
        current?.pool.removeAllListeners(event);
        return pool;
      };
    }
    const current = activeRequestPool();
    const value = current[property];
    return typeof value === 'function' ? value.bind(current) : value;
  },
});

/** @type {pg.Pool} */
const workerPoolTyped = /** @type {pg.Pool} */ (workerPool);
/** @type {pg.Pool} */
const nodePool = config.isWorker ? workerPoolTyped : new pg.Pool(poolOptions);
export const pool = nodePool;
pool.on('error', (err) => logger.error({ err: err.message }, 'postgres pool error'));

/** Run a Cloudflare scheduled task with one request-scoped PostgreSQL pool. */
export async function runWithRequestPool(/** @type {() => Promise<any>} */ fn) {
  if (!config.isWorker) return fn();
  const requestPool = createRequestPool();
  const context = { pool: requestPool, afterResponseTasks: /** @type {Promise<unknown>[]} */ ([]), liveEmitted: false };
  try {
    const result = await requestPoolStorage.run(context, fn);
    // Express finish hooks (for example the parent's undoable plan-change snapshot)
    // run after headers are sent but still need this request's pool to finish.
    await Promise.allSettled(context.afterResponseTasks);
    return result;
  } finally {
    await requestPool.end().catch((error) => logger.warn({ err: String(error) }, 'request database pool close failed'));
  }
}

/**
 * Keep a background task started during this request alive until the request-local
 * DB pool has finished using it (for example face-learning samples).
 * @template T
 * @param {Promise<T>} task
 * @returns {Promise<T>}
 */
export function trackRequestTask(task) {
  const context = requestPoolStorage.getStore();
  if (context) context.afterResponseTasks.push(Promise.resolve(task));
  return task;
}

/** Bind an Express request to its own Worker PostgreSQL pool. */
export function requestPoolMiddleware(_req, res, next) {
  if (!config.isWorker) return next();
  const requestPool = createRequestPool();
  const context = { pool: requestPool, afterResponseTasks: /** @type {Promise<unknown>[]} */ ([]), liveEmitted: false };
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    void Promise.allSettled(context.afterResponseTasks).then(
      () => requestPool.end(),
      (error) => logger.warn({ err: String(error) }, 'request database cleanup failed'),
    ).catch((error) => logger.warn({ err: String(error) }, 'request database pool close failed'));
  };
  res.once('finish', close);
  res.once('close', close);
  requestPoolStorage.run(context, () => next());
}

/** Open the kept connections now (at start) and touch them every few minutes so neither side drops them. */
export function keepConnectionsWarm() {
  if (config.isWorker) return;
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
 * Cross-instance lock for a multi-query workflow.
 * Node keeps its original PostgreSQL session advisory lock. Workers use a short
 * expiring lease row because Hyperdrive uses transaction pooling and does not
 * support session-level advisory locks.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withAdvisoryLock(key, fn) {
  if (!config.isWorker) {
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

  const lockKey = `infotype:${key}`;
  const owner = randomUUID();
  const deadline = Date.now() + 120_000;
  let acquired = false;

  while (!acquired) {
    const row = await one(
      `INSERT INTO public.runtime_locks(lock_key, owner_token, expires_at)
       VALUES($1, $2, now() + interval '90 seconds')
       ON CONFLICT (lock_key) DO UPDATE
       SET owner_token=EXCLUDED.owner_token, expires_at=EXCLUDED.expires_at
       WHERE public.runtime_locks.expires_at < now()
       RETURNING owner_token`,
      [lockKey, owner],
    );
    acquired = Boolean(row);
    if (acquired) break;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for INFOtype lock: ${key}`);
    await new Promise((resolve) => setTimeout(resolve, 120));
  }

  let lost = false;
  let renewal = Promise.resolve();
  const heartbeat = setInterval(() => {
    renewal = renewal.then(async () => {
      const row = await one(
        `UPDATE public.runtime_locks
         SET expires_at=now() + interval '90 seconds'
         WHERE lock_key=$1 AND owner_token=$2
         RETURNING owner_token`,
        [lockKey, owner],
      );
      if (!row) lost = true;
    }).catch((error) => {
      lost = true;
      logger.error({ lockKey, err: error instanceof Error ? error.message : String(error) }, 'runtime lock renewal failed');
    });
  }, 20_000);

  try {
    const result = await fn();
    await renewal;
    if (lost) throw new Error(`Lost INFOtype lock while processing: ${key}`);
    return result;
  } finally {
    clearInterval(heartbeat);
    await renewal;
    await exec('DELETE FROM public.runtime_locks WHERE lock_key=$1 AND owner_token=$2', [lockKey, owner]).catch((error) => {
      logger.warn({ lockKey, err: error instanceof Error ? error.message : String(error) }, 'runtime lock release failed');
    });
  }
}

/** Mark that this request already persisted and broadcast its own live event. */
export function markLiveEmission() {
  const context = requestPoolStorage.getStore();
  if (context) context.liveEmitted = true;
}

/** Whether the current request already emitted a durable live change. */
export function didEmitLive() {
  return requestPoolStorage.getStore()?.liveEmitted === true;
}

/**
 * Register Express work that starts from a response 'finish' listener so the
 * request-scoped pg pool is not closed until the post-response work completes.
 * @returns {(task: () => Promise<unknown>) => void}
 */
export function deferAfterResponse() {
  const context = requestPoolStorage.getStore();
  let resolveTask;
  const completion = new Promise((resolve) => { resolveTask = resolve; });
  if (context) context.afterResponseTasks.push(completion);
  let started = false;
  return (task) => {
    if (started) return;
    started = true;
    void Promise.resolve().then(task).then(
      () => resolveTask(undefined),
      (error) => {
        logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'after-response task failed');
        resolveTask(undefined);
      },
    );
  };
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
